import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InvoiceQuery, PaymentQuery, VerifyPaymentDto } from './billing.dto.js';
import { voidInvoice } from './invoicing.js';

const techBrief = { select: { id: true, code: true, user: { select: { name: true } } } } as const;

@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService) {}

  async invoices(q: InvoiceQuery) {
    const where: Prisma.InvoiceWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.technicianId && { technicianId: q.technicianId }),
      ...((q.from || q.to) && {
        issuedAt: { ...(q.from && { gte: new Date(q.from) }), ...(q.to && { lt: new Date(q.to) }) },
      }),
      ...(q.search && {
        OR: [
          { number: { contains: q.search } },
          { customer: { name: { contains: q.search } } },
          { customer: { phone: { contains: q.search } } },
        ],
      }),
    };
    const [items, total, sums] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          technician: techBrief,
          serviceRequest: { select: { id: true, number: true } },
          payments: { select: { method: true, status: true, amount: true } },
        },
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.invoice.count({ where }),
      this.prisma.invoice.aggregate({ where: { ...where, status: 'ISSUED' }, _sum: { total: true } }),
    ]);
    return { ...toPage(items, total, q), totalAmount: sums._sum.total ?? 0 };
  }

  invoice(id: number) {
    return this.prisma.invoice.findUniqueOrThrow({
      where: { id },
      include: {
        customer: { select: { id: true, name: true, phone: true } },
        technician: techBrief,
        serviceRequest: { select: { id: true, number: true, kind: true } },
        items: { include: { product: { select: { sku: true } } } },
        payments: {
          include: {
            verifiedBy: { select: { name: true } },
            receipt: { select: { id: true, mimeType: true } },
          },
        },
        issuedBy: { select: { name: true } },
        voidedBy: { select: { name: true } },
      },
    });
  }

  voidInvoice(id: number, reason: string, actorId: number) {
    return this.prisma.$transaction((tx) => voidInvoice(tx, id, reason, actorId));
  }

  async payments(q: PaymentQuery) {
    const where: Prisma.PaymentWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.method && { method: q.method }),
      ...(q.technicianId && { technicianId: q.technicianId }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        include: {
          invoice: { select: { id: true, number: true, customer: { select: { name: true, phone: true } } } },
          technician: techBrief,
          verifiedBy: { select: { name: true } },
        },
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.payment.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  /** Office confirms (or rejects) that an electronic transfer actually arrived. */
  async verifyPayment(id: number, dto: VerifyPaymentDto, actorId: number) {
    if (!dto.approve && !dto.reason?.trim()) throw new BadRequestException('اذكر سبب الرفض');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM payments WHERE id = ${id} FOR UPDATE`;
      const p = await tx.payment.findUniqueOrThrow({ where: { id }, include: { invoice: true } });
      if (p.status !== 'PENDING_VERIFICATION') throw new ConflictException('تمت مراجعة هذا الدفع بالفعل');
      if (p.invoice.status === 'VOID') throw new ConflictException('الفاتورة ملغاة');
      return tx.payment.update({
        where: { id },
        data: {
          status: dto.approve ? 'CONFIRMED' : 'REJECTED',
          rejectReason: dto.approve ? null : dto.reason,
          verifiedById: actorId,
          verifiedAt: new Date(),
        },
      });
    });
  }
}
