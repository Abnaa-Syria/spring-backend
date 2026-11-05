import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UserTypes } from '../common/auth.decorators.js';
import type { AuthUser } from '../common/auth.decorators.js';
import { PageQuery } from '../common/pagination.js';
import { AddressDto } from '../customers/customers.dto.js';
import { CreateLeadDto } from '../leads/leads.dto.js';
import { LeadsService } from '../leads/leads.service.js';
import {
  AttachFileDto, CompleteTaskDto, IssueInvoiceDto, ProductLookupQuery, SubmitHandoverDto, TaskQuery,
  UpdateTaskStatusDto,
} from './technician-app.dto.js';
import { TechnicianAppService } from './technician-app.service.js';

/** API for the technician mobile app. Every route is scoped to the signed-in technician's own data. */
@ApiTags('technician-app')
@ApiBearerAuth()
@UserTypes('TECHNICIAN')
@Controller('technician')
export class TechnicianAppController {
  constructor(private readonly svc: TechnicianAppService, private readonly leads: LeadsService) {}

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.svc.profile(user.id);
  }

  @Get('tasks')
  tasks(@CurrentUser() user: AuthUser, @Query() q: TaskQuery) {
    return this.svc.tasks(user.id, q);
  }

  @Get('tasks/:id')
  task(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.task(user.id, id);
  }

  @Post('tasks/:id/status')
  @HttpCode(200)
  status(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTaskStatusDto) {
    return this.svc.updateStatus(user.id, id, dto.status);
  }

  @Put('tasks/:id/address')
  address(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AddressDto) {
    return this.svc.updateAddress(user.id, id, dto);
  }

  @Post('tasks/:id/attachments')
  attach(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: AttachFileDto) {
    return this.svc.attach(user.id, id, dto.fileId);
  }

  @Post('tasks/:id/invoice')
  @HttpCode(200)
  invoice(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: IssueInvoiceDto) {
    return this.svc.issueInvoice(user.id, id, dto);
  }

  @Post('tasks/:id/complete')
  @HttpCode(200)
  complete(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CompleteTaskDto) {
    return this.svc.complete(user.id, id, dto);
  }

  @Get('products')
  products(@CurrentUser() user: AuthUser, @Query() q: ProductLookupQuery) {
    return this.svc.products(user.id, q);
  }

  @Get('custody')
  custody(@CurrentUser() user: AuthUser) {
    return this.svc.custody(user.id);
  }

  @Post('cash-handovers')
  handover(@CurrentUser() user: AuthUser, @Body() dto: SubmitHandoverDto) {
    return this.svc.submitHandover(user.id, dto);
  }

  @Post('leads')
  createLead(@CurrentUser() user: AuthUser, @Body() dto: CreateLeadDto) {
    return this.leads.create(dto, user.id);
  }

  @Get('leads')
  myLeads(@CurrentUser() user: AuthUser, @Query() q: PageQuery) {
    return this.leads.mine(user.id, q);
  }
}
