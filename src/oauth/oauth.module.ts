import { Module } from '@nestjs/common';
import { CimdService } from './cimd.service.js';
import { OAuthConsentController } from './oauth-consent.controller.js';
import { OAuthController } from './oauth.controller.js';
import { OAuthService } from './oauth.service.js';

@Module({
  controllers: [OAuthController, OAuthConsentController],
  providers: [OAuthService, CimdService],
  exports: [OAuthService],
})
export class OAuthModule {}
