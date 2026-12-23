import { Module } from '@nestjs/common';
import { ProjectModule } from '../project/project.module.js';
import { IssueController } from './issue.controller.js';
import { IssueService } from './issue.service.js';

@Module({
  imports: [ProjectModule],
  controllers: [IssueController],
  providers: [IssueService],
  exports: [IssueService],
})
export class IssueModule {}
