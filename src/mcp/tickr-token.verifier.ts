import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import type { McpTokenVerifier } from '@nestjs/mcp';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { type AuthUser } from '../auth/auth-user.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';

interface AccessTokenPayload {
  sub: string;
  tenantId: string;
  exp?: number;
  aud?: string | string[];
  iss?: string;
  scope?: string;
  client_id?: string;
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
    private readonly issuer: string = new URL(resource).origin,
  ) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    // First try the normal JWT access token used by the REST API.
    try {
      const payload = await this.jwt.verifyAsync<AccessTokenPayload>(token);
      if (
        typeof payload.sub === 'string' &&
        payload.sub &&
        typeof payload.tenantId === 'string' &&
        payload.tenantId &&
        typeof payload.exp === 'number'
      ) {
        // OAuth 2.1 tokens carry audience and issuer: both must match this server.
        if (payload.aud !== undefined) {
          const audiences = Array.isArray(payload.aud)
            ? payload.aud
            : [payload.aud];
          if (!audiences.includes(this.resource)) {
            throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
          }
          if (payload.iss !== undefined && payload.iss !== this.issuer) {
            throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
          }
        }
        const membership = await this.prisma.membership.findUnique({
          where: {
            userId_tenantId: { userId: payload.sub, tenantId: payload.tenantId },
          },
          select: { role: true },
        });
        if (membership) {
          const user: AuthUser = {
            sub: payload.sub,
            tenantId: payload.tenantId,
            role: membership.role,
          };
          const scopes =
            payload.aud !== undefined && typeof payload.scope === 'string'
              ? payload.scope.split(' ').filter(Boolean)
              : [];
          return {
            token,
            clientId: payload.client_id ?? payload.sub,
            scopes,
            expiresAt: payload.exp,
            resource: new URL(this.resource),
            extra: { user },
          };
        }
      }
    } catch {
      // Fall through to the opaque personal access tokens.
    }

    // Then try a personal access token created for MCP usage.
    const stored = await this.prisma.mcpToken.findUnique({
      where: { tokenHash: this.hash(token) },
    });
    if (!stored) throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
    if (stored.expiresAt && stored.expiresAt <= new Date()) {
      throw new UnauthorizedException(t('auth.UNAUTHORIZED'));
    }

    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_tenantId: { userId: stored.userId, tenantId: stored.tenantId },
      },
      select: { role: true },
    });
    if (!membership) throw new UnauthorizedException(t('auth.UNAUTHORIZED'));

    await this.prisma.mcpToken.update({
      where: { id: stored.id },
      data: { lastUsedAt: new Date() },
    });

    const user: AuthUser = {
      sub: stored.userId,
      tenantId: stored.tenantId,
      role: membership.role,
    };

    return {
      token,
      clientId: stored.userId,
      scopes: [],
      expiresAt: stored.expiresAt
        ? Math.floor(stored.expiresAt.getTime() / 1000)
        : undefined,
      resource: new URL(this.resource),
      extra: { user },
    };
  }
}
