import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, MinLength } from 'class-validator';
import { InvoiceStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';

export class InvoiceQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Invoice number, customer name or phone' }) @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional({ enum: InvoiceStatus }) @IsOptional() @IsEnum(InvoiceStatus)
  status?: InvoiceStatus;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  technicianId?: number;

  @ApiPropertyOptional() @IsOptional() @IsDateString()
  from?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString()
  to?: string;
}

export class PaymentQuery extends PageQuery {
  @ApiPropertyOptional({ enum: PaymentStatus }) @IsOptional() @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @ApiPropertyOptional({ enum: PaymentMethod }) @IsOptional() @IsEnum(PaymentMethod)
  method?: PaymentMethod;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  technicianId?: number;
}

export class VoidInvoiceDto {
  @ApiProperty() @IsString() @MinLength(3)
  reason: string;
}

export class VerifyPaymentDto {
  @ApiProperty({ description: 'true = money received, false = reject' }) @IsBoolean()
  approve: boolean;

  @ApiPropertyOptional({ description: 'Required when rejecting' }) @IsOptional() @IsString()
  reason?: string;
}
