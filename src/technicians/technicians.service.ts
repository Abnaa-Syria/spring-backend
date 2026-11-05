import { Injectable } from '@nestjs/common';
import { Prisma, ServiceStatus } from '@prisma/client';
import bcrypt from 'bcrypt';
import { toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateTechnicianDto, TechnicianQuery, UpdateTechnicianDto } from './technicians.dto.js';

/** Statuses that count as work currently on a technician's plate. */
export const OPEN_STATUSES: ServiceStatus[] = ['ASSIGNED', 'ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'];

const select = {
  id: true, code: true, serviceArea: true, isAvailable: true, createdAt: true,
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

  /** Creates the login user, the technician profile and the technician's custody warehouse together. */
  async create(dto: CreateTechnicianDto) {
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const t = await this.prisma.technician.create({
      data: {
        code: dto.code,
        serviceArea: dto.serviceArea,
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
