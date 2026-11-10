import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import {
  Prisma, ServiceKind, ServicePriority, ServiceStatus, Specialization,
} from '@prisma/client';
import { nextDocumentNumber } from '../common/document-number.js';
import { notify } from '../notifications/notifications.js';
import { notifyCustomer } from '../notifications/notify-customer.js';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { currentServiceFee } from '../zones/pricing.js';
import { OPEN_STATUSES } from '../technicians/technicians.service.js';
import {
  AssignDto, CreateServiceRequestDto, ScheduleDto, ServiceFeeDto, ServiceRequestQuery,
} from './service-requests.dto.js';

export const SERVICE_KIND_AR: Record<ServiceKind, string> = {
  INSTALLATION: 'تركيب فلتر جديد',
  PERIODIC_MAINTENANCE: 'صيانة دورية',
  CARTRIDGE_REPLACEMENT: 'تغيير شمعات',
  FAULT_REPORT: 'إبلاغ عن عطل',
};

/** Statuses in which the office can still (re)assign or reschedule. */
const DISPATCHABLE: ServiceStatus[] = ['PENDING', 'SCHEDULED', 'ASSIGNED'];

/** Which technician specialization fits a request. Emergency priority always goes to emergency technicians. */
export function requiredSpecialization(kind: ServiceKind, priority: ServicePriority): Specialization {
  if (priority === 'EMERGENCY') return 'EMERGENCY';
  return kind === 'INSTALLATION' ? 'INSTALLATION' : 'MAINTENANCE';
}

const listSelect = {
  id: true, number: true, kind: true, priority: true, source: true, status: true,
  preferredDate: true, preferredSlot: true, scheduledAt: true, createdAt: true,
  customer: { select: { id: true, name: true, phone: true } },
  address: { select: { governorate: true, city: true, area: true } },
  technician: { select: { id: true, code: true, user: { select: { name: true } } } },
} satisfies Prisma.ServiceRequestSelect;

@Injectable()
export class ServiceRequestsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ServiceRequestQuery) {
    const where: Prisma.ServiceRequestWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.kind && { kind: q.kind }),
      ...(q.priority && { priority: q.priority }),
      ...(q.technicianId && { technicianId: q.technicianId }),
      ...(q.unassigned && { technicianId: null, status: { notIn: ['CANCELLED', 'COMPLETED'] } }),
      ...((q.from || q.to) && {
        scheduledAt: { ...(q.from && { gte: new Date(q.from) }), ...(q.to && { lt: new Date(q.to) }) },
      }),
      ...(q.search && {
        OR: [
          { number: { contains: q.search } },
          { customer: { name: { contains: q.search } } },
          { customer: { phone: { contains: q.search } } },
        ],
      }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.serviceRequest.findMany({
        where,
        select: listSelect,
        skip: q.skip,
        take: q.pageSize,
        // Emergencies first, then oldest waiting.
        orderBy: [{ priority: 'desc' }, { scheduledAt: 'asc' }, { id: 'desc' }],
      }),
      this.prisma.serviceRequest.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async get(id: number) {
    const r = await this.prisma.serviceRequest.findUniqueOrThrow({
      where: { id },
      include: {
        customer: { select: { id: true, name: true, phone: true, altPhone: true } },
        address: true,
        device: { include: { product: { select: { id: true, nameAr: true } } } },
        technician: { select: { id: true, code: true, user: { select: { name: true, phone: true } } } },
        createdBy: { select: { id: true, name: true } },
        statusHistory: {
          orderBy: { id: 'asc' },
          include: { changedBy: { select: { id: true, name: true } } },
        },
        assignments: {
          orderBy: { id: 'asc' },
          include: {
            technician: { select: { id: true, user: { select: { name: true } } } },
            assignedBy: { select: { id: true, name: true } },
          },
        },
        invoice: { select: { id: true, number: true, total: true, status: true } },
        attachments: { select: { fileId: true, file: { select: { mimeType: true, createdAt: true } } } },
      },
    });
    return { ...r, requiredSpecialization: requiredSpecialization(r.kind, r.priority) };
  }

  /** Office booking on behalf of a customer (phone call). */
  async create(dto: CreateServiceRequestDto, actorId: number) {
    await this.prisma.address.findFirstOrThrow({
      where: { id: dto.addressId, customerId: dto.customerId, archivedAt: null },
    });
    if (dto.deviceId) {
      await this.prisma.customerDevice.findFirstOrThrow({ where: { id: dto.deviceId, customerId: dto.customerId } });
    }
    const status: ServiceStatus = dto.scheduledAt ? 'SCHEDULED' : 'PENDING';
    return this.prisma.$transaction(async (tx) => {
      const number = await nextDocumentNumber(tx, 'SR');
      return tx.serviceRequest.create({
        data: {
          number,
          serviceFee: dto.serviceFee ?? (await currentServiceFee(tx, dto.kind)),
          customerId: dto.customerId,
          addressId: dto.addressId,
          deviceId: dto.deviceId,
          kind: dto.kind,
          priority: dto.priority ?? 'NORMAL',
          source: 'OFFICE',
          status,
          preferredDate: dto.preferredDate && new Date(dto.preferredDate),
          preferredSlot: dto.preferredSlot,
          scheduledAt: dto.scheduledAt && new Date(dto.scheduledAt),
          description: dto.description,
          createdById: actorId,
          statusHistory: { create: { toStatus: status, changedById: actorId } },
        },
        select: listSelect,
      });
    });
  }

  /**
   * Technicians who fit the request, with their load on the visit day.
   * The office still picks manually; this only filters and informs.
   */
  /** Changes the visit fee before the invoice is issued (e.g. a warranty visit becomes free). */
  async setServiceFee(id: number, dto: ServiceFeeDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.serviceRequest.findUniqueOrThrow({ where: { id }, include: { invoice: { select: { id: true } } } });
      if (r.invoice) throw new ConflictException('اتعملت فاتورة للزيارة دي بالفعل؛ عدّل من الفاتورة');
      if (r.status === 'CANCELLED') throw new ConflictException('الطلب ملغي');
      await tx.serviceRequest.update({ where: { id }, data: { serviceFee: dto.serviceFee } });
      await tx.auditLog.create({
        data: { actorId, action: 'service.fee', entity: 'ServiceRequest', entityId: String(id), data: { from: r.serviceFee?.toString() ?? null, to: dto.serviceFee, reason: dto.reason } },
      });
      return { id, serviceFee: dto.serviceFee };
    });
  }

  async eligibleTechnicians(id: number) {
    const r = await this.prisma.serviceRequest.findUniqueOrThrow({ where: { id }, include: { address: { select: { governorate: true, areaId: true, area: true } } } });
    const specialization = requiredSpecialization(r.kind, r.priority);
    const day = r.scheduledAt ?? r.preferredDate ?? new Date();
    const dayStart = new Date(day);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);

    const techs = await this.prisma.technician.findMany({
      where: {
        isAvailable: true,
        user: { isActive: true },
        specializations: { some: { specialization } },
      },
      select: {
        id: true, code: true, serviceArea: true, governorates: true, areaIds: true,
        user: { select: { name: true, phone: true } },
        specializations: { select: { specialization: true } },
        requests: {
          where: { status: { in: OPEN_STATUSES } },
          select: { id: true, number: true, scheduledAt: true, kind: true },
        },
      },
    });
    return {
      specialization,
      day: dayStart,
      technicians: techs
        .map((t) => {
          const sameDay = t.requests.filter((x) => x.scheduledAt && x.scheduledAt >= dayStart && x.scheduledAt < dayEnd);
          return {
            id: t.id,
            code: t.code,
            name: t.user.name,
            phone: t.user.phone,
            serviceArea: t.serviceArea,
            governorates: Array.isArray(t.governorates) ? (t.governorates as string[]) : [],
            coversArea: Array.isArray(t.governorates) && (t.governorates as string[]).includes(r.address.governorate),
            coversExactArea: !!r.address.areaId && Array.isArray(t.areaIds) && (t.areaIds as number[]).includes(r.address.areaId),
            specializations: t.specializations.map((s) => s.specialization),
            openTasks: t.requests.length,
            tasksThatDay: sameDay.length,
            scheduleThatDay: sameDay.map((x) => ({ number: x.number, scheduledAt: x.scheduledAt, kind: x.kind })),
          };
        })
        // Technicians covering the customer's governorate first, then the least busy.
        .sort((a, b) => Number(b.coversExactArea) - Number(a.coversExactArea) || Number(b.coversArea) - Number(a.coversArea)
          || a.tasksThatDay - b.tasksThatDay || a.openTasks - b.openTasks),
      governorate: r.address.governorate,
      area: r.address.area,
    };
  }

  async assign(id: number, dto: AssignDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockForDispatch(tx, id);
      const tech = await tx.technician.findUniqueOrThrow({ where: { id: dto.technicianId }, include: { user: true } });
      if (!tech.user.isActive) throw new BadRequestException('الفني غير مفعل');
      if (r.technicianId === dto.technicianId && !dto.scheduledAt) {
        return { id, technicianId: dto.technicianId, status: r.status };
      }

      if (r.technicianId) {
        if (!dto.reason) throw new BadRequestException('يجب ذكر سبب إعادة التعيين');
        await tx.serviceAssignment.updateMany({
          where: { requestId: id, unassignedAt: null },
          data: { unassignedAt: new Date() },
        });
      }
      if (r.technicianId !== dto.technicianId) {
        await tx.serviceAssignment.create({
          data: { requestId: id, technicianId: dto.technicianId, assignedById: actorId, reason: dto.reason },
        });
      }
      await tx.serviceRequest.update({
        where: { id },
        data: {
          technicianId: dto.technicianId,
          status: 'ASSIGNED',
          ...(dto.scheduledAt && { scheduledAt: new Date(dto.scheduledAt) }),
        },
      });
      await tx.serviceStatusHistory.create({
        data: {
          requestId: id,
          fromStatus: r.status,
          toStatus: 'ASSIGNED',
          changedById: actorId,
          note: r.technicianId ? `إعادة تعيين: ${dto.reason}` : `تعيين ${tech.user.name}`,
        },
      });
      if (r.technicianId !== dto.technicianId) {
        await notifyCustomer(tx, r.customerId, 'تم تحديد فني لطلبك', `${r.number} — ${tech.user.name}`, { serviceRequestId: id });
        await notify(tx, tech.userId, 'مهمة جديدة', `${r.number} — ${SERVICE_KIND_AR[r.kind]}`, { serviceRequestId: id });
        if (r.technicianId) {
          const prev = await tx.technician.findUniqueOrThrow({ where: { id: r.technicianId } });
          await notify(tx, prev.userId, 'تم سحب مهمة', `${r.number} اتنقلت لفني آخر`, { serviceRequestId: id, type: 'withdrawn' });
        }
      }
      return { id, technicianId: dto.technicianId, status: 'ASSIGNED' as const };
    });
  }

  async schedule(id: number, dto: ScheduleDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockForDispatch(tx, id);
      const status: ServiceStatus = r.technicianId ? 'ASSIGNED' : 'SCHEDULED';
      await tx.serviceRequest.update({ where: { id }, data: { scheduledAt: new Date(dto.scheduledAt), status } });
      await tx.serviceStatusHistory.create({
        data: {
          requestId: id,
          fromStatus: r.status,
          toStatus: status,
          changedById: actorId,
          note: r.scheduledAt ? `إعادة جدولة${dto.note ? `: ${dto.note}` : ''}` : dto.note,
        },
      });
      return { id, status, scheduledAt: dto.scheduledAt };
    });
  }

  async cancel(id: number, reason: string, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      const r = await this.lockForDispatch(tx, id);
      await tx.serviceRequest.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason } });
      await tx.serviceAssignment.updateMany({ where: { requestId: id, unassignedAt: null }, data: { unassignedAt: new Date() } });
      await tx.serviceStatusHistory.create({
        data: { requestId: id, fromStatus: r.status, toStatus: 'CANCELLED', changedById: actorId, note: reason },
      });
      return { id, status: 'CANCELLED' as const };
    });
  }

  /** Row-locks the request so two dispatchers cannot assign it at the same time. */
  private async lockForDispatch(tx: Prisma.TransactionClient, id: number) {
    await tx.$queryRaw`SELECT id FROM service_requests WHERE id = ${id} FOR UPDATE`;
    const r = await tx.serviceRequest.findUniqueOrThrow({ where: { id } });
    if (!DISPATCHABLE.includes(r.status)) {
      throw new ConflictException('لا يمكن تعديل الطلب بعد بدء التنفيذ أو إغلاقه');
    }
    return r;
  }
}
