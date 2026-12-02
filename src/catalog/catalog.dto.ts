import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUrl, Max, MaxLength, Min,
  MinLength, ValidateNested,
} from 'class-validator';
import { ProductType } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';

const toBool = ({ value }: { value: unknown }) => value === 'true' || value === true;

export class CategoryDto {
  @ApiProperty() @IsString() @MinLength(2)
  nameAr: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  nameEn?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  parentId?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  sortOrder?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isActive?: boolean;
}

export class UpdateCategoryDto extends PartialType(CategoryDto) {}

/** Badges shown under the description in the store (icon + label chosen by the app). */
export const PRODUCT_FEATURES = ['WARRANTY', 'INSTALLATION', 'DELIVERY', 'AFTER_SALES'] as const;

/** One row of the store's "تفاصيل المنتج" table. */
export class ProductSpecDto {
  @ApiProperty({ example: 'عدد مراحل التنقية' }) @IsString() @MinLength(1) @MaxLength(60)
  label: string;

  @ApiProperty({ example: '5 مراحل' }) @IsString() @MinLength(1) @MaxLength(160)
  value: string;
}

export class CreateProductDto {
  @ApiPropertyOptional({ description: 'Defaults to the first business line' })
  @IsOptional() @IsInt()
  businessLineId?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  categoryId?: number;

  @ApiProperty() @IsString() @MinLength(2)
  sku: string;

  @ApiProperty({ enum: ProductType }) @IsEnum(ProductType)
  type: ProductType;

  @ApiProperty() @IsString() @MinLength(2)
  nameAr: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  nameEn?: string;

  @ApiPropertyOptional({ description: 'Short line under the name in the store' })
  @IsOptional() @IsString() @MaxLength(160)
  subtitleAr?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  descriptionAr?: string;

  @ApiPropertyOptional({ enum: PRODUCT_FEATURES, isArray: true })
  @IsOptional() @IsArray() @IsIn(PRODUCT_FEATURES, { each: true })
  features?: (typeof PRODUCT_FEATURES)[number][];

  @ApiPropertyOptional({ type: [ProductSpecDto] })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ProductSpecDto)
  specs?: ProductSpecDto[];

  @ApiProperty({ example: 4500 }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  price: number;

  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  compareAtPrice?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0)
  warrantyMonths?: number;

  @ApiPropertyOptional({ description: 'Cartridges: default change interval in days' })
  @IsOptional() @IsInt() @Min(1)
  replacementIntervalDays?: number;

  @ApiPropertyOptional({ description: 'Cartridges: filter stage it fits (0 = periodic maintenance kit, 1–8, 4 = membrane)' })
  @IsOptional() @IsInt() @Min(0) @Max(8)
  stage?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isSoldOnline?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @IsUrl({ require_tld: false }, { each: true })
  imageUrls?: string[];

  @ApiPropertyOptional({ description: 'Opening quantity received into the main warehouse (needs inventory.write)' })
  @IsOptional() @IsInt() @Min(0) @Max(100000)
  openingStock?: number;
}

export class UpdateProductDto extends PartialType(OmitType(CreateProductDto, ['openingStock'] as const)) {}

export class ProductQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  categoryId?: number;

  @ApiPropertyOptional({ enum: ProductType }) @IsOptional() @IsEnum(ProductType)
  type?: ProductType;

  @ApiPropertyOptional() @IsOptional() @Transform(toBool) @IsBoolean()
  isActive?: boolean;
}
