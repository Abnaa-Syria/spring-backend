import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUrl, Min, MinLength,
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

  @ApiPropertyOptional() @IsOptional() @IsString()
  descriptionAr?: string;

  @ApiProperty({ example: 4500 }) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  price: number;

  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  compareAtPrice?: number;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0)
  warrantyMonths?: number;

  @ApiPropertyOptional({ description: 'Cartridges: default change interval in days' })
  @IsOptional() @IsInt() @Min(1)
  replacementIntervalDays?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isSoldOnline?: boolean;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @IsUrl({ require_tld: false }, { each: true })
  imageUrls?: string[];
}

export class UpdateProductDto extends PartialType(CreateProductDto) {}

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
