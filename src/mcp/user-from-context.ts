import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { type AuthUser } from '../auth/auth-user.js';
import { t } from '../i18n/t.js';

/** The user from the verified token. The verifier always sets it for HTTP calls. */
export function userFromContext(ctx: McpContext): AuthUser {
  const user = ctx.authInfo?.extra?.user as AuthUser | undefined;
  if (!user?.sub || !user.tenantId || !user.role) {
    throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
  }
  return user;
}
