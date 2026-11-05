import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayNotEmpty, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, MinLength } from 'class-validator';
import { EG_PHONE } from '../common/validation.js';

export class CreateStaffDto {
  @ApiProperty() @IsString() @MinLength(2)
  name: string;

  @ApiProperty() @Matches(/^[a-zA-Z0-9_.]{3,32}$/)
  username: string;

  @ApiProperty() @IsString() @MinLength(8)
  password: string;

  @ApiPropertyOptional() @IsOptional() @Matches(EG_PHONE)
  phone?: string;

  @ApiProperty({ type: [Number] }) @IsArray() @ArrayNotEmpty() @IsInt({ each: true })
  roleIds: number[];
}

export class UpdateStaffDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2)
  name?: string;

  @ApiPropertyOptional() @IsOptional() @Matches(EG_PHONE)
  phone?: string;

  @ApiPropertyOptional({ type: [Number] }) @IsOptional() @IsArray() @ArrayNotEmpty() @IsInt({ each: true })
  roleIds?: number[];

  @ApiPropertyOptional() @IsOptional() @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(8)
  password?: string;
}
