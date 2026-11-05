import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Min, ValidateNested,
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
