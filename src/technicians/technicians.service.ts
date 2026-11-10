import { Injectable } from '@nestjs/common';
import { Prisma, ServiceStatus } from '@prisma/client';
import bcrypt from 'bcrypt';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateTechnicianDto, TechnicianQuery, UpdateTechnicianDto } from './technicians.dto.js';

/** Statuses that count as work currently on a technician's plate. */
export const OPEN_STATUSES: ServiceStatus[] = ['ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'];

const select = {
  id: true, code: true, serviceArea: true, governorates: true, areaIds: true, isAvailable: true, createdAt: true,
  user: { select: { id: true, name: true, username: true, phone: true, isActive: true } },
  specializations: { select: { specialization: true } },
  _count: { select: { requests: { where: { status: { in: OPEN_STATUSES } } } } },
} satisfies Prisma.TechnicianSelect;

type Row = Prisma.TechnicianGetPayload<{ select: typeof select }>;

const shape = (t: Row) => ({
  id: t.id,
  code: t.code,
  name: t.user.name,
  username: t.user.username,
  phone: t.user.phone,
  isActive: t.user.isActive,
  isAvailable: t.isAvailable,
  serviceArea: t.serviceArea,
  governorates: Array.isArray(t.governorates) ? (t.governorates as string[]) : [],
  areaIds: Array.isArray(t.areaIds) ? (t.areaIds as number[]) : [],
  specializations: t.specializations.map((s) => s.specialization),
  openTasks: t._count.requests,
  createdAt: t.createdAt,
});

@Injectable()
export class TechniciansService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: TechnicianQuery) {
    const where: Prisma.TechnicianWhereInput = {
      ...(q.specialization && { specializations: { some: { specialization: q.specialization } } }),
      ...(q.available !== undefined && { isAvailable: q.available, user: { isActive: true } }),
      ...(q.serviceArea && { serviceArea: { contains: q.serviceArea } }),
      ...(q.search && {
        OR: [
          { code: { contains: q.search } },
          { user: { name: { contains: q.search } } },
          { user: { phone: { contains: q.search } } },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.technician.findMany({ where, select, skip: q.skip, take: q.pageSize, orderBy: { id: 'desc' } }),
      this.prisma.technician.count({ where }),
    ]);
    return toPage(rows.map(shape), total, q);
  }

  async get(id: number) {
    return shape(await this.prisma.technician.findUniqueOrThrow({ where: { id }, select }));
  }

  /** Everything the technician profile page shows: tasks, custody, cash and 30-day performance. */
  async overview(id: number) {
    const tech = await this.get(id);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const taskSelect = {
      id: true, number: true, kind: true, status: true, priority: true, scheduledAt: true, completedAt: true, rating: true,
      customer: { select: { id: true, name: true } },
      address: { select: { city: true, area: true } },
    } satisfies Prisma.ServiceRequestSelect;
    const warehouse = await this.prisma.warehouse.findUnique({ where: { technicianId: id } });
    const [open, recent, completed30, rating30, revenue30, stock, cashRows, handovers, leads] = await Promise.all([
      this.prisma.serviceRequest.findMany({ where: { technicianId: id, status: { in: OPEN_STATUSES } }, select: taskSelect, orderBy: { scheduledAt: 'asc' } }),
      this.prisma.serviceRequest.findMany({ where: { technicianId: id, status: 'COMPLETED' }, select: taskSelect, orderBy: { completedAt: 'desc' }, take: 10 }),
      this.prisma.serviceRequest.count({ where: { technicianId: id, status: 'COMPLETED', completedAt: { gte: since } } }),
      this.prisma.serviceRequest.aggregate({ where: { technicianId: id, ratedAt: { gte: since } }, _avg: { rating: true }, _count: { rating: true } }),
      this.prisma.invoice.aggregate({ where: { technicianId: id, status: 'ISSUED', issuedAt: { gte: since } }, _sum: { total: true } }),
      warehouse
        ? this.prisma.stockBalance.findMany({
            where: { warehouseId: warehouse.id, quantity: { gt: 0 } },
            include: { product: { select: { id: true, nameAr: true, sku: true, price: true } } },
          })
        : [],
      this.prisma.cashLedgerEntry.groupBy({ by: ['type'], where: { technicianId: id }, _sum: { amount: true }, orderBy: { type: 'asc' } }),
      this.prisma.cashHandover.findMany({ where: { technicianId: id }, orderBy: { id: 'desc' }, take: 5 }),
      this.prisma.lead.groupBy({ by: ['status'], where: { referrer: { technician: { id } } }, _count: { _all: true }, orderBy: { status: 'asc' } }),
    ]);
    const sum = (t: string) => Number(cashRows.find((r) => r.type === t)?._sum.amount ?? 0);
    return {
      ...tech,
      warehouseId: warehouse?.id ?? null,
      stats: {
        completed30: completed30,
        avgRating30: rating30._avg.rating,
        ratings30: rating30._count.rating,
        revenue30: Number(revenue30._sum.total ?? 0),
        cashInHand: sum('COLLECTION') + sum('ADJUSTMENT_IN') - sum('HANDOVER') - sum('ADJUSTMENT_OUT'),
        leads: Object.fromEntries(leads.map((l) => [l.status, (l._count as { _all: number })._all])),
      },
      open,
      recent,
      stock: stock.map((s) => ({ ...s.product, quantity: s.quantity })),
      handovers,
    };
  }

  /** Creates the login user, the technician profile and the technician's custody warehouse together. */
  async create(dto: CreateTechnicianDto) {
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const t = await this.prisma.technician.create({
      data: {
        code: dto.code,
        serviceArea: dto.serviceArea,
        governorates: dto.governorates ?? [],
        areaIds: dto.areaIds ?? [],
        user: {
          create: { type: 'TECHNICIAN', name: dto.name, username: dto.username, phone: dto.phone, passwordHash },
        },
        specializations: { create: dto.specializations.map((specialization) => ({ specialization })) },
        warehouse: { create: { type: 'TECHNICIAN', name: `عهدة ${dto.name}` } },
      },
      select,
    });
    return shape(t);
  }

  async update(id: number, dto: UpdateTechnicianDto) {
    const t = await this.prisma.technician.update({
      where: { id },
      data: {
        code: dto.code,
        serviceArea: dto.serviceArea,
        ...(dto.governorates !== undefined && { governorates: dto.governorates }),
        ...(dto.areaIds !== undefined && { areaIds: dto.areaIds }),
        isAvailable: dto.isAvailable,
        user: { update: { name: dto.name, phone: dto.phone, isActive: dto.isActive } },
        ...(dto.specializations && {
          specializations: {
            deleteMany: {},
            create: dto.specializations.map((specialization) => ({ specialization })),
          },
        }),
      },
      select,
    });
    if (dto.isActive === false) await this.revokeSessions(t.user.id);
    return shape(t);
  }

  async resetPassword(id: number, password: string) {
    const t = await this.prisma.technician.findUniqueOrThrow({ where: { id } });
    await this.prisma.user.update({
      where: { id: t.userId },
      data: { passwordHash: await bcrypt.hash(password, 12) },
    });
    await this.revokeSessions(t.userId);
  }

  private revokeSessions(userId: number) {
    return this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
