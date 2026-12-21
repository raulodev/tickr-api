import { Module } from '@nestjs/common';
import { ProjectModule } from '../project/project.module.js';
import { BoardController } from './board.controller.js';
import { BoardService } from './board.service.js';
import { BoardsController } from './boards.controller.js';

@Module({
  imports: [ProjectModule],
  controllers: [BoardController, BoardsController],
  providers: [BoardService],
})
export class BoardModule {}
