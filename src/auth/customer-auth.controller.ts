import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsString, Length, Matches, MinLength } from 'class-validator';
import { OtpPurpose } from '@prisma/client';
import { Public } from '../common/auth.decorators.js';
import { EG_PHONE } from '../common/validation.js';
import { CustomerAuthService } from './customer-auth.service.js';

class OtpRequestDto {
  @ApiProperty({ example: '01012345678' }) @Matches(EG_PHONE, { message: 'رقم موبايل غير صحيح' })
  phone: string;

  @ApiProperty({ enum: OtpPurpose }) @IsEnum(OtpPurpose)
  purpose: OtpPurpose;
}

class OtpLoginDto {
  @ApiProperty() @Matches(EG_PHONE, { message: 'رقم موبايل غير صحيح' })
  phone: string;

  @ApiProperty({ example: '1234' }) @Matches(/^\d{4}$/, { message: 'الرمز 4 أرقام' })
  code: string;
}

class RegisterDto extends OtpLoginDto {
  @ApiProperty() @IsString() @MinLength(2)
  name: string;

  @ApiProperty({ example: '29001011234567' }) @IsString() @Length(14, 14, { message: 'الرقم القومي 14 رقم' })
  nationalId: string;
}

@ApiTags('auth (customer app)')
@Public()
@Controller('auth/customer')
export class CustomerAuthController {
  constructor(private readonly svc: CustomerAuthService) {}

  @Post('otp')
  @HttpCode(200)
  otp(@Body() dto: OtpRequestDto) {
    return this.svc.requestOtp(dto.phone, dto.purpose);
  }

  @Post('login')
  @HttpCode(200)
  login(@Body() dto: OtpLoginDto, @Headers('user-agent') ua?: string) {
    return this.svc.login(dto.phone, dto.code, ua);
  }

  @Post('register')
  register(@Body() dto: RegisterDto, @Headers('user-agent') ua?: string) {
    return this.svc.register(dto.phone, dto.code, dto.name.trim(), dto.nationalId, ua);
  }
}
