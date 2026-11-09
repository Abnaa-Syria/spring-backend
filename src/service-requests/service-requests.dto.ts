import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Matches, Max, Min, MinLength } from 'class-validator';
import { ServiceKind, ServicePriority, ServiceStatus } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';

export class CreateServiceRequestDto {
  @ApiProperty() @IsInt()
  customerId: number;

  @ApiProperty() @IsInt()
  addressId: number;

  @ApiPropertyOptional() @IsOptional() @IsInt()
  deviceId?: number;

  @ApiProperty({ enum: ServiceKind }) @IsEnum(ServiceKind)
  kind: ServiceKind;

  @ApiPropertyOptional({ enum: ServicePriority }) @IsOptional() @IsEnum(ServicePriority)
  priority?: ServicePriority;

  @ApiPropertyOptional({ example: '2026-11-10' }) @IsOptional() @IsDateString()
  preferredDate?: string;

  @ApiPropertyOptional({ example: '09:00-12:00' }) @IsOptional() @Matches(/^\d{2}:\d{2}-\d{2}:\d{2}$/)
  preferredSlot?: string;

  @ApiPropertyOptional() @IsOptional() @IsDateString()
  scheduledAt?: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  description?: string;

  @ApiPropertyOptional({ description: 'Visit fee; defaults to the price list for the kind (0 for warranty visits)' })
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(100000)
  serviceFee?: number;
}

export class ServiceFeeDto {
  @ApiProperty() @Type(() => Number) @IsNumber() @Min(0) @Max(100000)
  serviceFee: number;

  @ApiProperty() @IsString() @MinLength(3)
  reason: string;
}

export class AssignDto {
  @ApiProperty() @IsInt()
  technicianId: number;

  @ApiPropertyOptional({ description: 'Sets / changes the visit time in the same step' })
  @IsOptional() @IsDateString()
  scheduledAt?: string;

  @ApiPropertyOptional({ description: 'Required when re-assigning from another technician' })
  @IsOptional() @IsString()
  reason?: string;
}

export class ScheduleDto {
  @ApiProperty() @IsDateString()
  scheduledAt: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

export class CancelDto {
  @ApiProperty() @IsString() @MinLength(3)
  reason: string;
}

export class ServiceRequestQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'SR number, customer name or phone' }) @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional({ enum: ServiceStatus }) @IsOptional() @IsEnum(ServiceStatus)
  status?: ServiceStatus;

  @ApiPropertyOptional({ enum: ServiceKind }) @IsOptional() @IsEnum(ServiceKind)
  kind?: ServiceKind;

  @ApiPropertyOptional({ enum: ServicePriority }) @IsOptional() @IsEnum(ServicePriority)
  priority?: ServicePriority;

  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt()
  technicianId?: number;

  @ApiPropertyOptional({ description: 'Only requests with no technician' })
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean()
  unassigned?: boolean;

  @ApiPropertyOptional({ description: 'Scheduled on/after (ISO date)' }) @IsOptional() @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'Scheduled before (ISO date)' }) @IsOptional() @IsDateString()
  to?: string;
}
