import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import {
  AdjustmentDto, BalanceQuery, CreateWarehouseDto, MovementQuery, ReceiptDto, StockCountDto, TransferDto,
} from './inventory.dto.js';
import { InventoryService } from './inventory.service.js';

@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inventory')
export class InventoryController {
  constructor(private readonly svc: InventoryService) {}

  @Get('warehouses')
  @RequirePermissions('inventory.read')
  warehouses() {
    return this.svc.warehouses();
  }

  @Post('warehouses')
  @RequirePermissions('inventory.write')
  createWarehouse(@Body() dto: CreateWarehouseDto) {
    return this.svc.createWarehouse(dto.name);
  }

  @Get('balances')
  @RequirePermissions('inventory.read')
  balances(@Query() q: BalanceQuery) {
    return this.svc.balances(q);
  }

  @Get('movements')
  @RequirePermissions('inventory.read')
  movements(@Query() q: MovementQuery) {
    return this.svc.movements(q);
  }

  @Post('receipts')
  @RequirePermissions('inventory.write')
  receive(@Body() dto: ReceiptDto, @CurrentUser() user: AuthUser) {
    return this.svc.receive(dto, user.id);
  }

  @Post('transfers')
  @RequirePermissions('inventory.write')
  transfer(@Body() dto: TransferDto, @CurrentUser() user: AuthUser) {
    return this.svc.transfer(dto, user.id);
  }

  @Post('adjustments')
  @RequirePermissions('inventory.approve')
  adjust(@Body() dto: AdjustmentDto, @CurrentUser() user: AuthUser) {
    return this.svc.adjust(dto, user.id);
  }

  @Post('counts')
  @RequirePermissions('inventory.approve')
  count(@Body() dto: StockCountDto, @CurrentUser() user: AuthUser) {
    return this.svc.count(dto, user.id);
  }
}
