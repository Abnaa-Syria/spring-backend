import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, Min, ValidateNested,
} from 'class-validator';
import { PaymentMethod } from '@prisma/client';
import { LineDto } from '../inventory/inventory.dto.js';
import { PageQuery } from '../common/pagination.js';

export const FIELD_STATUSES = ['ON_THE_WAY', 'ARRIVED', 'IN_PROGRESS'] as const;
export type FieldStatus = (typeof FIELD_STATUSES)[number];

export class TaskQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['current', 'past'], default: 'current' })
  @IsOptional() @IsIn(['current', 'past'])
  scope: 'current' | 'past' = 'current';
}

export class UpdateTaskStatusDto {
  @ApiProperty({ enum: FIELD_STATUSES }) @IsIn(FIELD_STATUSES)
  status: FieldStatus;
}

export class PaymentInputDto {
  @ApiProperty({ enum: PaymentMethod }) @IsEnum(PaymentMethod)
  method: PaymentMethod;

  @ApiPropertyOptional({ description: 'Transfer reference (InstaPay / wallet / bank)' }) @IsOptional() @IsString()
  reference?: string;

  @ApiPropertyOptional({ description: 'Uploaded receipt image id' }) @IsOptional() @IsInt()
  receiptFileId?: number;
}

export class IssueInvoiceDto {
  @ApiProperty({ description: 'Generated once by the app per invoice attempt; retries reuse it' })
  @IsUUID()
  idempotencyKey: string;

  @ApiProperty({ type: [LineDto] })
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => LineDto)
  items: LineDto[];

  @ApiProperty({ type: PaymentInputDto }) @ValidateNested() @Type(() => PaymentInputDto)
  payment: PaymentInputDto;
}

export class CompleteTaskDto {
  @ApiPropertyOptional() @IsOptional() @IsString()
  notes?: string;

  @ApiPropertyOptional({ description: 'Salt reading (TDS, ppm) of the water going in' })
  @IsOptional() @IsInt() @Min(0) @Max(10000)
  tdsIn?: number;

  @ApiPropertyOptional({ description: 'Salt reading (TDS, ppm) of the filtered water' })
  @IsOptional() @IsInt() @Min(0) @Max(10000)
  tdsOut?: number;

  @ApiPropertyOptional({ type: [Number], description: 'Stages changed on this visit (0 = periodic maintenance kit, 1–8, 4 = membrane)' })
  @IsOptional() @IsArray() @ArrayMaxSize(9) @IsInt({ each: true }) @Min(0, { each: true }) @Max(8, { each: true })
  stagesChanged?: number[];

  @ApiPropertyOptional({ description: 'Cash collected for the device installments on this visit' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  installmentCollected?: number;
}

export class SubmitHandoverDto {
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01)
  amount: number;

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

export class AttachFileDto {
  @ApiProperty({ description: 'Id returned by POST /files (purpose=attachment)' }) @IsInt()
  fileId: number;
}

export class ProductLookupQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString()
  search?: string;
}
