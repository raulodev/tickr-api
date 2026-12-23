import { Module } from '@nestjs/common';
import { ProjectModule } from '../project/project.module.js';
import { SubtaskController } from './subtask.controller.js';
import { SubtaskService } from './subtask.service.js';

@Module({
  imports: [ProjectModule],
  controllers: [SubtaskController],
  providers: [SubtaskService],
  exports: [SubtaskService],
})
export class SubtaskModule {}
