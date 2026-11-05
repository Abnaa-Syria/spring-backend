import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Equals, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, MinLength, ValidateIf } from 'class-validator';
import { LeadStatus } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';
import { EG_PHONE } from '../common/validation.js';

export class CreateLeadDto {
  @ApiProperty() @IsString() @MinLength(2)
  customerName: string;

  @ApiProperty() @Matches(EG_PHONE)
  phone: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  area?: string;

  @ApiPropertyOptional({ description: 'Product the customer is interested in' }) @IsOptional() @IsInt()
  productId?: number;

  @ApiPropertyOptional() @IsOptional() @IsString()
  notes?: string;

  @ApiProperty({ description: 'The customer agreed to be contacted by sales' })
  @IsBoolean() @Equals(true, { message: 'لازم موافقة العميل على التواصل' })
  contactConsent: boolean;
}

export class UpdateLeadDto {
  @ApiPropertyOptional({ enum: LeadStatus }) @IsOptional() @IsEnum(LeadStatus)
  status?: LeadStatus;

  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsInt()
  assigneeId?: number | null;

  @ApiPropertyOptional() @IsOptional() @IsString()
  outcomeNote?: string;
}

export class LeadQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Name or phone' }) @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional({ enum: LeadStatus }) @IsOptional() @IsEnum(LeadStatus)
  status?: LeadStatus;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  referrerId?: number;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  assigneeId?: number;
}
