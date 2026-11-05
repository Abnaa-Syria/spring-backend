import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, Min, MinLength,
  ValidateNested,
} from 'class-validator';
import { StockMovementType } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';

export class LineDto {
  @ApiProperty() @IsInt()
  productId: number;

  @ApiProperty() @IsInt() @Min(1)
  quantity: number;
}

export class CountLineDto {
  @ApiProperty() @IsInt()
  productId: number;

  @ApiProperty({ description: 'Physically counted quantity' }) @IsInt() @Min(0)
  countedQuantity: number;
}

export class CreateWarehouseDto {
  @ApiProperty() @IsString() @MinLength(2)
  name: string;
}

export class ReceiptDto {
  @ApiProperty() @IsInt()
  warehouseId: number;

  @ApiProperty({ type: [LineDto] })
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => LineDto)
  items: LineDto[];

  @ApiPropertyOptional({ description: 'Supplier / delivery note reference' }) @IsOptional() @IsString()
  note?: string;
}

export class TransferDto {
  @ApiProperty() @IsInt()
  fromWarehouseId: number;

  @ApiProperty() @IsInt()
  toWarehouseId: number;

  @ApiProperty({ type: [LineDto] })
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => LineDto)
  items: LineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

export class AdjustmentDto {
  @ApiProperty() @IsInt()
  warehouseId: number;

  @ApiProperty() @IsInt()
  productId: number;

  @ApiProperty({ enum: ['IN', 'OUT'] }) @IsIn(['IN', 'OUT'])
  direction: 'IN' | 'OUT';

  @ApiProperty() @IsInt() @Min(1)
  quantity: number;

  @ApiProperty({ description: 'Damage, loss, found stock…' }) @IsString() @MinLength(3)
  reason: string;
}

export class StockCountDto {
  @ApiProperty() @IsInt()
  warehouseId: number;

  @ApiProperty({ type: [CountLineDto] })
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => CountLineDto)
  lines: CountLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

export class BalanceQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  warehouseId?: number;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  productId?: number;

  @ApiPropertyOptional({ description: 'Product name or SKU' }) @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional({ default: false, description: 'Include zero balances' })
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean()
  includeZero?: boolean;
}

export class MovementQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  warehouseId?: number;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  productId?: number;

  @ApiPropertyOptional({ enum: StockMovementType }) @IsOptional() @IsEnum(StockMovementType)
  type?: StockMovementType;
}
