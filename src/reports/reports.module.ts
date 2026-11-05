import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';
import { Prisma } from '@prisma/client';
import { RequirePermissions } from '../common/auth.decorators.js';
import { cashBalance } from '../custody/cash-ledger.js';
import { setting } from '../maintenance/schedule.js';
import { PrismaService } from '../prisma/prisma.service.js';

class RangeQuery {
  @ApiPropertyOptional({ description: 'Inclusive start (ISO date). Default: first day of this month' })
  @IsOptional() @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Exclusive end (ISO date). Default: tomorrow' })
  @IsOptional() @IsDateString()
  to?: string;
}

const num = (d: Prisma.Decimal | null | undefined) => Number(d ?? 0);

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(q: RangeQuery) {
    const now = new Date();
    const from = q.from ? new Date(q.from) : new Date(now.getFullYear(), now.getMonth(), 1);
    const to = q.to ? new Date(q.to) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const issued: Prisma.InvoiceWhereInput = { status: 'ISSUED', issuedAt: { gte: from, lt: to } };
    const created = { createdAt: { gte: from, lt: to } };

    const [
      visitSales, orderSales, payments, requestsByStatus, requestsByKind, completed, rating,
      perTechnician, techRatings, topItems, leadsByStatus, leadsByReferrer, ordersByStatus, lowStock,
    ] = await Promise.all([
      this.prisma.invoice.aggregate({ where: { ...issued, serviceRequestId: { not: null } }, _sum: { total: true }, _count: true }),
      this.prisma.invoice.aggregate({ where: { ...issued, orderId: { not: null } }, _sum: { total: true }, _count: true }),
      this.prisma.payment.groupBy({
        by: ['method', 'status'],
        where: { invoice: issued },
        _sum: { amount: true },
        orderBy: { method: 'asc' },
      }),
      this.prisma.serviceRequest.groupBy({ by: ['status'], where: created, _count: { _all: true }, orderBy: { status: 'asc' } }),
      this.prisma.serviceRequest.groupBy({ by: ['kind'], where: created, _count: { _all: true }, orderBy: { kind: 'asc' } }),
      this.prisma.serviceRequest.count({ where: { status: 'COMPLETED', completedAt: { gte: from, lt: to } } }),
      this.prisma.serviceRequest.aggregate({ where: { ratedAt: { gte: from, lt: to } }, _avg: { rating: true }, _count: { rating: true } }),
      this.prisma.serviceRequest.groupBy({
        by: ['technicianId'],
        where: { status: 'COMPLETED', completedAt: { gte: from, lt: to }, technicianId: { not: null } },
        _count: { _all: true },
        orderBy: { technicianId: 'asc' },
      }),
      this.prisma.serviceRequest.groupBy({
        by: ['technicianId'],
        where: { ratedAt: { gte: from, lt: to }, technicianId: { not: null } },
        _avg: { rating: true },
        orderBy: { technicianId: 'asc' },
      }),
      this.prisma.invoiceItem.groupBy({
        by: ['productId'],
        where: { invoice: issued, productId: { not: null } },
        _sum: { quantity: true, lineTotal: true },
        orderBy: { _sum: { lineTotal: 'desc' } },
        take: 10,
      }),
      this.prisma.lead.groupBy({ by: ['status'], where: created, _count: { _all: true }, orderBy: { status: 'asc' } }),
      this.prisma.lead.groupBy({
        by: ['referrerId'],
        where: created,
        _count: { _all: true },
        orderBy: { _count: { referrerId: 'desc' } },
        take: 10,
      }),
      this.prisma.order.groupBy({ by: ['status'], where: created, _count: { _all: true }, _sum: { total: true }, orderBy: { status: 'asc' } }),
      this.prisma.stockBalance.findMany({
        where: { warehouse: { type: 'MAIN', isActive: true }, quantity: { lte: await setting(this.prisma, 'inventory.lowStockThreshold') }, product: { isActive: true } },
        include: { product: { select: { id: true, nameAr: true, sku: true } }, warehouse: { select: { name: true } } },
        orderBy: { quantity: 'asc' },
        take: 20,
      }),
    ]);

    // Names and money for technicians.
    const techIds = [...new Set(perTechnician.map((t) => t.technicianId!))];
    const [techs, techRevenue] = await Promise.all([
      this.prisma.technician.findMany({ where: { id: { in: techIds } }, select: { id: true, code: true, user: { select: { name: true } } } }),
      this.prisma.invoice.groupBy({ by: ['technicianId'], where: { ...issued, technicianId: { in: techIds } }, _sum: { total: true }, orderBy: { technicianId: 'asc' } }),
    ]);
    const technicians = await Promise.all(
      perTechnician.map(async (t) => {
        const info = techs.find((x) => x.id === t.technicianId);
        return {
          technicianId: t.technicianId,
          name: info?.user.name,
          code: info?.code,
          completed: (t._count as { _all: number })._all,
          revenue: num(techRevenue.find((r) => r.technicianId === t.technicianId)?._sum.total),
          avgRating: techRatings.find((r) => r.technicianId === t.technicianId)?._avg.rating ?? null,
          cashInHand: num(await cashBalance(this.prisma, t.technicianId!)),
        };
      }),
    );
    technicians.sort((a, b) => b.completed - a.completed);

    const products = await this.prisma.product.findMany({
      where: { id: { in: topItems.map((i) => i.productId!) } },
      select: { id: true, nameAr: true, sku: true },
    });
    const referrers = await this.prisma.user.findMany({
      where: { id: { in: leadsByReferrer.map((l) => l.referrerId) } },
      select: { id: true, name: true, type: true },
    });
    const leadCount = (s: string) => (leadsByStatus.find((l) => l.status === s)?._count as { _all: number } | undefined)?._all ?? 0;
    const closedLeads = leadCount('WON') + leadCount('LOST');

    return {
      range: { from, to },
      sales: {
        visits: { total: num(visitSales._sum.total), count: visitSales._count },
        orders: { total: num(orderSales._sum.total), count: orderSales._count },
        total: num(visitSales._sum.total) + num(orderSales._sum.total),
        payments: payments.map((p) => ({ method: p.method, status: p.status, amount: num(p._sum.amount) })),
      },
      services: {
        byStatus: Object.fromEntries(requestsByStatus.map((s) => [s.status, (s._count as { _all: number })._all])),
        byKind: Object.fromEntries(requestsByKind.map((s) => [s.kind, (s._count as { _all: number })._all])),
        completed,
        avgRating: rating._avg.rating,
        ratings: rating._count.rating,
      },
      technicians,
      topProducts: topItems.map((i) => ({
        ...products.find((p) => p.id === i.productId),
        quantity: i._sum.quantity ?? 0,
        revenue: num(i._sum.lineTotal),
      })),
      orders: Object.fromEntries(ordersByStatus.map((o) => [o.status, { count: (o._count as { _all: number })._all, total: num(o._sum?.total) }])),
      leads: {
        byStatus: Object.fromEntries(leadsByStatus.map((l) => [l.status, (l._count as { _all: number })._all])),
        conversionRate: closedLeads ? leadCount('WON') / closedLeads : null,
        topReferrers: leadsByReferrer.map((l) => ({
          ...referrers.find((u) => u.id === l.referrerId),
          leads: (l._count as { _all: number })._all,
        })),
      },
      lowStock: lowStock.map((b) => ({ ...b.product, warehouse: b.warehouse.name, quantity: b.quantity })),
    };
  }
}

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly svc: ReportsService) {}

  @Get('summary')
  @RequirePermissions('report.read')
  summary(@Query() q: RangeQuery) {
    return this.svc.summary(q);
  }
}

@Module({ controllers: [ReportsController], providers: [ReportsService] })
export class ReportsModule {}
