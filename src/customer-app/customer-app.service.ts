import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { Prisma, ServiceStatus } from '@prisma/client';
import { nextDocumentNumber } from '../common/document-number.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { AddressDto } from '../customers/customers.dto.js';
import { replaceAddress } from '../customers/address.js';
import { installmentSummary } from '../maintenance/installments.js';
import { stageName } from '../maintenance/stages.js';
import { notify, notifyStaff } from '../notifications/notifications.js';
import { assertServiceArea, currentServiceFee, resolveAddressArea } from '../zones/pricing.js';
import { SERVICE_KIND_AR } from '../service-requests/service-requests.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CustomerServiceRequestDto, RateDto, ScopeQuery, UpdateMeDto } from './dto.js';

/** Visits the customer can still cancel themselves (the technician hasn't set off yet). */
const CUSTOMER_CANCELLABLE: ServiceStatus[] = ['PENDING', 'SCHEDULED', 'ASSIGNED'];
const OPEN: ServiceStatus[] = ['PENDING', 'SCHEDULED', 'ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'];

/** A cartridge as the customer reads it: the office stage name when there is no catalog product. */
const withStageName = <T extends { stage: number; product: { nameAr: string } | null }>(c: T) => ({
  ...c,
  product: { nameAr: c.product?.nameAr ?? stageName(c.stage) },
});

const installmentsSelect = {
  select: {
    total: true, downPayment: true, installmentCount: true, installmentAmount: true, startsAt: true,
    installments: { orderBy: { seq: 'asc' }, select: { seq: true, dueAt: true, amount: true, paidAmount: true, paidAt: true } },
  },
} as const;

const productCard = {
  select: { id: true, nameAr: true, sku: true, images: { take: 1, orderBy: { sortOrder: 'asc' }, select: { url: true } } },
} as const;

/** Customer-app account, addresses, devices and service requests. Everything is scoped to the caller's customer record. */
@Injectable()
export class CustomerAppService {
  constructor(private readonly prisma: PrismaService) {}

  async customerOf(userId: number) {
    const c = await this.prisma.customer.findUnique({ where: { userId } });
    if (!c) throw new ForbiddenException('الحساب غير مرتبط بعميل');
    return c;
  }

  // ── Account ──

  async me(userId: number) {
    const c = await this.customerOf(userId);
    const [devices, openRequests, orders, nextMaintenance, plans] = await Promise.all([
      this.prisma.customerDevice.count({ where: { customerId: c.id, status: 'ACTIVE' } }),
      this.prisma.serviceRequest.count({ where: { customerId: c.id, status: { in: OPEN } } }),
      this.prisma.order.count({ where: { customerId: c.id } }),
      this.prisma.customerDevice.findFirst({
        where: { customerId: c.id, status: 'ACTIVE', nextMaintenanceAt: { not: null } },
        orderBy: { nextMaintenanceAt: 'asc' },
        select: {
          id: true, modelName: true, nextMaintenanceAt: true, product: productCard,
          cartridges: { where: { removedAt: null, nextDueAt: { not: null } }, orderBy: { stage: 'asc' }, select: { stage: true, nextDueAt: true } },
        },
      }),
      this.prisma.installmentPlan.findMany({
        where: { device: { customerId: c.id, status: { not: 'REPLACED' } } },
        select: { deviceId: true, ...installmentsSelect.select },
      }),
    ]);
    // Stages due with the next maintenance (same day or earlier): what the visit will change.
    const dueStages = nextMaintenance
      ? nextMaintenance.cartridges.filter((k) => k.nextDueAt! <= nextMaintenance.nextMaintenanceAt!).map((k) => stageName(k.stage))
      : [];
    const summaries = plans.map((p) => ({ deviceId: p.deviceId, ...installmentSummary(p)! })).filter((p) => p.remaining.gt(0));
    const nextInstallment = summaries
      .filter((p) => p.next)
      .sort((a, b) => a.next!.dueAt.getTime() - b.next!.dueAt.getTime())[0];
    return {
      id: c.id,
      name: c.name,
      phone: c.phone,
      nationalIdLast4: c.nationalIdLast4,
      loyaltyPoints: c.loyaltyPoints,
      stats: { devices, openRequests, orders },
      nextMaintenance: nextMaintenance && { ...nextMaintenance, cartridges: undefined, dueStages },
      installments: summaries.length
        ? {
            dueNow: summaries.reduce((t, p) => t.plus(p.dueNow), new Prisma.Decimal(0)),
            remaining: summaries.reduce((t, p) => t.plus(p.remaining), new Prisma.Decimal(0)),
            next: nextInstallment && { deviceId: nextInstallment.deviceId, ...nextInstallment.next },
          }
        : null,
    };
  }

  async updateMe(userId: number, dto: UpdateMeDto) {
    const c = await this.customerOf(userId);
    if (dto.name) {
      await this.prisma.$transaction([
        this.prisma.customer.update({ where: { id: c.id }, data: { name: dto.name } }),
        this.prisma.user.update({ where: { id: userId }, data: { name: dto.name } }),
      ]);
    }
    return this.me(userId);
  }

  // ── Addresses ──

  async addresses(userId: number) {
    const c = await this.customerOf(userId);
    return this.prisma.address.findMany({ where: { customerId: c.id, archivedAt: null }, orderBy: [{ isDefault: 'desc' }, { id: 'desc' }] });
  }

  async addAddress(userId: number, dto: AddressDto) {
    const c = await this.customerOf(userId);
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.address.count({ where: { customerId: c.id, archivedAt: null } });
      const isDefault = dto.isDefault || count === 0;
      if (isDefault) await tx.address.updateMany({ where: { customerId: c.id }, data: { isDefault: false } });
      return tx.address.create({ data: { ...(await resolveAddressArea(tx, dto)), isDefault, customerId: c.id, createdById: userId } });
    });
  }

  async updateAddress(userId: number, id: number, dto: AddressDto) {
    const c = await this.customerOf(userId);
    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) await tx.address.updateMany({ where: { customerId: c.id }, data: { isDefault: false } });
      return replaceAddress(tx, c.id, id, dto, userId);
    });
  }

  async removeAddress(userId: number, id: number) {
    const c = await this.customerOf(userId);
    const open = await this.prisma.serviceRequest.count({ where: { addressId: id, status: { in: OPEN } } });
    if (open) throw new ConflictException('العنوان مرتبط بزيارة لم تكتمل بعد');
    const a = await this.prisma.address.findFirst({ where: { id, customerId: c.id, archivedAt: null } });
    if (!a) throw new NotFoundException();
    await this.prisma.address.update({ where: { id }, data: { archivedAt: new Date(), isDefault: false } });
  }

  // ── Devices ──

  async devices(userId: number) {
    const c = await this.customerOf(userId);
    const devices = await this.prisma.customerDevice.findMany({
      where: { customerId: c.id, status: { not: 'REPLACED' } },
      orderBy: { id: 'desc' },
      include: {
        product: productCard,
        cartridges: { where: { removedAt: null }, orderBy: { stage: 'asc' }, include: { product: { select: { nameAr: true } } } },
        installmentPlan: installmentsSelect,
      },
    });
    return devices.map(({ installmentPlan, cartridges, ...d }) => ({
      ...d,
      cartridges: cartridges.map(withStageName),
      installments: installmentSummary(installmentPlan),
    }));
  }

  async device(userId: number, id: number) {
    const c = await this.customerOf(userId);
    const d = await this.prisma.customerDevice.findFirst({
      where: { id, customerId: c.id },
      include: {
        product: { select: { id: true, nameAr: true, sku: true, warrantyMonths: true, images: { orderBy: { sortOrder: 'asc' }, select: { url: true } } } },
        address: true,
        cartridges: { orderBy: [{ removedAt: 'asc' }, { stage: 'asc' }], include: { product: { select: { nameAr: true } } } },
        installmentPlan: installmentsSelect,
        _count: { select: { maintenance: true } },
        maintenance: {
          orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
          take: 50,
          include: {
            technician: { select: { code: true, user: { select: { name: true } } } },
            serviceRequest: {
              select: {
                id: true, number: true, kind: true, rating: true,
                invoice: { select: { number: true, total: true, items: { select: { description: true, quantity: true } } } },
              },
            },
          },
        },
        serviceRequests: {
          where: { status: { in: OPEN } },
          orderBy: { id: 'desc' },
          select: { id: true, number: true, kind: true, status: true, scheduledAt: true, preferredDate: true },
        },
      },
    });
    if (!d) throw new NotFoundException();
    const { installmentPlan, ...rest } = d;
    return {
      ...rest,
      // Only the cartridges in the device now: the removed ones are already in the visit history.
      cartridges: d.cartridges.filter((k) => !k.removedAt).map(withStageName),
      installmentPlan: installmentPlan && { ...installmentPlan, ...installmentSummary(installmentPlan) },
    };
  }

  // ── Service requests ──

  async createRequest(userId: number, dto: CustomerServiceRequestDto) {
    const c = await this.customerOf(userId);
    const address = await this.prisma.address.findFirst({ where: { id: dto.addressId, customerId: c.id, archivedAt: null } });
    if (!address) throw new BadRequestException('العنوان غير موجود');
    await assertServiceArea(this.prisma, address.governorate, address.areaId);
    if (dto.deviceId && !(await this.prisma.customerDevice.count({ where: { id: dto.deviceId, customerId: c.id } }))) {
      throw new BadRequestException('الجهاز غير موجود');
    }
    const day = new Date(dto.preferredDate);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (day < today) throw new BadRequestException('اختر تاريخاً من اليوم أو بعده');
    if (dto.attachmentIds?.length) {
      const owned = await this.prisma.storedFile.count({ where: { id: { in: dto.attachmentIds }, uploadedById: userId } });
      if (owned !== dto.attachmentIds.length) throw new BadRequestException('صورة غير صالحة');
    }
    // A fault report is urgent by default; the office can raise it to emergency.
    const priority = dto.kind === 'FAULT_REPORT' ? 'URGENT' : 'NORMAL';

    return this.prisma.$transaction(async (tx) => {
      const number = await nextDocumentNumber(tx, 'SR');
      const created = await tx.serviceRequest.create({
        data: {
          number,
          serviceFee: await currentServiceFee(tx, dto.kind),
          customerId: c.id,
          addressId: address.id,
          deviceId: dto.deviceId,
          kind: dto.kind,
          priority,
          source: 'CUSTOMER_APP',
          status: 'PENDING',
          preferredDate: day,
          preferredSlot: dto.preferredSlot,
          description: dto.description,
          createdById: userId,
          statusHistory: { create: { toStatus: 'PENDING', changedById: userId } },
          attachments: dto.attachmentIds?.length ? { create: dto.attachmentIds.map((fileId) => ({ fileId })) } : undefined,
        },
        select: { id: true, number: true, status: true },
      });
      await notifyStaff(
        tx, 'service.assign',
        dto.kind === 'FAULT_REPORT' ? 'بلاغ عطل جديد من التطبيق' : 'طلب خدمة جديد من التطبيق',
        `${number} — ${SERVICE_KIND_AR[dto.kind]} — ${c.name}`,
        { serviceRequestId: created.id },
      );
      return created;
    });
  }

  async requests(userId: number, q: ScopeQuery) {
    const c = await this.customerOf(userId);
    const where: Prisma.ServiceRequestWhereInput = {
      customerId: c.id,
      ...(q.scope === 'past' && { status: { in: ['COMPLETED', 'CANCELLED'] } }),
      ...(q.scope === 'current' && { status: { in: OPEN } }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.serviceRequest.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
        select: {
          id: true, number: true, kind: true, status: true, priority: true, preferredDate: true, preferredSlot: true,
          scheduledAt: true, createdAt: true, completedAt: true, rating: true,
          device: { select: { id: true, modelName: true, product: productCard } },
          address: { select: { label: true, city: true, area: true, street: true } },
        },
      }),
      this.prisma.serviceRequest.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async request(userId: number, id: number) {
    const c = await this.customerOf(userId);
    const r = await this.prisma.serviceRequest.findFirst({
      where: { id, customerId: c.id },
      include: {
        address: true,
        device: { select: { id: true, modelName: true, serialNumber: true, product: productCard } },
        technician: { select: { code: true, user: { select: { name: true, phone: true } } } },
        statusHistory: { orderBy: { id: 'asc' }, select: { toStatus: true, createdAt: true } },
        invoice: { include: { items: true, payments: { select: { method: true, status: true, amount: true } } } },
        attachments: { select: { fileId: true } },
      },
    });
    if (!r) throw new NotFoundException();
    // Only show the technician's phone while the visit is active.
    const showPhone = r.technician && ['ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'].includes(r.status);
    return {
      ...r,
      technician: r.technician && { name: r.technician.user.name, code: r.technician.code, phone: showPhone ? r.technician.user.phone : null },
      canCancel: CUSTOMER_CANCELLABLE.includes(r.status),
      canRate: r.status === 'COMPLETED' && r.rating === null,
    };
  }

  async cancelRequest(userId: number, id: number, reason?: string) {
    const c = await this.customerOf(userId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM service_requests WHERE id = ${id} FOR UPDATE`;
      const r = await tx.serviceRequest.findFirst({ where: { id, customerId: c.id }, include: { technician: true } });
      if (!r) throw new NotFoundException();
      if (r.status === 'CANCELLED') throw new ConflictException('الطلب ملغي بالفعل');
      if (r.status === 'COMPLETED') throw new ConflictException('الخدمة اكتملت بالفعل');
      if (!CUSTOMER_CANCELLABLE.includes(r.status)) throw new ConflictException('لا يمكن إلغاء الطلب بعد توجه الفني إليك، تواصل مع خدمة العملاء');
      const note = `إلغاء من العميل${reason ? `: ${reason}` : ''}`;
      await tx.serviceRequest.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: note } });
      await tx.serviceAssignment.updateMany({ where: { requestId: id, unassignedAt: null }, data: { unassignedAt: new Date() } });
      await tx.serviceStatusHistory.create({ data: { requestId: id, fromStatus: r.status, toStatus: 'CANCELLED', changedById: userId, note } });
      if (r.technician) await notify(tx, r.technician.userId, 'تم إلغاء مهمة', `${r.number} — ألغاها العميل`, { serviceRequestId: id, type: 'cancelled' });
      await notifyStaff(tx, 'service.read', 'العميل ألغى طلب خدمة', `${r.number} — ${c.name}${reason ? ` — ${reason}` : ''}`, { serviceRequestId: id });
      return { id, status: 'CANCELLED' as const };
    });
  }

  async rate(userId: number, id: number, dto: RateDto) {
    const c = await this.customerOf(userId);
    const r = await this.prisma.serviceRequest.findFirst({ where: { id, customerId: c.id } });
    if (!r) throw new NotFoundException();
    if (r.status !== 'COMPLETED') throw new ConflictException('يمكن التقييم بعد اكتمال الخدمة');
    const updated = await this.prisma.serviceRequest.updateMany({
      where: { id, rating: null },
      data: { rating: dto.rating, ratingComment: dto.comment, ratedAt: new Date() },
    });
    if (!updated.count) throw new ConflictException('تم تقييم هذه الخدمة بالفعل');
    return { id, rating: dto.rating };
  }

  // ── Invoices ──

  async invoices(userId: number, q: PageQuery) {
    const c = await this.customerOf(userId);
    const where = { customerId: c.id };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
        select: {
          id: true, number: true, status: true, total: true, issuedAt: true,
          serviceRequest: { select: { number: true, kind: true } },
          order: { select: { number: true } },
        },
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async invoice(userId: number, id: number) {
    const c = await this.customerOf(userId);
    const inv = await this.prisma.invoice.findFirst({
      where: { id, customerId: c.id },
      include: {
        items: true,
        payments: { select: { method: true, status: true, amount: true, createdAt: true } },
        serviceRequest: { select: { number: true, kind: true } },
        order: { select: { number: true } },
        technician: { select: { user: { select: { name: true } } } },
      },
    });
    if (!inv) throw new NotFoundException();
    return inv;
  }
}
