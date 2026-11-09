import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import {
  AssignDto, CancelDto, CreateServiceRequestDto, ScheduleDto, ServiceFeeDto, ServiceRequestQuery,
} from './service-requests.dto.js';
import { ServiceRequestsService } from './service-requests.service.js';

@ApiTags('service-requests')
@ApiBearerAuth()
@Controller('service-requests')
export class ServiceRequestsController {
  constructor(private readonly svc: ServiceRequestsService) {}

  @Get()
  @RequirePermissions('service.read')
  list(@Query() q: ServiceRequestQuery) {
    return this.svc.list(q);
  }

  @Get(':id')
  @RequirePermissions('service.read')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @Post()
  @RequirePermissions('service.write')
  create(@Body() dto: CreateServiceRequestDto, @CurrentUser() user: AuthUser) {
    return this.svc.create(dto, user.id);
  }

  @Get(':id/eligible-technicians')
  @RequirePermissions('service.assign')
  eligible(@Param('id', ParseIntPipe) id: number) {
    return this.svc.eligibleTechnicians(id);
  }

  @Post(':id/assign')
  @HttpCode(200)
  @RequirePermissions('service.assign')
  assign(@Param('id', ParseIntPipe) id: number, @Body() dto: AssignDto, @CurrentUser() user: AuthUser) {
    return this.svc.assign(id, dto, user.id);
  }

  @Post(':id/schedule')
  @HttpCode(200)
  @RequirePermissions('service.write')
  schedule(@Param('id', ParseIntPipe) id: number, @Body() dto: ScheduleDto, @CurrentUser() user: AuthUser) {
    return this.svc.schedule(id, dto, user.id);
  }

  /** Visit fee before invoicing (e.g. free under warranty). */
  @Put(':id/service-fee')
  @RequirePermissions('service.write')
  setServiceFee(@Param('id', ParseIntPipe) id: number, @Body() dto: ServiceFeeDto, @CurrentUser() user: AuthUser) {
    return this.svc.setServiceFee(id, dto, user.id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('service.write')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: CancelDto, @CurrentUser() user: AuthUser) {
    return this.svc.cancel(id, dto.reason, user.id);
  }
}
