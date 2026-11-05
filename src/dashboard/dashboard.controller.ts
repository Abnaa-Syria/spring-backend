import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  /** Headline numbers for the admin home page. */
  @Get('summary')
  @RequirePermissions('service.read')
  async summary() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    const in7Days = new Date(today.getTime() + 7 * 86_400_000);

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
}
