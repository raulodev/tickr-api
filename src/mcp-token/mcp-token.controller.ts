import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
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
import { type AuthUser, CurrentUser } from '../auth/auth-user.js';
import { ApiErrorResponseDto } from '../common/dto/api-error-response.dto.js';
import { McpTokenService } from './mcp-token.service.js';
import { CreateMcpTokenDto } from './dto/create-mcp-token.dto.js';
import { McpTokenResponseDto } from './dto/mcp-token-response.dto.js';
import { CreatedMcpTokenResponseDto } from './dto/created-mcp-token-response.dto.js';

@ApiTags('mcp-tokens')
@ApiBearerAuth()
@Controller('api/mcp-tokens')
@UseGuards(AuthGuard)
export class McpTokenController {
  constructor(private readonly tokens: McpTokenService) {}

  @Get()
  @ApiOkResponse({ type: [McpTokenResponseDto] })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  list(@CurrentUser() user: AuthUser) {
    return this.tokens.list(user.sub);
  }

  @Post()
  @ApiCreatedResponse({ type: CreatedMcpTokenResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateMcpTokenDto) {
    return this.tokens.create(user.sub, user.tenantId, dto.label, dto.expiresInDays);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiNotFoundResponse({ type: ApiErrorResponseDto })
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.tokens.delete(user.sub, id);
  }
}
