import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsInt, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { HandoverStatus } from '@prisma/client';
import { PageQuery } from '../common/pagination.js';

export class RecordHandoverDto {
  @ApiProperty() @IsInt()
  technicianId: number;

  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01)
  amount: number;

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

export class ReviewHandoverDto {
  @ApiProperty() @IsBoolean()
  approve: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString()
  note?: string;
}

export class HandoverQuery extends PageQuery {
  @ApiPropertyOptional({ enum: HandoverStatus }) @IsOptional() @IsEnum(HandoverStatus)
  status?: HandoverStatus;
}
