import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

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
