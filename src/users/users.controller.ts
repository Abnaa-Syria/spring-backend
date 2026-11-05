import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { CreateStaffDto, UpdateStaffDto } from './users.dto.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(private readonly svc: UsersService) {}

  @Get('roles')
  @RequirePermissions('user.manage')
  roles() {
    return this.svc.roles();
  }

  @Get('users')
  @RequirePermissions('user.manage')
  list() {
    return this.svc.list();
  }

  @Post('users')
  @RequirePermissions('user.manage')
  create(@Body() dto: CreateStaffDto) {
    return this.svc.create(dto);
  }

  @Patch('users/:id')
  @RequirePermissions('user.manage')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateStaffDto, @CurrentUser() user: AuthUser) {
    return this.svc.update(id, dto, user.id);
  }
}
