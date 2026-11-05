import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { User } from '@prisma/client';
import bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';

const REFRESH_TTL_DAYS = 30;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService) {}

  /** Password login for staff and technicians. `identifier` is the username or the mobile number. */
  async login(identifier: string, password: string, userAgent?: string) {
    const user = await this.prisma.user.findFirst({
      where: { OR: [{ username: identifier }, { phone: identifier }], type: { not: 'CUSTOMER' } },
    });
    // Compare even when the user is missing so response time doesn't reveal valid usernames.
    const ok = await bcrypt.compare(password, user?.passwordHash ?? '$2b$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
    if (!user || !ok || !user.isActive || user.type === 'CUSTOMER') {
      throw new UnauthorizedException('اسم المستخدم أو كلمة المرور غير صحيحة');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return this.issueTokens(user, userAgent);
  }

  /** Rotates the refresh token: the old session is revoked and a new one issued. */
  async refresh(refreshToken: string, userAgent?: string) {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: sha256(refreshToken) },
      include: { user: true },
    });
    if (!session || session.revokedAt || session.expiresAt < new Date() || !session.user.isActive) {
      throw new UnauthorizedException();
    }
    await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    return this.issueTokens(session.user, userAgent);
  }

  async logout(refreshToken: string) {
    await this.prisma.session.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Changes the caller's own password and signs out every other session. */
  async changePassword(userId: number, current: string, next: string, keepRefreshToken?: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.passwordHash || !(await bcrypt.compare(current, user.passwordHash))) {
      throw new UnauthorizedException('كلمة المرور الحالية غير صحيحة');
    }
    await this.prisma.user.update({ where: { id: userId }, data: { passwordHash: await bcrypt.hash(next, 12) } });
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null, ...(keepRefreshToken && { tokenHash: { not: sha256(keepRefreshToken) } }) },
      data: { revokedAt: new Date() },
    });
  }

  async me(userId: number) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true, name: true, username: true, phone: true, type: true,
        roles: { select: { role: { select: { code: true, nameAr: true } } } },
      },
    });
    return {
      ...user,
      roles: user.roles.map((r) => r.role),
      permissions: await this.permissionsOf(userId),
    };
  }

  private async permissionsOf(userId: number) {
    const rows = await this.prisma.permission.findMany({
      where: { roles: { some: { role: { users: { some: { userId } } } } } },
      select: { code: true },
    });
    return rows.map((r) => r.code);
  }

  /** Issues an access token and a fresh refresh-token session. Used by every login flow. */
  async issueTokens(user: User, userAgent?: string) {
    const permissions = await this.permissionsOf(user.id);
    const accessToken = await this.jwt.signAsync({ sub: user.id, type: user.type, perms: permissions });
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.session.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        userAgent: userAgent?.slice(0, 190),
        expiresAt: new Date(Date.now() + REFRESH_TTL_DAYS * 86_400_000),
      },
    });
    return {
      accessToken,
      refreshToken,
      user: { id: user.id, name: user.name, type: user.type, permissions },
    };
  }
}
