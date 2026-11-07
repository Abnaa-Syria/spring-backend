import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { LeadStatus, Prisma } from '@prisma/client';
import { PageQuery, toPage } from '../common/pagination.js';
import { notify } from '../notifications/notifications.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateLeadDto, LeadQuery, UpdateLeadDto } from './leads.dto.js';

const OPEN: LeadStatus[] = ['NEW', 'CONTACTED'];

const include = {
  referrer: { select: { id: true, name: true, type: true } },
  assignee: { select: { id: true, name: true } },
  product: { select: { id: true, nameAr: true, sku: true } },
} satisfies Prisma.LeadInclude;

@Injectable()
export class LeadsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Any field user (technician now, sales reps later) records a potential customer.
   * Attribution rule: while a lead for the same phone is still open, a second referral is refused,
   * so the first referrer keeps the credit (and later the commission).
   */
  async create(dto: CreateLeadDto, referrerId: number) {
    return this.prisma.$transaction(async (tx) => {
      const open = await tx.lead.findFirst({ where: { phone: dto.phone, status: { in: OPEN } } });
      if (open) throw new ConflictException('هذا العميل مسجل كترشيح مفتوح بالفعل');
      return tx.lead.create({ data: { ...dto, referrerId }, include });
    });
  }

  async mine(referrerId: number, q: PageQuery) {
    const where = { referrerId };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.lead.findMany({ where, include: { product: include.product }, orderBy: { id: 'desc' }, skip: q.skip, take: q.pageSize }),
      this.prisma.lead.count({ where }),
    ]);
    return toPage(items, total, q);
  }

  async list(q: LeadQuery) {
    const where: Prisma.LeadWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.referrerId && { referrerId: q.referrerId }),
      ...(q.assigneeId && { assigneeId: q.assigneeId }),
      ...(q.search && { OR: [{ customerName: { contains: q.search } }, { phone: { contains: q.search } }] }),
    };
    const [items, total, byStatus] = await this.prisma.$transaction([
      this.prisma.lead.findMany({ where, include, orderBy: { id: 'desc' }, skip: q.skip, take: q.pageSize }),
      this.prisma.lead.count({ where }),
      this.prisma.lead.groupBy({ by: ['status'], _count: { _all: true }, orderBy: { status: 'asc' } }),
    ]);
    return {
      ...toPage(items, total, q),
      byStatus: Object.fromEntries(byStatus.map((s) => [s.status, (s._count as { _all: number })._all])),
    };
  }

  get(id: number) {
    return this.prisma.lead.findUniqueOrThrow({ where: { id }, include });
  }

  /** Staff who can follow up leads (hold lead.write). */
  assignees() {
    return this.prisma.user.findMany({
      where: {
        isActive: true,
        roles: { some: { role: { permissions: { some: { permission: { code: 'lead.write' } } } } } },
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  async update(id: number, dto: UpdateLeadDto, actorId: number) {
    return this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findUniqueOrThrow({ where: { id } });
      if (lead.closedAt && dto.status && OPEN.includes(dto.status)) {
        throw new BadRequestException('الترشيح مغلق بالفعل');
      }
      if (dto.assigneeId) {
        const ok = await tx.user.count({
          where: { id: dto.assigneeId, isActive: true, roles: { some: { role: { permissions: { some: { permission: { code: 'lead.write' } } } } } } },
        });
        if (!ok) throw new BadRequestException('الموظف المختار لا يملك صلاحية متابعة الترشيحات');
      }
      const closing = dto.status === 'WON' || dto.status === 'LOST';
      if (dto.status === 'LOST' && !dto.outcomeNote?.trim()) throw new BadRequestException('اذكر سبب عدم إتمام البيع');
      const updated = await tx.lead.update({
        where: { id },
        data: {
          status: dto.status,
          assigneeId: dto.assigneeId,
          outcomeNote: dto.outcomeNote,
          ...(closing && !lead.closedAt && { closedAt: new Date() }),
        },
        include,
      });
      if (dto.assigneeId && dto.assigneeId !== lead.assigneeId && dto.assigneeId !== actorId) {
        await notify(tx, dto.assigneeId, 'ترشيح جديد للمتابعة', `${lead.customerName} — ${lead.phone}`, { leadId: id });
      }
      if (closing && dto.status !== lead.status) {
        await notify(
          tx, lead.referrerId,
          dto.status === 'WON' ? 'تم البيع لعميل رشحته' : 'تم إغلاق ترشيح',
          `${lead.customerName}${dto.status === 'WON' ? ' — شكراً لك!' : ''}`,
          { leadId: id },
        );
      }
      return updated;
    });
  }
}
