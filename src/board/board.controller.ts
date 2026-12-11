import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { type AuthUser, CurrentUser } from '../auth/auth-user.js';
import { ApiErrorResponseDto } from '../common/dto/api-error-response.dto.js';
import { BoardService } from './board.service.js';
import { AddBoardIssueDto } from './dto/add-board-issue.dto.js';
import { BoardResponseDto } from './dto/board-response.dto.js';
import { MoveBoardIssueDto } from './dto/move-board-issue.dto.js';
import { StartSprintDto } from './dto/start-sprint.dto.js';

@ApiTags('boards')
@ApiBearerAuth()
@Controller('api/projects/:projectId/board')
@UseGuards(AuthGuard, RolesGuard)
export class BoardController {
  constructor(private boards: BoardService) {}

  @Get()
  @ApiOkResponse({ type: BoardResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  getBoard(
    @CurrentUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ) {
    return this.boards.getBoard(user, projectId);
  }

  @Post('sprints')
  @ApiCreatedResponse({ type: BoardResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  @ApiConflictResponse({ type: ApiErrorResponseDto })
  startSprint(
    @CurrentUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: StartSprintDto,
  ) {
    return this.boards.startSprint(user, projectId, dto);
  }

  @Post('issues')
  @ApiCreatedResponse({ type: BoardResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  @ApiConflictResponse({ type: ApiErrorResponseDto })
  addIssue(
    @CurrentUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: AddBoardIssueDto,
  ) {
    return this.boards.addIssue(user, projectId, dto);
  }

  @Delete('issues/:issueId')
  @ApiOkResponse({ type: BoardResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  removeIssue(
    @CurrentUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('issueId', ParseUUIDPipe) issueId: string,
  ) {
    return this.boards.removeIssue(user, projectId, issueId);
  }

  @Patch('issues/:issueId')
  @ApiOkResponse({ type: BoardResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  @ApiUnprocessableEntityResponse({ type: ApiErrorResponseDto })
  moveIssue(
    @CurrentUser() user: AuthUser,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('issueId', ParseUUIDPipe) issueId: string,
    @Body() dto: MoveBoardIssueDto,
  ) {
    return this.boards.moveIssue(user, projectId, issueId, dto);
  }
}
