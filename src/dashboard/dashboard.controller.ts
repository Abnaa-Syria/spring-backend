import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { setting } from '../maintenance/schedule.js';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const dayKey = (d: Date) => {
  const x = startOfDay(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller()
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  /** Headline numbers for the admin home page. */
  @Get('dashboard/summary')
  @RequirePermissions('service.read')
  async summary() {
    const today = startOfDay(new Date());
    const tomorrow = new Date(today.getTime() + DAY);
    const in7Days = new Date(today.getTime() + 7 * DAY);

    const [byStatus, unassigned, emergencies, todayVisits, customers, technicians, dueMaintenance] =
      await this.prisma.$transaction([
        this.prisma.serviceRequest.groupBy({ by: ['status'], _count: { _all: true }, orderBy: { status: 'asc' } }),
        this.prisma.serviceRequest.count({ where: { technicianId: null, status: { in: ['PENDING', 'SCHEDULED'] } } }),
        this.prisma.serviceRequest.count({
          where: { priority: 'EMERGENCY', status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        }),
        this.prisma.serviceRequest.count({ where: { scheduledAt: { gte: today, lt: tomorrow }, status: { not: 'CANCELLED' } } }),
        this.prisma.customer.count(),
        this.prisma.technician.count({ where: { user: { isActive: true } } }),
        this.prisma.customerDevice.count({ where: { status: 'ACTIVE', nextMaintenanceAt: { lt: in7Days } } }),
      ]);

    return {
      requestsByStatus: Object.fromEntries(byStatus.map((s) => [s.status, (s._count as { _all: number })._all])),
      unassigned,
      emergencies,
      todayVisits,
      customers,
      technicians,
      dueMaintenanceNext7Days: dueMaintenance,
    };
  }

  /**
   * Everything the home page needs in one call: 14-day trends, the "needs action" queue
   * (only items the caller is allowed to act on), today's schedule and technician availability.
   */
  @Get('dashboard/overview')
  @RequirePermissions('service.read')
  async overview(@CurrentUser() user: AuthUser) {
    const can = (p: string) => user.permissions.includes(p);
    const today = startOfDay(new Date());
    const tomorrow = new Date(today.getTime() + DAY);
    const from = new Date(today.getTime() - 13 * DAY);
    const yesterday = new Date(today.getTime() - DAY);
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const lastMonthSameDay = new Date(lastMonthStart.getTime() + (today.getTime() - monthStart.getTime()) + DAY);

    const [created, completed, invoices, monthRevenue, lastMonthRevenue, todayList, techs, newCustomersMonth, ratings] = await Promise.all([
      this.prisma.serviceRequest.findMany({ where: { createdAt: { gte: from } }, select: { createdAt: true } }),
      this.prisma.serviceRequest.findMany({ where: { completedAt: { gte: from } }, select: { completedAt: true } }),
      can('invoice.read')
        ? this.prisma.invoice.findMany({ where: { status: 'ISSUED', issuedAt: { gte: from } }, select: { issuedAt: true, total: true, orderId: true } })
        : Promise.resolve([]),
      can('invoice.read') ? this.prisma.invoice.aggregate({ where: { status: 'ISSUED', issuedAt: { gte: monthStart } }, _sum: { total: true } }) : null,
      can('invoice.read')
        ? this.prisma.invoice.aggregate({ where: { status: 'ISSUED', issuedAt: { gte: lastMonthStart, lt: lastMonthSameDay } }, _sum: { total: true } })
        : null,
      this.prisma.serviceRequest.findMany({
        where: { scheduledAt: { gte: today, lt: tomorrow }, status: { not: 'CANCELLED' } },
        orderBy: { scheduledAt: 'asc' },
        take: 12,
        select: {
          id: true, number: true, kind: true, status: true, priority: true, scheduledAt: true,
          customer: { select: { name: true } },
          address: { select: { city: true, area: true } },
          technician: { select: { user: { select: { name: true } } } },
        },
      }),
      this.prisma.technician.findMany({
        where: { user: { isActive: true } },
        select: {
          id: true, isAvailable: true,
          user: { select: { name: true } },
          requests: { where: { status: { in: ['ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'] } }, select: { id: true }, take: 1 },
          _count: { select: { requests: { where: { scheduledAt: { gte: today, lt: tomorrow }, status: { not: 'CANCELLED' } } } } },
        },
      }),
      this.prisma.customer.count({ where: { createdAt: { gte: monthStart } } }),
      this.prisma.serviceRequest.aggregate({ where: { ratedAt: { gte: new Date(today.getTime() - 30 * DAY) } }, _avg: { rating: true }, _count: { rating: true } }),
    ]);

    const days = Array.from({ length: 14 }, (_, i) => dayKey(new Date(from.getTime() + i * DAY)));
    const series = days.map((d) => ({ date: d, created: 0, completed: 0, visits: 0, orders: 0 }));
    const at = (d: Date) => series[days.indexOf(dayKey(d))];
    for (const r of created) at(r.createdAt).created++;
    for (const r of completed) at(r.completedAt!).completed++;
    for (const i of invoices) at(i.issuedAt)[i.orderId ? 'orders' : 'visits'] += Number(i.total);

    // Action queue, counted only where the caller has the permission to act.
    const lowStockAt = await setting(this.prisma, 'inventory.lowStockThreshold');
    const [pendingTransfers, submittedHandovers, newOrders, newLeads, lowStock] = await Promise.all([
      can('payment.verify') ? this.prisma.payment.aggregate({ where: { status: 'PENDING_VERIFICATION' }, _count: true, _sum: { amount: true } }) : null,
      can('custody.approve') ? this.prisma.cashHandover.aggregate({ where: { status: 'SUBMITTED' }, _count: true, _sum: { amount: true } }) : null,
      can('order.write') ? this.prisma.order.count({ where: { status: 'NEW' } }) : null,
      can('lead.write') ? this.prisma.lead.count({ where: { status: 'NEW' } }) : null,
      can('inventory.read')
        ? this.prisma.stockBalance.count({ where: { quantity: { lte: lowStockAt }, warehouse: { type: 'MAIN', isActive: true }, product: { isActive: true } } })
        : null,
    ]);
    const [unassigned, emergencies, dueSoon, yesterdayCreated] = await Promise.all([
      this.prisma.serviceRequest.count({ where: { technicianId: null, status: { in: ['PENDING', 'SCHEDULED'] } } }),
      this.prisma.serviceRequest.count({ where: { priority: 'EMERGENCY', status: { notIn: ['COMPLETED', 'CANCELLED'] } } }),
      this.prisma.customerDevice.count({ where: { status: 'ACTIVE', nextMaintenanceAt: { lt: new Date(today.getTime() + 7 * DAY) } } }),
      this.prisma.serviceRequest.count({ where: { createdAt: { gte: yesterday, lt: today } } }),
    ]);

    return {
      kpis: {
        revenueMonth: monthRevenue ? Number(monthRevenue._sum.total ?? 0) : null,
        revenueLastMonthToDate: lastMonthRevenue ? Number(lastMonthRevenue._sum.total ?? 0) : null,
        requestsToday: series[13].created,
        requestsYesterday: yesterdayCreated,
        visitsToday: todayList.length,
        completedToday: series[13].completed,
        newCustomersMonth,
        avgRating30d: ratings._avg.rating,
        ratings30d: ratings._count.rating,
      },
      series,
      actions: {
        unassigned,
        emergencies,
        dueMaintenance7d: dueSoon,
        pendingTransfers: pendingTransfers && { count: pendingTransfers._count, amount: Number(pendingTransfers._sum.amount ?? 0) },
        submittedHandovers: submittedHandovers && { count: submittedHandovers._count, amount: Number(submittedHandovers._sum.amount ?? 0) },
        newOrders,
        newLeads,
        lowStock,
      },
      today: todayList,
      technicians: techs.map((t) => ({
        id: t.id,
        name: t.user.name,
        state: !t.isAvailable ? 'OFF' : t.requests.length ? 'BUSY' : 'FREE',
        visitsToday: t._count.requests,
      })),
    };
  }

  /** Global search box: customers, visits, orders and invoices the caller may see. */
  @Get('search')
  async search(@CurrentUser() user: AuthUser, @Query('q') raw = '') {
    const q = raw.trim();
    if (q.length < 2) return { customers: [], requests: [], orders: [], invoices: [] };
    const can = (p: string) => user.permissions.includes(p);
    const take = 5;
    const [customers, requests, orders, invoices] = await Promise.all([
      can('customer.read')
        ? this.prisma.customer.findMany({
            where: { OR: [{ name: { contains: q } }, { phone: { contains: q } }, { altPhone: { contains: q } }, { legacyCustomerId: q }] },
            select: { id: true, name: true, phone: true },
            take,
          })
        : [],
      can('service.read')
        ? this.prisma.serviceRequest.findMany({
            where: { OR: [{ number: { contains: q } }, { customer: { phone: { contains: q } } }] },
            select: { id: true, number: true, kind: true, status: true, customer: { select: { name: true } } },
            orderBy: { id: 'desc' },
            take,
          })
        : [],
      can('order.read')
        ? this.prisma.order.findMany({
            where: { OR: [{ number: { contains: q } }, { customer: { phone: { contains: q } } }] },
            select: { id: true, number: true, status: true, customer: { select: { name: true } } },
            orderBy: { id: 'desc' },
            take,
          })
        : [],
      can('invoice.read')
        ? this.prisma.invoice.findMany({
            where: { OR: [{ number: { contains: q } }, { customer: { phone: { contains: q } } }] },
            select: { id: true, number: true, total: true, customer: { select: { name: true } } },
            orderBy: { id: 'desc' },
            take,
          })
        : [],
    ]);
    return { customers, requests, orders, invoices };
  }
}
