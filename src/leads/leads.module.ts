import { Body, Controller, Get, Module, Param, ParseIntPipe, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { LeadQuery, UpdateLeadDto } from './leads.dto.js';
import { LeadsService } from './leads.service.js';

/** Admin side of referrals. Field users create leads through /technician/leads. */
@ApiTags('leads')
@ApiBearerAuth()
@Controller('leads')
export class LeadsController {
  constructor(private readonly svc: LeadsService) {}

  @Get()
  @RequirePermissions('lead.read')
  list(@Query() q: LeadQuery) {
    return this.svc.list(q);
  }

  @Get('assignees')
  @RequirePermissions('lead.read')
  assignees() {
    return this.svc.assignees();
  }

  @Get(':id')
  @RequirePermissions('lead.read')
  get(@Param('id', ParseIntPipe) id: number) {
    return this.svc.get(id);
  }

  @Patch(':id')
  @RequirePermissions('lead.write')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateLeadDto, @CurrentUser() user: AuthUser) {
    return this.svc.update(id, dto, user.id);
  }
}

@Module({
  controllers: [LeadsController],
  providers: [LeadsService],
  exports: [LeadsService],
})
export class LeadsModule {}
