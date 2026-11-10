import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean, IsDateString, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, Matches, MinLength,
  ValidateNested,
} from 'class-validator';
import { PageQuery } from '../common/pagination.js';
import { EG_PHONE } from '../common/validation.js';

export class AddressDto {
  @ApiPropertyOptional({ example: 'المنزل' }) @IsOptional() @IsString()
  label?: string;

  @ApiProperty({ example: 'القاهرة' }) @IsString() @MinLength(2)
  governorate: string;

  @ApiProperty({ example: 'مدينة نصر' }) @IsString() @MinLength(2)
  city: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  area?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  street?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  building?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  floor?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  apartment?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  details?: string;

  @ApiPropertyOptional({ description: 'Area picked from the governorate list (GET /coverage)' })
  @IsOptional() @IsInt()
  areaId?: number;

  @ApiPropertyOptional() @IsOptional() @IsLatitude()
  latitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsLongitude()
  longitude?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isDefault?: boolean;
}

export class CreateCustomerDto {
  @ApiProperty() @IsString() @MinLength(2)
  name: string;

  @ApiProperty({ example: '01012345678' }) @Matches(EG_PHONE)
  phone: string;

  @ApiPropertyOptional() @IsOptional() @Matches(EG_PHONE)
  altPhone?: string;

  @ApiPropertyOptional({ type: AddressDto })
  @IsOptional() @ValidateNested() @Type(() => AddressDto)
  address?: AddressDto;
}

export class UpdateCustomerDto extends PartialType(CreateCustomerDto) {}

export class CreateDeviceDto {
  @ApiPropertyOptional() @IsOptional() @IsInt()
  productId?: number;

  @ApiPropertyOptional({ description: 'Required when productId is not given' })
  @IsOptional() @IsString()
  modelName?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  serialNumber?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  addressId?: number;

  @ApiPropertyOptional() @IsOptional() @IsDateString()
  installedAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString()
  nextMaintenanceAt?: string;
}

export class CustomerQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Name, phone or legacy id' }) @IsOptional() @IsString()
  search?: string;
}

export class AppAccessDto {
  @ApiProperty({ description: 'false suspends the app login and signs the customer out' }) @IsBoolean()
  active: boolean;
}
