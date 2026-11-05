import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min,
  MinLength,
} from 'class-validator';
import { PaymentMethod, ProductType, ServiceKind } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';

export class UpdateMeDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2)
  name?: string;
}

export class CustomerServiceRequestDto {
  @ApiProperty({ enum: ServiceKind }) @IsEnum(ServiceKind)
  kind: ServiceKind;

  @ApiProperty() @IsInt()
  addressId: number;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  deviceId?: number;

  @ApiProperty({ example: '2026-11-10' }) @IsDateString()
  preferredDate: string;

  @ApiProperty({ example: '09:00-12:00' }) @Matches(/^\d{2}:\d{2}-\d{2}:\d{2}$/)
  preferredSlot: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  description?: string;

  @ApiPropertyOptional({ type: [Number], description: 'Photos uploaded via POST /files (purpose=attachment)' })
  @IsOptional() @IsArray() @ArrayMaxSize(6) @IsInt({ each: true })
  attachmentIds?: number[];
}

export class ScopeQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['current', 'past'] }) @IsOptional() @IsIn(['current', 'past'])
  scope?: 'current' | 'past';
}

export class RateDto {
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5)
  rating: number;

  @ApiPropertyOptional() @IsOptional() @IsString()
  comment?: string;
}

export class ShopQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  categoryId?: number;

  @ApiPropertyOptional({ enum: ProductType }) @IsOptional() @IsEnum(ProductType)
  type?: ProductType;

  @ApiPropertyOptional({ enum: ['newest', 'price_asc', 'price_desc'] })
  @IsOptional() @IsIn(['newest', 'price_asc', 'price_desc'])
  sort?: 'newest' | 'price_asc' | 'price_desc';

  @ApiPropertyOptional({ description: 'Comma separated ids (for favorites / compare)' })
  @IsOptional() @Transform(({ value }) => String(value).split(',').map(Number).filter(Boolean))
  ids?: number[];
}

export class CartItemDto {
  @ApiProperty({ description: '0 removes the item' }) @IsInt() @Min(0) @Max(99)
  quantity: number;
}

export class CheckoutDto {
  @ApiProperty() @IsInt()
  addressId: number;

  @ApiProperty({ enum: PaymentMethod }) @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  @ApiPropertyOptional() @IsOptional() @IsString()
  notes?: string;

  @ApiProperty() @IsUUID()
  idempotencyKey: string;
}
