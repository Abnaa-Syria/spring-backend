import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PageQuery, toPage } from '../common/pagination.js';
import { notify } from '../notifications/notifications.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { cashBalance, pendingHandovers } from './cash-ledger.js';
import { HandoverQuery, RecordHandoverDto, ReviewHandoverDto } from './custody.dto.js';

type Tx = Prisma.TransactionClient;

/** Moves an approved amount out of the technician's cash custody. Caller holds the technician lock. */
async function postHandover(tx: Tx, handoverId: number, technicianId: number, amount: Prisma.Decimal, actorId: number) {
  const balance = await cashBalance(tx, technicianId);
  if (amount.gt(balance)) {
    throw new ConflictException(`المبلغ (${amount}) أكبر من النقدية في عهدة الفني (${balance})`);
  }
  await tx.cashLedgerEntry.create({
    data: { technicianId, type: 'HANDOVER', amount, handoverId, note: 'توريد للخزينة', createdById: actorId },
  });
}

@Injectable()
export class CustodyService {
  constructor(private readonly prisma: PrismaService) {}

  /** Cash in hand per technician, plus handovers waiting for review. */
  async cashOverview() {
    const techs = await this.prisma.technician.findMany({
      select: { id: true, code: true, user: { select: { name: true, isActive: true } } },
      orderBy: { id: 'asc' },
    });
    return Promise.all(
      techs.map(async (t) => ({
        technicianId: t.id,
        code: t.code,
        name: t.user.name,
        isActive: t.user.isActive,
        cashInHand: await cashBalance(this.prisma, t.id),
        pendingHandovers: await pendingHandovers(this.prisma, t.id),
      })),
    );
  }

  async cashEntries(technicianId: number, q: PageQuery) {
    const where = { technicianId };
    const [items, total, balance] = await Promise.all([
      this.prisma.cashLedgerEntry.findMany({
        where,
        include: {
          payment: { select: { invoice: { select: { id: true, number: true } } } },
          createdBy: { select: { name: true } },
        },
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.cashLedgerEntry.count({ where }),
      cashBalance(this.prisma, technicianId),
    ]);
    return { ...toPage(items, total, q), balance };
  }

  async handovers(q: HandoverQuery) {
    const where: Prisma.CashHandoverWhereInput = q.status ? { status: q.status } : {};
    const [items, total] = await this.prisma.$transaction([
      this.prisma.cashHandover.findMany({
        where,
        include: {
          technician: { select: { id: true, code: true, user: { select: { name: true } } } },
          reviewedBy: { select: { name: true } },
        },
        orderBy: { id: 'desc' },
        skip: q.skip,
        take: q.pageSize,
      }),
      this.prisma.cashHandover.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  /** The office received cash from a technician in person: recorded and approved in one step. */
  recordHandover(dto: RecordHandoverDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      await cashBalance(tx, dto.technicianId, { lock: true });
      const amount = new Prisma.Decimal(dto.amount);
      const h = await tx.cashHandover.create({
        data: {
          technicianId: dto.technicianId, amount, status: 'APPROVED', note: dto.note,
          reviewedById: actorId, reviewedAt: new Date(),
        },
      });
      await postHandover(tx, h.id, dto.technicianId, amount, actorId);
      return h;
    });
  }

  /** Approve or reject a handover the technician submitted from the app. */
  reviewHandover(id: number, dto: ReviewHandoverDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      const h = await tx.cashHandover.findUniqueOrThrow({ where: { id } });
      await cashBalance(tx, h.technicianId, { lock: true });
      const fresh = await tx.cashHandover.findUniqueOrThrow({ where: { id } });
      if (fresh.status !== 'SUBMITTED') throw new ConflictException('تمت مراجعة هذا التوريد بالفعل');
      if (!dto.approve && !dto.note?.trim()) throw new BadRequestException('اذكر سبب الرفض');
      if (dto.approve) await postHandover(tx, h.id, h.technicianId, h.amount, actorId);
      const tech = await tx.technician.findUniqueOrThrow({ where: { id: h.technicianId } });
      await notify(
        tx, tech.userId,
        dto.approve ? 'تم استلام التوريد' : 'تم رفض التوريد',
        dto.approve ? `${h.amount} ج.م` : `${h.amount} ج.م — ${dto.note}`,
        { handoverId: h.id },
      );
      return tx.cashHandover.update({
        where: { id },
        data: { status: dto.approve ? 'APPROVED' : 'REJECTED', reviewedById: actorId, reviewedAt: new Date(), note: dto.note ?? h.note },
      });
    });
  }
}
