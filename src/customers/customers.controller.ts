import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Put, Query, HttpCode } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import {
  ActivityQuery, AddressDto, AppAccessDto, CreateActivityDto, CreateCustomerDto, CreateDeviceDto, CustomerQuery,
  UpdateCustomerDto,
} from './customers.dto.js';
import { CustomersService } from './customers.service.js';

@ApiTags('customers')
@ApiBearerAuth()
@Controller('customers')
export class CustomersController {
  constructor(private readonly svc: CustomersService) {}

  @Get()
  @RequirePermissions('customer.read')
  list(@Query() q: CustomerQuery) {
    return this.svc.list(q);
  }

  /** Route lines that devices belong to (filter options). */
  @Get('lines')
  @RequirePermissions('customer.read')
  lines() {
    return this.svc.lines();
  }

  @Get(':id')
  @RequirePermissions('customer.read')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @Get(':id/activities')
  @RequirePermissions('customer.read')
  activities(@Param('id', ParseIntPipe) id: number, @Query() q: ActivityQuery) {
    return this.svc.activities(id, q);
  }

  /** Logs a call / note on the customer. Call-center staff can do this with read access. */
  @Post(':id/activities')
  @RequirePermissions('customer.read')
  addActivity(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateActivityDto, @CurrentUser() user: AuthUser) {
    return this.svc.addActivity(id, dto, user.id);
  }

  @Post()
  @RequirePermissions('customer.write')
  create(@Body() dto: CreateCustomerDto) {
    return this.svc.create(dto);
  }

  @Patch(':id')
  @RequirePermissions('customer.write')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateCustomerDto) {
    return this.svc.update(id, dto);
  }

  @Post(':id/app-account/status')
  @HttpCode(200)
  @RequirePermissions('customer.write')
  setAppAccess(@Param('id', ParseIntPipe) id: number, @Body() dto: AppAccessDto, @CurrentUser() user: AuthUser) {
    return this.svc.setAppAccess(id, dto.active, user.id);
  }

  @Post(':id/app-account/sign-out')
  @HttpCode(200)
  @RequirePermissions('customer.write')
  signOutEverywhere(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.svc.signOutEverywhere(id, user.id);
  }

  @Post(':id/addresses')
  @RequirePermissions('customer.write')
  addAddress(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AddressDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.svc.addAddress(id, dto, user.id);
  }

  @Put(':id/addresses/:addressId')
  @RequirePermissions('customer.write')
  replaceAddress(
    @Param('id', ParseIntPipe) id: number,
    @Param('addressId', ParseIntPipe) addressId: number,
    @Body() dto: AddressDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.svc.replaceAddress(id, addressId, dto, user.id);
  }

  @Post(':id/devices')
  @RequirePermissions('customer.write')
  addDevice(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateDeviceDto) {
    return this.svc.addDevice(id, dto);
  }
}
