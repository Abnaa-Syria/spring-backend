import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ description: 'Username or mobile number' }) @IsString() @IsNotEmpty()
  username: string;

  @ApiProperty() @IsString() @IsNotEmpty()
  password: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() @IsNotEmpty()
  refreshToken: string;
}

export class ChangePasswordDto {
  @ApiProperty() @IsString() @IsNotEmpty()
  currentPassword: string;

  @ApiProperty() @IsString() @MinLength(8)
  newPassword: string;

  @ApiProperty({ required: false, description: 'This device keeps its session' }) @IsOptional() @IsString()
  refreshToken?: string;
}
