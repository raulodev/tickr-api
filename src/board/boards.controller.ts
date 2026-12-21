import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { type AuthUser, CurrentUser } from '../auth/auth-user.js';
import { ApiErrorResponseDto } from '../common/dto/api-error-response.dto.js';
import { BoardService } from './board.service.js';
import { BoardListItemDto } from './dto/board-list-item.dto.js';

@ApiTags('boards')
@ApiBearerAuth()
@Controller('api/boards')
@UseGuards(AuthGuard, RolesGuard)
export class BoardsController {
  constructor(private boards: BoardService) {}

  @Get()
  @ApiOkResponse({ type: [BoardListItemDto] })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  list(@CurrentUser() user: AuthUser) {
    return this.boards.listBoards(user);
  }
}
