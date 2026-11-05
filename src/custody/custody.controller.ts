import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PageQuery } from '../common/pagination.js';
import { HandoverQuery, RecordHandoverDto, ReviewHandoverDto } from './custody.dto.js';
import { CustodyService } from './custody.service.js';

@ApiTags('custody')
@ApiBearerAuth()
@Controller('custody')
export class CustodyController {
  constructor(private readonly svc: CustodyService) {}

  @Get('cash')
  @RequirePermissions('custody.read')
  cash() {
    return this.svc.cashOverview();
  }

  @Get('cash/:technicianId/entries')
  @RequirePermissions('custody.read')
  entries(@Param('technicianId', ParseIntPipe) technicianId: number, @Query() q: PageQuery) {
    return this.svc.cashEntries(technicianId, q);
  }

  @Get('handovers')
  @RequirePermissions('custody.read')
  handovers(@Query() q: HandoverQuery) {
    return this.svc.handovers(q);
  }

  @Post('handovers')
  @RequirePermissions('custody.approve')
  record(@Body() dto: RecordHandoverDto, @CurrentUser() user: AuthUser) {
    return this.svc.recordHandover(dto, user.id);
  }

  @Post('handovers/:id/review')
  @HttpCode(200)
  @RequirePermissions('custody.approve')
  review(@Param('id', ParseIntPipe) id: number, @Body() dto: ReviewHandoverDto, @CurrentUser() user: AuthUser) {
    return this.svc.reviewHandover(id, dto, user.id);
  }
}
