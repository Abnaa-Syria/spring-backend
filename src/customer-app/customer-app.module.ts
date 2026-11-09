import {
  Body, Controller, Delete, Get, HttpCode, Module, Param, ParseIntPipe, Patch, Post, Put, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { CurrentUser, Public, UserTypes } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PageQuery } from '../common/pagination.js';
import { AddressDto } from '../customers/customers.dto.js';
import { CommerceService } from './commerce.service.js';
import { CustomerAppService } from './customer-app.service.js';
import {
  CartItemDto, CheckoutDto, CustomerServiceRequestDto, RateDto, ScopeQuery, ShopQuery, UpdateMeDto,
} from './dto.js';

class CancelDto {
  @IsOptional() @IsString()
  reason?: string;
}

/** Public store catalog — browsable before signing in. */
@ApiTags('customer-app: shop')
@Public()
@Controller('shop')
export class ShopController {
  constructor(private readonly commerce: CommerceService) {}

  @Get('categories')
  categories() {
    return this.commerce.categories();
  }

  @Get('products')
  products(@Query() q: ShopQuery) {
    return this.commerce.products(q);
  }

  @Get('products/:id')
  product(@Param('id', ParseIntPipe) id: number) {
    return this.commerce.product(id);
  }
}

/** Customer app API. Every route is scoped to the signed-in customer's own records. */
@ApiTags('customer-app')
@ApiBearerAuth()
@UserTypes('CUSTOMER')
@Controller('customer')
export class CustomerAppController {
  constructor(private readonly svc: CustomerAppService, private readonly commerce: CommerceService) {}

  @Get('me') me(@CurrentUser() u: AuthUser) { return this.svc.me(u.id); }
  @Patch('me') updateMe(@CurrentUser() u: AuthUser, @Body() dto: UpdateMeDto) { return this.svc.updateMe(u.id, dto); }

  @Get('addresses') addresses(@CurrentUser() u: AuthUser) { return this.svc.addresses(u.id); }
  @Post('addresses') addAddress(@CurrentUser() u: AuthUser, @Body() dto: AddressDto) { return this.svc.addAddress(u.id, dto); }
  @Put('addresses/:id')
  updateAddress(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AddressDto) {
    return this.svc.updateAddress(u.id, id, dto);
  }
  @Delete('addresses/:id') @HttpCode(204)
  async removeAddress(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { await this.svc.removeAddress(u.id, id); }

  @Get('devices') devices(@CurrentUser() u: AuthUser) { return this.svc.devices(u.id); }
  @Get('devices/:id') device(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.svc.device(u.id, id); }

  @Post('service-requests')
  createRequest(@CurrentUser() u: AuthUser, @Body() dto: CustomerServiceRequestDto) { return this.svc.createRequest(u.id, dto); }
  @Get('service-requests') requests(@CurrentUser() u: AuthUser, @Query() q: ScopeQuery) { return this.svc.requests(u.id, q); }
  @Get('service-requests/:id')
  request(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.svc.request(u.id, id); }
  @Post('service-requests/:id/cancel') @HttpCode(200)
  cancelRequest(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CancelDto) {
    return this.svc.cancelRequest(u.id, id, dto.reason);
  }
  @Post('service-requests/:id/rate') @HttpCode(200)
  rate(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: RateDto) { return this.svc.rate(u.id, id, dto); }

  @Get('invoices') invoices(@CurrentUser() u: AuthUser, @Query() q: PageQuery) { return this.svc.invoices(u.id, q); }
  @Get('invoices/:id') invoice(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.svc.invoice(u.id, id); }

  @Get('favorites') favorites(@CurrentUser() u: AuthUser) { return this.commerce.favorites(u.id); }
  @Put('favorites/:productId') @HttpCode(204)
  async addFavorite(@CurrentUser() u: AuthUser, @Param('productId', ParseIntPipe) id: number) { await this.commerce.setFavorite(u.id, id, true); }
  @Delete('favorites/:productId') @HttpCode(204)
  async removeFavorite(@CurrentUser() u: AuthUser, @Param('productId', ParseIntPipe) id: number) { await this.commerce.setFavorite(u.id, id, false); }

  @Get('cart') cart(@CurrentUser() u: AuthUser, @Query('addressId') addressId?: string) { return this.commerce.cart(u.id, addressId ? Number(addressId) || undefined : undefined); }
  @Put('cart/items/:productId')
  setCartItem(@CurrentUser() u: AuthUser, @Param('productId', ParseIntPipe) id: number, @Body() dto: CartItemDto) {
    return this.commerce.setCartItem(u.id, id, dto.quantity);
  }
  @Delete('cart') @HttpCode(204)
  async clearCart(@CurrentUser() u: AuthUser) { await this.commerce.clearCart(u.id); }

  @Post('orders') checkout(@CurrentUser() u: AuthUser, @Body() dto: CheckoutDto) { return this.commerce.checkout(u.id, dto); }
  @Get('orders') orders(@CurrentUser() u: AuthUser, @Query() q: PageQuery) { return this.commerce.orders(u.id, q); }
  @Get('orders/:id') order(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.commerce.order(u.id, id); }
  @Post('orders/:id/cancel') @HttpCode(200)
  cancelOrder(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.commerce.cancelOrder(u.id, id); }
}

@Module({
  controllers: [ShopController, CustomerAppController],
  providers: [CustomerAppService, CommerceService],
})
export class CustomerAppModule {}
