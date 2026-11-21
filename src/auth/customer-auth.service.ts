import {
  BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OtpPurpose, Prisma } from '@prisma/client';
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { isValidNationalId, nationalIdHash, protectNationalId } from '../common/national-id.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SmsService } from '../sms/sms.service.js';
import { AuthService } from './auth.service.js';

const OTP_TTL_MS = 5 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const RESEND_AFTER_MS = 60_000;
const MAX_SENDS_PER_HOUR = 5;

/** Phone-OTP sign-in / sign-up for the customer app, with linking to existing (legacy / office) records. */
@Injectable()
export class CustomerAuthService {
  private readonly pepper: string;
  private readonly hmacKey: string;
  private readonly encKey: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sms: SmsService,
    private readonly auth: AuthService,
    config: ConfigService,
  ) {
    this.pepper = config.getOrThrow('JWT_ACCESS_SECRET');
    this.hmacKey = config.getOrThrow('NATIONAL_ID_HMAC_KEY');
    this.encKey = config.getOrThrow('NATIONAL_ID_ENC_KEY');
  }

  private hash(phone: string, purpose: OtpPurpose, code: string) {
    return createHash('sha256').update(`${phone}:${purpose}:${code}:${this.pepper}`).digest('hex');
  }

  private customerUser(phone: string) {
    return this.prisma.user.findFirst({ where: { phone, type: 'CUSTOMER' } });
  }

  async requestOtp(phone: string, purpose: OtpPurpose) {
    const existing = await this.customerUser(phone);
    if (purpose === 'LOGIN' && !existing) throw new NotFoundException('لا يوجد حساب بهذا الرقم، أنشئ حساباً جديداً');
    if (purpose === 'REGISTER' && existing) throw new ConflictException('هذا الرقم مسجل بالفعل، سجّل الدخول');
    if (existing && !existing.isActive) throw new UnauthorizedException('الحساب موقوف، تواصل مع خدمة العملاء');
    return this.sendCode(phone, purpose);
  }

  private async sendCode(phone: string, purpose: OtpPurpose) {
    const lastHour = await this.prisma.otpCode.findMany({
      where: { phone, createdAt: { gte: new Date(Date.now() - 3_600_000) } },
      orderBy: { id: 'desc' },
    });
    if (lastHour[0] && Date.now() - lastHour[0].createdAt.getTime() < RESEND_AFTER_MS) {
      throw new HttpException('انتظر دقيقة قبل طلب رمز جديد', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (lastHour.length >= MAX_SENDS_PER_HOUR) {
      throw new HttpException('تم تجاوز عدد المحاولات، حاول بعد ساعة', HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = String(randomInt(0, 10_000)).padStart(4, '0');
    await this.prisma.otpCode.create({
      data: { phone, purpose, codeHash: this.hash(phone, purpose, code), expiresAt: new Date(Date.now() + OTP_TTL_MS) },
    });
    await this.sms.send(
      phone,
      purpose === 'DELETE_ACCOUNT'
        ? `رمز تأكيد حذف حسابك في Spring هو ${code}. لا تشاركه مع أحد. إذا لم تطلب الحذف تجاهل الرسالة.`
        : `رمز التحقق الخاص بك في Spring هو ${code}. صالح لمدة 5 دقائق.`,
    );
    return {
      sent: true,
      resendAfterSeconds: RESEND_AFTER_MS / 1000,
      // Only while no real SMS provider is configured, so the app can be tested end to end.
      ...(this.sms.isDev && { devCode: code }),
    };
  }

  /** Checks and consumes the latest code for this phone/purpose. */
  private async verify(phone: string, purpose: OtpPurpose, code: string) {
    const otp = await this.prisma.otpCode.findFirst({
      where: { phone, purpose, consumedAt: null },
      orderBy: { id: 'desc' },
    });
    if (!otp || otp.expiresAt < new Date()) throw new BadRequestException('انتهت صلاحية الرمز، اطلب رمزاً جديداً');
    if (otp.attempts >= OTP_MAX_ATTEMPTS) throw new BadRequestException('تم تجاوز عدد المحاولات، اطلب رمزاً جديداً');
    const ok = timingSafeEqual(Buffer.from(otp.codeHash), Buffer.from(this.hash(phone, purpose, code)));
    if (!ok) {
      await this.prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
      throw new BadRequestException('رمز التحقق غير صحيح');
    }
    await this.prisma.otpCode.update({ where: { id: otp.id }, data: { consumedAt: new Date() } });
  }

  /** Sends the confirmation code for deleting the signed-in customer's account. */
  async requestDeleteOtp(userId: number) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.phone || user.type !== 'CUSTOMER' || !user.isActive) throw new UnauthorizedException();
    await this.assertDeletable(userId);
    return this.sendCode(user.phone, 'DELETE_ACCOUNT');
  }

  /** Open visits or orders must be finished or cancelled first, so nobody shows up at a deleted address. */
  private async assertDeletable(userId: number) {
    const c = await this.prisma.customer.findUnique({ where: { userId } });
    if (!c) return;
    const [requests, orders] = await Promise.all([
      this.prisma.serviceRequest.count({ where: { customerId: c.id, status: { in: ['PENDING', 'SCHEDULED', 'ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'] } } }),
      this.prisma.order.count({ where: { customerId: c.id, status: { in: ['NEW', 'PREPARING', 'OUT_FOR_DELIVERY'] } } }),
    ]);
    if (requests || orders) {
      throw new ConflictException('عندك طلبات لسه مفتوحة. ألغِها أو انتظر لحد ما تخلص، وبعدها تقدر تحذف الحساب');
    }
  }

  /**
   * Deletes the customer's account: personal data is erased, the login is disabled and every session
   * revoked. Invoices, payments and visit history stay (required for accounting) but no longer identify the person.
   */
  async deleteAccount(userId: number, code: string, reason?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.phone || user.type !== 'CUSTOMER' || !user.isActive) throw new UnauthorizedException();
    await this.assertDeletable(userId);
    await this.verify(user.phone, 'DELETE_ACCOUNT', code);
    const phone = user.phone;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const c = await tx.customer.findUnique({ where: { userId } });
      if (c) {
        await tx.customer.update({
          where: { id: c.id },
          data: {
            userId: null, name: 'عميل محذوف', phone: `deleted-${c.id}`, altPhone: null,
            nationalIdHash: null, nationalIdEncrypted: null, nationalIdLast4: null,
          },
        });
        await tx.address.updateMany({ where: { customerId: c.id, archivedAt: null }, data: { archivedAt: now, isDefault: false } });
        await tx.address.updateMany({
          where: { customerId: c.id },
          data: { label: null, street: null, building: null, floor: null, apartment: null, details: null, latitude: null, longitude: null },
        });
        await tx.favorite.deleteMany({ where: { customerId: c.id } });
        await tx.cart.deleteMany({ where: { customerId: c.id } });
      }
      await tx.user.update({ where: { id: userId }, data: { name: 'عميل محذوف', phone: null, isActive: false } });
      await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.pushToken.deleteMany({ where: { userId } });
      await tx.notification.deleteMany({ where: { userId } });
      await tx.otpCode.deleteMany({ where: { phone } });
      await tx.auditLog.create({
        data: {
          actorId: userId, action: 'customer.account_deleted', entity: 'Customer', entityId: String(c?.id ?? ''),
          data: (reason ? { reason: reason.slice(0, 300) } : {}) as Prisma.InputJsonValue,
        },
      });
    });
    return { deleted: true };
  }

  async login(phone: string, code: string, userAgent?: string) {
    await this.verify(phone, 'LOGIN', code);
    const user = await this.customerUser(phone);
    if (!user || !user.isActive) throw new UnauthorizedException();
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return this.auth.issueTokens(user, userAgent);
  }

  /**
   * Creates the customer account after OTP. If the office or the legacy import already has a customer
   * with this mobile number, the account is linked to it so the customer immediately sees their devices
   * and upcoming maintenance. Linking requires the phone (proven by OTP) to match; a matching national ID
   * on a record with a different phone is NOT linked automatically.
   * The national ID is optional; when given it is validated and used to pick the right record.
   */
  async register(phone: string, code: string, name: string, nationalId: string | undefined, userAgent?: string) {
    const nid = nationalId?.trim() || undefined;
    if (nid && !isValidNationalId(nid)) throw new BadRequestException('الرقم القومي غير صحيح');
    if (await this.customerUser(phone)) throw new ConflictException('هذا الرقم مسجل بالفعل، سجّل الدخول');

    const idHash = nid ? nationalIdHash(nid, this.hmacKey) : null;
    if (idHash) {
      const byNationalId = await this.prisma.customer.findUnique({ where: { nationalIdHash: idHash } });
      if (byNationalId?.userId) throw new ConflictException('الرقم القومي مسجل بحساب آخر، تواصل مع خدمة العملاء');
      if (byNationalId && byNationalId.phone !== phone && byNationalId.altPhone !== phone) {
        throw new ConflictException('الرقم القومي مسجل برقم موبايل مختلف، تواصل مع خدمة العملاء لتحديث رقمك');
      }
    }

    await this.verify(phone, 'REGISTER', code);

    const result = await this.prisma.$transaction(async (tx) => {
      const candidates = await tx.customer.findMany({
        where: { userId: null, OR: [{ phone }, { altPhone: phone }] },
        orderBy: { id: 'asc' },
      });
      // With a national ID: prefer the record carrying it, then one without any ID. A record with a
      // different national ID belongs to someone else on a shared number: leave it alone.
      // Without one: prefer a record without an ID; if this phone has exactly one record, it is theirs
      // (the phone is proven by OTP).
      const match = idHash
        ? (candidates.find((c) => c.nationalIdHash === idHash) ?? candidates.find((c) => c.nationalIdHash === null))
        : (candidates.find((c) => c.nationalIdHash === null) ?? (candidates.length === 1 ? candidates[0] : undefined));
      const user = await tx.user.create({ data: { type: 'CUSTOMER', name: match?.name ?? name, phone, lastLoginAt: new Date() } });
      const idFields = nid ? protectNationalId(nid, this.hmacKey, this.encKey) : {};

      let customer;
      if (match) {
        customer = await tx.customer.update({ where: { id: match.id }, data: { userId: user.id, ...idFields } });
      } else {
        customer = await tx.customer.create({ data: { userId: user.id, name, phone, ...idFields } });
      }
      if (candidates.length > (match ? 1 : 0)) {
        await tx.auditLog.create({
          data: {
            actorId: user.id,
            action: 'customer.possible_duplicate',
            entity: 'Customer',
            entityId: String(customer.id),
            data: { phone, otherCustomerIds: candidates.filter((c) => c.id !== match?.id).map((c) => c.id) } as Prisma.InputJsonValue,
          },
        });
      }
      const devices = await tx.customerDevice.count({ where: { customerId: customer.id } });
      return { user, linked: !!match, devices };
    });

    const tokens = await this.auth.issueTokens(result.user, userAgent);
    return { ...tokens, linkedExistingRecord: result.linked, devices: result.devices };
  }
}
