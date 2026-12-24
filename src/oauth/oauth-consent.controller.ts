import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';
import { type AuthUser, CurrentUser } from '../auth/auth-user.js';
import { OAuthService } from './oauth.service.js';

@ApiTags('oauth')
@ApiBearerAuth()
@Controller('api/oauth')
@UseGuards(AuthGuard)
export class OAuthConsentController {
  constructor(private readonly oauth: OAuthService) {}

  @Get('authorize')
  describe(@Query() query: Record<string, unknown>) {
    return this.oauth.describeAuthorization(query);
  }

  @Post('authorize')
  @HttpCode(HttpStatus.OK)
  decide(
    @CurrentUser() user: AuthUser,
    @Body() body: Record<string, unknown>,
  ) {
    return this.oauth.decideAuthorization(user, body);
  }
}
