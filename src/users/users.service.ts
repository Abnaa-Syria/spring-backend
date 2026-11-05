import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateStaffDto, UpdateStaffDto } from './users.dto.js';

const select = {
  id: true, name: true, username: true, phone: true, isActive: true, lastLoginAt: true, createdAt: true,
  roles: { select: { role: { select: { id: true, code: true, nameAr: true } } } },
} satisfies Prisma.UserSelect;

const shape = ({ roles, ...u }: Prisma.UserGetPayload<{ select: typeof select }>) => ({
  ...u,
  roles: roles.map((r) => r.role),
});

/** Office / admin accounts (UserType STAFF). Technicians are managed in TechniciansModule. */
@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  roles() {
    return this.prisma.role.findMany({
      orderBy: { id: 'asc' },
      include: { permissions: { select: { permission: { select: { code: true } } } } },
    }).then((roles) => roles.map(({ permissions, ...r }) => ({ ...r, permissions: permissions.map((p) => p.permission.code) })));
  }

  async list() {
    const users = await this.prisma.user.findMany({ where: { type: 'STAFF' }, select, orderBy: { id: 'asc' } });
    return users.map(shape);
  }

  async create(dto: CreateStaffDto) {
    const u = await this.prisma.user.create({
      data: {
        type: 'STAFF',
        name: dto.name,
        username: dto.username,
        phone: dto.phone,
        passwordHash: await bcrypt.hash(dto.password, 12),
        roles: { create: dto.roleIds.map((roleId) => ({ roleId })) },
      },
      select,
    });
    return shape(u);
  }

  async update(id: number, dto: UpdateStaffDto, actorId: number) {
    if (id === actorId && (dto.isActive === false || dto.roleIds)) {
      throw new BadRequestException('لا يمكنك تعطيل حسابك أو تغيير صلاحياتك بنفسك');
    }
    const u = await this.prisma.user.update({
      where: { id, type: 'STAFF' },
      data: {
        name: dto.name,
        phone: dto.phone,
        isActive: dto.isActive,
        ...(dto.password && { passwordHash: await bcrypt.hash(dto.password, 12) }),
        ...(dto.roleIds && { roles: { deleteMany: {}, create: dto.roleIds.map((roleId) => ({ roleId })) } }),
      },
      select,
    });
    // Permissions live in the access token; force re-login when they or the password change.
    if (dto.isActive === false || dto.roleIds || dto.password) {
      await this.prisma.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    return shape(u);
  }
}
