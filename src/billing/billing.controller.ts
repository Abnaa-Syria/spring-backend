import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { InvoiceQuery, PaymentQuery, VerifyPaymentDto, VoidInvoiceDto } from './billing.dto.js';
import { BillingService } from './billing.service.js';

@ApiTags('billing')
@ApiBearerAuth()
@Controller()
export class BillingController {
  constructor(private readonly svc: BillingService) {}

  @Get('invoices')
  @RequirePermissions('invoice.read')
  invoices(@Query() q: InvoiceQuery) {
    return this.svc.invoices(q);
  }

  @Get('invoices/:id')
  @RequirePermissions('invoice.read')
  invoice(@Param('id', ParseIntPipe) id: number) {
    return this.svc.invoice(id);
  }

  @Post('invoices/:id/void')
  @HttpCode(200)
  @RequirePermissions('invoice.void')
  voidInvoice(@Param('id', ParseIntPipe) id: number, @Body() dto: VoidInvoiceDto, @CurrentUser() user: AuthUser) {
    return this.svc.voidInvoice(id, dto.reason, user.id);
  }

  @Get('payments')
  @RequirePermissions('payment.read')
  payments(@Query() q: PaymentQuery) {
    return this.svc.payments(q);
  }

  @Post('payments/:id/verify')
  @HttpCode(200)
  @RequirePermissions('payment.verify')
  verify(@Param('id', ParseIntPipe) id: number, @Body() dto: VerifyPaymentDto, @CurrentUser() user: AuthUser) {
    return this.svc.verifyPayment(id, dto, user.id);
  }
}
