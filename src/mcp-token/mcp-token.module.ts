import { Module } from '@nestjs/common';
import { McpTokenController } from './mcp-token.controller.js';
import { McpTokenService } from './mcp-token.service.js';

@Module({
  controllers: [McpTokenController],
  providers: [McpTokenService],
  exports: [McpTokenService],
})
export class McpTokenModule {}
