import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { type AuthUser, CurrentUser } from '../auth/auth-user.js';
import { ApiErrorResponseDto } from '../common/dto/api-error-response.dto.js';
import { SubtaskService } from './subtask.service.js';
import { CreateSubtaskDto } from './dto/create-subtask.dto.js';
import { SubtaskResponseDto } from './dto/subtask-response.dto.js';
import { UpdateSubtaskDto } from './dto/update-subtask.dto.js';

@ApiTags('subtasks')
@ApiBearerAuth()
@Controller('api')
@UseGuards(AuthGuard, RolesGuard)
export class SubtaskController {
  constructor(private subtasks: SubtaskService) {}

  @Get('issues/:issueId/subtasks')
  @ApiOkResponse({ type: [SubtaskResponseDto] })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  list(
    @CurrentUser() user: AuthUser,
    @Param('issueId', ParseUUIDPipe) issueId: string,
  ) {
    return this.subtasks.list(user, issueId);
  }

  @Post('issues/:issueId/subtasks')
  @ApiCreatedResponse({ type: SubtaskResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  create(
    @CurrentUser() user: AuthUser,
    @Param('issueId', ParseUUIDPipe) issueId: string,
    @Body() dto: CreateSubtaskDto,
  ) {
    return this.subtasks.create(user, issueId, dto);
  }

  @Patch('subtasks/:id')
  @ApiOkResponse({ type: SubtaskResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSubtaskDto,
  ) {
    return this.subtasks.update(user, id, dto);
  }

  @Delete('subtasks/:id')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.subtasks.remove(user, id);
  }
}
