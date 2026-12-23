import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { McpTokenVerifier } from '@nestjs/mcp';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { type AuthUser } from '../auth/auth-user.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';

interface AccessTokenPayload {
  sub: string;
  tenantId: string;
  exp?: number;
}

/**
 * Accepts the same JWT access tokens as the REST API.
 * The token selects the organization: every tool call runs for that tenant and role.
 */
@Injectable()
export class TickrTokenVerifier implements McpTokenVerifier {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    private readonly resource: string,
  ) {}

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    let payload: AccessTokenPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
    } catch {
      throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
    }

    if (
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.tenantId !== 'string' ||
      !payload.tenantId ||
      typeof payload.exp !== 'number'
    ) {
      throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
    }

    // The membership can be removed while the token is still valid: check it on every call.
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_tenantId: { userId: payload.sub, tenantId: payload.tenantId },
      },
      select: { role: true },
    });
    if (!membership) throw new UnauthorizedException(t('auth.UNAUTHORIZED'));

    const user: AuthUser = {
      sub: payload.sub,
      tenantId: payload.tenantId,
      role: membership.role,
    };

    return {
      token,
      clientId: payload.sub,
      scopes: [],
      expiresAt: payload.exp,
      resource: new URL(this.resource),
      extra: { user },
    };
  }
}
