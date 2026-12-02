import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, ServiceStatus } from '@prisma/client';
import { issueVisitInvoice } from '../billing/invoicing.js';
import { toPage } from '../common/pagination.js';
import { cashBalance, pendingHandovers } from '../custody/cash-ledger.js';
import { replaceAddress } from '../customers/address.js';
import type { AddressDto } from '../customers/customers.dto.js';
import { FilesService } from '../files/files.service.js';
import { collectInstallments, installmentSummary } from '../maintenance/installments.js';
import { scheduleAfterVisit, setting } from '../maintenance/schedule.js';
import { stageName } from '../maintenance/stages.js';
import { notifyStaff } from '../notifications/notifications.js';
import { SERVICE_KIND_FEE_LABEL, feeToInvoice } from '../zones/pricing.js';
import { notifyCustomer } from '../notifications/notify-customer.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { OPEN_STATUSES } from '../technicians/technicians.service.js';
import {
  CompleteTaskDto, FieldStatus, IssueInvoiceDto, ProductLookupQuery, SubmitHandoverDto, TaskQuery,
} from './technician-app.dto.js';

/** Allowed field transitions. A technician may skip "on the way" (e.g. two visits in the same building). */
const NEXT: Partial<Record<ServiceStatus, FieldStatus[]>> = {
  ASSIGNED: ['ON_THE_WAY', 'ARRIVED'],
  ON_THE_WAY: ['ARRIVED'],
  ARRIVED: ['IN_PROGRESS'],
};

const taskListSelect = {
  id: true, number: true, kind: true, priority: true, status: true, scheduledAt: true, preferredSlot: true,
  customer: { select: { name: true, phone: true } },
  address: { select: { governorate: true, city: true, area: true, street: true, latitude: true, longitude: true } },
} satisfies Prisma.ServiceRequestSelect;

@Injectable()
export class TechnicianAppService {
  constructor(private readonly prisma: PrismaService, private readonly files: FilesService) {}

  async technicianOf(userId: number) {
    const t = await this.prisma.technician.findUnique({ where: { userId } });
    if (!t) throw new ForbiddenException('الحساب غير مرتبط بفني');
    return t;
  }

  async profile(userId: number) {
    const t = await this.prisma.technician.findUniqueOrThrow({
      where: { userId },
      include: { user: { select: { name: true, phone: true, username: true } }, specializations: true },
    });
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [open, completedToday, inProgress] = await Promise.all([
      this.prisma.serviceRequest.count({ where: { technicianId: t.id, status: { in: OPEN_STATUSES } } }),
      this.prisma.serviceRequest.count({ where: { technicianId: t.id, status: 'COMPLETED', completedAt: { gte: today } } }),
      this.prisma.serviceRequest.count({ where: { technicianId: t.id, status: { in: ['ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'] } } }),
    ]);
    return {
      id: t.id,
      code: t.code,
      name: t.user.name,
      phone: t.user.phone,
      specializations: t.specializations.map((s) => s.specialization),
      stats: { open, inProgress, completedToday },
    };
  }

  async tasks(userId: number, q: TaskQuery) {
    const t = await this.technicianOf(userId);
    const where: Prisma.ServiceRequestWhereInput = q.scope === 'past'
      ? { technicianId: t.id, status: { in: ['COMPLETED', 'CANCELLED'] } }
      : { technicianId: t.id, status: { in: OPEN_STATUSES } };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.serviceRequest.findMany({
        where,
        select: taskListSelect,
        orderBy: q.scope === 'past' ? { updatedAt: 'desc' } : [{ priority: 'desc' }, { scheduledAt: 'asc' }],
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.serviceRequest.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async task(userId: number, id: number) {
    const t = await this.technicianOf(userId);
    const r = await this.prisma.serviceRequest.findFirst({
      where: { id, technicianId: t.id },
      include: {
        customer: { select: { id: true, name: true, phone: true, altPhone: true, isBlacklisted: true, blacklistReason: true, notes: true } },
        address: true,
        device: {
          include: {
            product: { select: { id: true, nameAr: true } },
            cartridges: { where: { removedAt: null }, orderBy: { stage: 'asc' } },
            installmentPlan: { include: { installments: { orderBy: { seq: 'asc' } } } },
            maintenance: {
              where: { tdsOut: { not: null } },
              orderBy: { performedAt: 'desc' },
              take: 5,
              select: { performedAt: true, tdsIn: true, tdsOut: true },
            },
          },
        },
        invoice: { include: { items: true, payments: { select: { method: true, status: true, amount: true } } } },
        attachments: {
          select: { fileId: true, file: { select: { mimeType: true, createdAt: true, uploadedBy: { select: { type: true } } } } },
        },
      },
    });
    if (!r) throw new NotFoundException();
    const recentActivity = await this.prisma.customerActivity.findMany({
      where: { customerId: r.customerId, ...(r.deviceId && { OR: [{ deviceId: r.deviceId }, { deviceId: null }] }) },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 8,
      select: { occurredAt: true, kind: true, text: true, amount: true, staffName: true },
    });
    const { device, ...rest } = r;
    return {
      ...rest,
      device: device && (({ installmentPlan, maintenance, ...d }) => ({
        ...d,
        cartridges: d.cartridges.map((c) => ({ ...c, name: stageName(c.stage) })),
        installments: installmentSummary(installmentPlan),
        tdsReadings: maintenance,
      }))(device),
      recentActivity,
      membraneTdsAlert: await setting(this.prisma, 'maintenance.membraneTdsAlert'),
      // The fee the invoice will add on top of the products (locked at booking).
      visitFee: (await feeToInvoice(this.prisma, r)).toNumber(),
      visitFeeLabel: SERVICE_KIND_FEE_LABEL[r.kind],
    };
  }

  async updateStatus(userId: number, id: number, status: FieldStatus) {
    const t = await this.technicianOf(userId);
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockOwnTask(tx, t.id, id);
      if (!NEXT[r.status]?.includes(status)) {
        throw new ConflictException(`لا يمكن الانتقال من ${r.status} إلى ${status}`);
      }
      await tx.serviceRequest.update({ where: { id }, data: { status } });
      await tx.serviceStatusHistory.create({ data: { requestId: id, fromStatus: r.status, toStatus: status, changedById: userId } });
      if (status === 'ON_THE_WAY') await notifyCustomer(tx, r.customerId, 'الفني في الطريق إليك', r.number, { serviceRequestId: id });
      return { id, status };
    });
  }

  /** The customer moved: archive the visit address and record the corrected one (kept in history). */
  async updateAddress(userId: number, id: number, dto: AddressDto) {
    const t = await this.technicianOf(userId);
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockOwnTask(tx, t.id, id);
      if (r.status === 'COMPLETED' || r.status === 'CANCELLED') throw new ConflictException('المهمة مغلقة');
      return replaceAddress(tx, r.customerId, r.addressId, dto, userId);
    });
  }

  /** Photo of the fault / installation, uploaded first via POST /files. */
  async attach(userId: number, id: number, fileId: number) {
    const t = await this.technicianOf(userId);
    await this.files.assertOwned(fileId, userId);
    const r = await this.prisma.serviceRequest.findFirst({ where: { id, technicianId: t.id } });
    if (!r) throw new NotFoundException();
    // Visit photos are taken on site: after arrival and while the work is in progress.
    if (r.status !== 'ARRIVED' && r.status !== 'IN_PROGRESS') {
      throw new ConflictException('رفع الصور متاح بعد الوصول للعميل وأثناء تنفيذ الخدمة');
    }
    await this.prisma.serviceRequestAttachment.upsert({
      where: { requestId_fileId: { requestId: id, fileId } },
      update: {},
      create: { requestId: id, fileId },
    });
    return { requestId: id, fileId };
  }

  async issueInvoice(userId: number, id: number, dto: IssueInvoiceDto) {
    const t = await this.technicianOf(userId);
    if (dto.payment.receiptFileId) await this.files.assertOwned(dto.payment.receiptFileId, userId);
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockOwnTask(tx, t.id, id);
      // A retry after a successful issue must still return the invoice, whatever the task status is now.
      const replay = await tx.invoice.findUnique({ where: { idempotencyKey: dto.idempotencyKey } });
      if (!replay && r.status !== 'IN_PROGRESS') throw new ConflictException('ابدأ تنفيذ المهمة قبل إصدار الفاتورة');
      return issueVisitInvoice(tx, {
        serviceRequestId: id,
        technicianId: t.id,
        actorUserId: userId,
        idempotencyKey: dto.idempotencyKey,
        items: dto.items,
        payment: dto.payment,
      });
    });
  }

  async complete(userId: number, id: number, dto: CompleteTaskDto) {
    const t = await this.technicianOf(userId);
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockOwnTask(tx, t.id, id);
      if (r.status !== 'IN_PROGRESS') throw new ConflictException('المهمة ليست قيد التنفيذ');
      const now = new Date();
      await tx.serviceRequest.update({ where: { id }, data: { status: 'COMPLETED', completedAt: now } });
      await tx.serviceStatusHistory.create({
        data: { requestId: id, fromStatus: r.status, toStatus: 'COMPLETED', changedById: userId, note: dto.notes },
      });
      await notifyCustomer(tx, r.customerId, 'تمت الخدمة بنجاح', `${r.number} — قيّم تجربتك مع الفني`, { serviceRequestId: id });
      const techName = (await tx.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? '';
      await notifyStaff(tx, 'service.read', 'تم إنهاء زيارة', `${r.number} — الفني ${techName}`, { serviceRequestId: id });
      const stages = [...new Set(dto.stagesChanged ?? [])].sort((a, b) => a - b);
      let nextMaintenanceAt: Date | undefined;
      let membraneAlert = false;
      let installments: Awaited<ReturnType<typeof collectInstallments>> | undefined;
      if (r.deviceId) {
        const record = await tx.maintenanceRecord.create({
          data: {
            deviceId: r.deviceId, serviceRequestId: id, technicianId: t.id, performedAt: now, notes: dto.notes,
            tdsIn: dto.tdsIn, tdsOut: dto.tdsOut,
          },
        });
        nextMaintenanceAt = await scheduleAfterVisit(tx, {
          deviceId: r.deviceId, serviceRequestId: id, maintenanceRecordId: record.id, performedAt: now, stagesChanged: stages,
        });
        if (dto.installmentCollected) {
          installments = await collectInstallments(tx, {
            deviceId: r.deviceId, amount: dto.installmentCollected, technicianId: t.id, actorUserId: userId, at: now, reference: r.number,
          });
        }
        const threshold = await setting(tx, 'maintenance.membraneTdsAlert');
        membraneAlert = threshold > 0 && dto.tdsOut != null && dto.tdsOut >= threshold && !stages.includes(4);
        if (membraneAlert) {
          await notifyStaff(tx, 'service.read', 'الأملاح عالية: الممبرين محتاجة تتغير', `${r.number} — قراءة الخارج ${dto.tdsOut}`, { serviceRequestId: id });
        }
      } else if (dto.installmentCollected || stages.length || dto.tdsOut != null || dto.tdsIn != null) {
        throw new BadRequestException('الزيارة دي مش مربوطة بجهاز: اربطها بجهاز العميل من المكتب الأول');
      }

      // The visit goes into the customer's history, like a line on the Excel card.
      const invoice = await tx.invoice.findUnique({ where: { serviceRequestId: id }, select: { status: true, total: true } });
      const lines = [
        `${r.kind === 'INSTALLATION' ? 'تم التركيب' : 'تمت الزيارة'} (${r.number})`,
        stages.length ? `تم تغيير: ${stages.map(stageName).join(' + ')}` : '',
        dto.tdsIn != null || dto.tdsOut != null ? `الأملاح: داخل ${dto.tdsIn ?? '—'} / خارج ${dto.tdsOut ?? '—'}` : '',
        dto.notes?.trim() ?? '',
      ].filter(Boolean);
      await tx.customerActivity.create({
        data: {
          customerId: r.customerId, deviceId: r.deviceId, occurredAt: now, serviceRequestId: id,
          kind: r.kind === 'INSTALLATION' ? 'INSTALLATION' : r.kind === 'FAULT_REPORT' ? 'COMPLAINT' : 'MAINTENANCE',
          text: lines.join('\n'), amount: invoice?.status === 'ISSUED' ? invoice.total : null,
          staffName: techName.slice(0, 80), createdById: userId,
        },
      });
      if (installments) {
        await tx.customerActivity.create({
          data: {
            customerId: r.customerId, deviceId: r.deviceId, occurredAt: now, serviceRequestId: id, kind: 'COLLECTION',
            text: `تحصيل أقساط مع الزيارة ${r.number} (قسط ${installments.seqs.join('، ')}) — المتبقي ${installments.remaining} ج.م`,
            amount: installments.amount, staffName: techName.slice(0, 80), createdById: userId,
          },
        });
      }
      return { id, status: 'COMPLETED' as const, nextMaintenanceAt, membraneAlert, installments };
    });
  }

  /** Product custody + cash custody for the technician's own screen. */
  async custody(userId: number) {
    const t = await this.technicianOf(userId);
    const warehouse = await this.prisma.warehouse.findUnique({ where: { technicianId: t.id } });
    const [products, cash, pending] = await Promise.all([
      warehouse
        ? this.prisma.stockBalance.findMany({
            where: { warehouseId: warehouse.id, quantity: { gt: 0 } },
            include: { product: { select: { id: true, sku: true, nameAr: true, type: true, price: true } } },
            orderBy: { productId: 'asc' },
          })
        : [],
      cashBalance(this.prisma, t.id),
      pendingHandovers(this.prisma, t.id),
    ]);
    return {
      products: products.map((b) => ({ ...b.product, quantity: b.quantity })),
      cash: { inHand: cash, pendingHandover: pending, available: cash.minus(pending) },
    };
  }

  /** Catalog lookup for adding products to a visit invoice, with how many the technician carries. */
  async products(userId: number, q: ProductLookupQuery) {
    const t = await this.technicianOf(userId);
    const warehouse = await this.prisma.warehouse.findUnique({ where: { technicianId: t.id } });
    const where: Prisma.ProductWhereInput = {
      isActive: true,
      ...(q.search && { OR: [{ nameAr: { contains: q.search } }, { sku: { contains: q.search } }] }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        select: {
          id: true, sku: true, nameAr: true, type: true, price: true,
          images: { take: 1, orderBy: { sortOrder: 'asc' }, select: { url: true } },
          stockBalances: { where: { warehouseId: warehouse?.id ?? -1 }, select: { quantity: true } },
        },
        orderBy: [{ type: 'asc' }, { nameAr: 'asc' }],
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);
    return toPage(
      items.map(({ stockBalances, images, ...p }) => ({ ...p, image: images[0]?.url ?? null, inCustody: stockBalances[0]?.quantity ?? 0 })),
      total,
      q,
    );
  }

  async submitHandover(userId: number, dto: SubmitHandoverDto) {
    const t = await this.technicianOf(userId);
    return this.prisma.$transaction(async (tx) => {
      const balance = await cashBalance(tx, t.id, { lock: true });
      const available = balance.minus(await pendingHandovers(tx, t.id));
      const amount = new Prisma.Decimal(dto.amount);
      if (amount.gt(available)) throw new ConflictException(`المبلغ أكبر من النقدية المتاحة (${available})`);
      const h = await tx.cashHandover.create({ data: { technicianId: t.id, amount, note: dto.note } });
      const techName = (await tx.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name ?? '';
      await notifyStaff(tx, 'custody.approve', 'توريد نقدية بانتظار المراجعة', `${techName} — ${amount} ج.م`, { handoverId: h.id, technicianId: t.id });
      return h;
    });
  }

  private async lockOwnTask(tx: Prisma.TransactionClient, technicianId: number, id: number) {
    await tx.$queryRaw`SELECT id FROM service_requests WHERE id = ${id} FOR UPDATE`;
    const r = await tx.serviceRequest.findUnique({ where: { id } });
    if (!r || r.technicianId !== technicianId) throw new NotFoundException();
    return r;
  }
}
