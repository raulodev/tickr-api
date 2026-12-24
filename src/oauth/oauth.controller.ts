import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { OAuthService } from './oauth.service.js';

@ApiExcludeController()
@Controller()
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  @Get('.well-known/oauth-authorization-server')
  @Header('Cache-Control', 'public, max-age=300')
  metadata() {
    return this.oauth.metadata();
  }

  @Get('.well-known/openid-configuration')
  @Header('Cache-Control', 'public, max-age=300')
  openidMetadata() {
    return this.oauth.metadata();
  }

  @Get('oauth/authorize')
  async authorize(
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const target = await this.oauth.authorizeRedirect(query);
    res.redirect(HttpStatus.FOUND, target);
  }

  @Post('oauth/register')
  @HttpCode(HttpStatus.CREATED)
  register(@Body() body: unknown) {
    return this.oauth.registerClient(body);
  }

  @Post('oauth/token')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  token(
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
  ) {
    return this.oauth.token(body, authorization);
  }
}
