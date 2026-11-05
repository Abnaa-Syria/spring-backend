import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../common/auth.decorators.js';
import { CreateTechnicianDto, ResetPasswordDto, TechnicianQuery, UpdateTechnicianDto } from './technicians.dto.js';
import { TechniciansService } from './technicians.service.js';

@ApiTags('technicians')
@ApiBearerAuth()
@Controller('technicians')
export class TechniciansController {
  constructor(private readonly svc: TechniciansService) {}

  @Get()
  @RequirePermissions('technician.read')
  list(@Query() q: TechnicianQuery) {
    return this.svc.list(q);
  }

  @Get(':id')
  @RequirePermissions('technician.read')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @Get(':id/overview')
  @RequirePermissions('technician.read')
  overview(@Param('id', ParseIntPipe) id: number) {
    return this.svc.overview(id);
  }

  @Post()
  @RequirePermissions('technician.write')
  create(@Body() dto: CreateTechnicianDto) {
    return this.svc.create(dto);
  }

  @Patch(':id')
  @RequirePermissions('technician.write')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTechnicianDto) {
    return this.svc.update(id, dto);
  }

  @Post(':id/reset-password')
  @HttpCode(204)
  @RequirePermissions('technician.write')
  async resetPassword(@Param('id', ParseIntPipe) id: number, @Body() dto: ResetPasswordDto) {
    await this.svc.resetPassword(id, dto.password);
  }
}
