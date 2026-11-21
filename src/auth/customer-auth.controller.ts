import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import { OtpPurpose } from '@prisma/client';
import { CurrentUser, Public, UserTypes } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { EG_PHONE } from '../common/validation.js';
import { CustomerAuthService } from './customer-auth.service.js';

class OtpRequestDto {
  @ApiProperty({ example: '01012345678' }) @Matches(EG_PHONE, { message: 'رقم موبايل غير صحيح' })
  phone: string;

  // Account deletion has its own signed-in endpoint below.
  @ApiProperty({ enum: ['LOGIN', 'REGISTER'] }) @IsIn(['LOGIN', 'REGISTER'])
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

  /** Optional. Empty string is treated as not given. */
  @ApiPropertyOptional({ example: '29001011234567' })
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value))
  @IsOptional()
  @IsString()
  @Length(14, 14, { message: 'الرقم القومي 14 رقم' })
  nationalId?: string;
}

class DeleteAccountDto {
  @ApiProperty({ example: '1234' }) @Matches(/^\d{4}$/, { message: 'الرمز 4 أرقام' })
  code: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300)
  reason?: string;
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

/** Self-service account deletion (required by Google Play / App Store). */
@ApiTags('customer app')
@ApiBearerAuth()
@UserTypes('CUSTOMER')
@Controller('customer/account')
export class CustomerAccountController {
  constructor(private readonly svc: CustomerAuthService) {}

  @Post('delete/otp')
  @HttpCode(200)
  deleteOtp(@CurrentUser() u: AuthUser) {
    return this.svc.requestDeleteOtp(u.id);
  }

  @Post('delete')
  @HttpCode(200)
  delete(@CurrentUser() u: AuthUser, @Body() dto: DeleteAccountDto) {
    return this.svc.deleteAccount(u.id, dto.code, dto.reason);
  }
}
