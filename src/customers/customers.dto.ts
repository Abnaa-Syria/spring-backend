import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ActivityKind } from '@prisma/client';
import {
  IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, Matches,
  MaxLength, Min, MinLength, ValidateNested,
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

export class UpdateCustomerDto extends PartialType(CreateCustomerDto) {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(5000)
  notes?: string;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isBlacklisted?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(190)
  blacklistReason?: string;
}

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
  @ApiPropertyOptional({ description: 'Name, phone, card number, contract number or legacy id' }) @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Route line of any of the customer devices, e.g. "بحري"' }) @IsOptional() @IsString()
  line?: string;

  @ApiPropertyOptional({ enum: ['blacklisted', 'external', 'installments', 'app'] })
  @IsOptional() @IsIn(['blacklisted', 'external', 'installments', 'app'])
  flag?: 'blacklisted' | 'external' | 'installments' | 'app';
}

export class ActivityQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  deviceId?: number;

  @ApiPropertyOptional({ enum: ActivityKind }) @IsOptional() @IsEnum(ActivityKind)
  kind?: ActivityKind;
}

export class CreateActivityDto {
  @ApiProperty({ enum: ActivityKind }) @IsEnum(ActivityKind)
  kind: ActivityKind;

  @ApiProperty() @IsString() @MinLength(2) @MaxLength(5000)
  text: string;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  deviceId?: number;

  @ApiPropertyOptional({ description: 'Defaults to now' }) @IsOptional() @IsDateString()
  occurredAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  amount?: number;
}

export class AppAccessDto {
  @ApiProperty({ description: 'false suspends the app login and signs the customer out' }) @IsBoolean()
  active: boolean;
}
