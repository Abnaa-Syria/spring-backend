import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, MinLength,
} from 'class-validator';
import { Specialization } from '@prisma/client';
import { EG_PHONE } from '../common/validation.js';
import { PageQuery } from '../common/pagination.js';

export class CreateTechnicianDto {
  @ApiProperty() @IsString() @MinLength(2)
  name: string;

  @ApiProperty() @Matches(/^[a-zA-Z0-9_.]{3,32}$/)
  username: string;

  @ApiProperty() @IsString() @MinLength(8)
  password: string;

  @ApiProperty({ description: 'Technicians sign in to the app with this number' }) @Matches(EG_PHONE)
  phone: string;

  @ApiProperty({ example: 'T-001' }) @IsString()
  code: string;

  @ApiPropertyOptional() @IsOptional() @IsString()
  serviceArea?: string;

  @ApiPropertyOptional({ type: [String], description: 'Governorates this technician covers fully' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsString({ each: true })
  governorates?: string[];

  @ApiPropertyOptional({ type: [Number], description: 'Specific areas (ServiceArea ids) this technician covers' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsInt({ each: true })
  areaIds?: number[];

  @ApiProperty({ enum: Specialization, isArray: true })
  @IsArray() @ArrayNotEmpty() @IsEnum(Specialization, { each: true })
  specializations: Specialization[];
}

export class UpdateTechnicianDto extends PartialType(
  OmitType(CreateTechnicianDto, ['username', 'password'] as const),
) {
  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isActive?: boolean;
}

export class ResetPasswordDto {
  @ApiProperty() @IsString() @MinLength(8)
  password: string;
}

export class TechnicianQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString()
  search?: string;

  @ApiPropertyOptional({ enum: Specialization }) @IsOptional() @IsEnum(Specialization)
  specialization?: Specialization;

  @ApiPropertyOptional()
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean()
  available?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString()
  serviceArea?: string;
}
