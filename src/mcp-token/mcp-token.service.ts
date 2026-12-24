import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { McpToken } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';

export interface McpTokenSummary {
  id: string;
  label: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}

export interface CreatedMcpToken extends McpTokenSummary {
  token: string;
}

@Injectable()
export class McpTokenService {
  constructor(private readonly prisma: PrismaService) {}

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  async list(userId: string): Promise<McpTokenSummary[]> {
    const tokens = await this.prisma.mcpToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        label: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
      },
    });
    return tokens;
  }

  async create(
    userId: string,
    tenantId: string,
    label: string,
    expiresInDays?: number,
  ): Promise<CreatedMcpToken> {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = this.hash(token);
    const expiresAt =
      expiresInDays && expiresInDays > 0
        ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
        : null;

    const created = await this.prisma.mcpToken.create({
      data: {
        userId,
        tenantId,
        label,
        tokenHash,
        expiresAt,
      },
      select: {
        id: true,
        label: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
      },
    });

    return { ...created, token };
  }

  async delete(userId: string, id: string): Promise<void> {
    const token = await this.prisma.mcpToken.findUnique({
      where: { id },
      select: { userId: true },
    });
    if (!token || token.userId !== userId) {
      throw new NotFoundException(t('auth.MCP_TOKEN_NOT_FOUND'));
    }
    await this.prisma.mcpToken.delete({ where: { id } });
  }

  async findValid(token: string): Promise<McpToken | null> {
    const tokenHash = this.hash(token);
    const stored = await this.prisma.mcpToken.findUnique({
      where: { tokenHash },
    });
    if (!stored) return null;
    if (stored.expiresAt && stored.expiresAt <= new Date()) return null;
    return stored;
  }
}
