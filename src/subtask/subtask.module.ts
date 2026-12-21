import { Module } from '@nestjs/common';
import { SubtaskController } from './subtask.controller.js';
import { SubtaskService } from './subtask.service.js';

@Module({
  controllers: [SubtaskController],
  providers: [SubtaskService],
})
export class SubtaskModule {}
