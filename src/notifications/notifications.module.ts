import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentUser } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PageQuery, toPage } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PushService } from './push.service.js';

class PushTokenDto {
  @ApiProperty() @IsString() @MinLength(20) @MaxLength(512)
  token: string;

  @ApiProperty({ enum: ['android', 'ios'] }) @IsIn(['android', 'ios'])
  platform: string;

  @ApiProperty({ enum: ['customer', 'technician'] }) @IsIn(['customer', 'technician'])
  app: string;
}

class RemovePushTokenDto {
  @ApiProperty() @IsString() @MaxLength(512)
  token: string;
}

/** The signed-in user's own notifications (any account type). */
@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: PageQuery) {
    const where = { userId: user.id };
    const [items, total, unread] = await this.prisma.$transaction([
      this.prisma.notification.findMany({ where, orderBy: { id: 'desc' }, skip: q.skip, take: q.pageSize }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { ...where, readAt: null } }),
    ]);
    return { ...toPage(items, total, q), unread };
  }

  @Post(':id/read')
  @HttpCode(204)
  async read(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    await this.prisma.notification.updateMany({ where: { id, userId: user.id, readAt: null }, data: { readAt: new Date() } });
  }

  @Post('read-all')
  @HttpCode(204)
  async readAll(@CurrentUser() user: AuthUser) {
    await this.prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
  }

  /**
   * Registers this device for push. A token belongs to one device, so if another account signed in
   * on the same phone before, the token moves to the current user.
   */
  @Post('push-token')
  @HttpCode(204)
  async registerPushToken(@CurrentUser() user: AuthUser, @Body() dto: PushTokenDto) {
    await this.prisma.pushToken.upsert({
      where: { token: dto.token },
      create: { userId: user.id, token: dto.token, platform: dto.platform, app: dto.app },
      update: { userId: user.id, platform: dto.platform, app: dto.app, lastSeenAt: new Date() },
    });
  }

  /** Called on sign-out so the device stops receiving this user's notifications. */
  @Delete('push-token')
  @HttpCode(204)
  async removePushToken(@CurrentUser() user: AuthUser, @Body() dto: RemovePushTokenDto) {
    await this.prisma.pushToken.deleteMany({ where: { token: dto.token, userId: user.id } });
  }
}

@Module({ controllers: [NotificationsController], providers: [PushService] })
export class NotificationsModule {}
