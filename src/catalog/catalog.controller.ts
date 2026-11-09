import { Body, Controller, ForbiddenException, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import {
  CategoryDto, CreateProductDto, ProductQuery, UpdateCategoryDto, UpdateProductDto,
} from './catalog.dto.js';
import { CatalogService } from './catalog.service.js';

@ApiTags('catalog')
@ApiBearerAuth()
@Controller()
export class CatalogController {
  constructor(private readonly svc: CatalogService) {}

  @Get('business-lines')
  @RequirePermissions('product.read')
  businessLines() {
    return this.svc.businessLines();
  }

  @Get('categories')
  @RequirePermissions('product.read')
  categories() {
    return this.svc.categories();
  }

  @Post('categories')
  @RequirePermissions('product.write')
  createCategory(@Body() dto: CategoryDto) {
    return this.svc.createCategory(dto);
  }

  @Patch('categories/:id')
  @RequirePermissions('product.write')
  updateCategory(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateCategoryDto) {
    return this.svc.updateCategory(id, dto);
  }

  @Get('products')
  @RequirePermissions('product.read')
  products(@Query() q: ProductQuery) {
    return this.svc.products(q);
  }

  @Get('products/:id')
  @RequirePermissions('product.read')
  product(@Param('id', ParseIntPipe) id: number) {
    return this.svc.product(id);
  }

  /** Per-warehouse quantities of one product (main warehouse + technicians' custody). */
  @Get('products/:id/stock')
  @RequirePermissions('inventory.read')
  productStock(@Param('id', ParseIntPipe) id: number) {
    return this.svc.productStock(id);
  }

  @Post('products')
  @RequirePermissions('product.write')
  createProduct(@Body() dto: CreateProductDto, @CurrentUser() user: AuthUser) {
    // Opening stock is a stock receipt, so it needs the inventory permission too.
    if (dto.openingStock && !user.permissions.includes('inventory.write')) {
      throw new ForbiddenException('إضافة رصيد افتتاحي تحتاج صلاحية حركات المخزون');
    }
    return this.svc.createProduct(dto, user.id);
  }

  @Patch('products/:id')
  @RequirePermissions('product.write')
  updateProduct(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateProductDto) {
    return this.svc.updateProduct(id, dto);
  }
}
