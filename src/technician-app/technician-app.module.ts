import { Module } from '@nestjs/common';
import { LeadsModule } from '../leads/leads.module.js';
import { TechnicianAppController } from './technician-app.controller.js';
import { TechnicianAppService } from './technician-app.service.js';

@Module({
  imports: [LeadsModule],
  controllers: [TechnicianAppController],
  providers: [TechnicianAppService],
})
export class TechnicianAppModule {}
