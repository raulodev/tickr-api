import { Module } from '@nestjs/common';
import { BoardController } from './board.controller.js';
import { BoardService } from './board.service.js';
import { BoardsController } from './boards.controller.js';

@Module({
  controllers: [BoardController, BoardsController],
  providers: [BoardService],
})
export class BoardModule {}
