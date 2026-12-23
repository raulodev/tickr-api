import { UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { TickrTokenVerifier } from '../../src/mcp/tickr-token.verifier.js';

describe('TickrTokenVerifier', () => {
  const resource = 'http://localhost:8000/mcp';
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: 'user-1', tenantId: 'tenant-1', exp: now + 900 };

  const jwt = { verifyAsync: vi.fn() };
  const prisma = { membership: { findUnique: vi.fn() } };
  let verifier: TickrTokenVerifier;

  beforeEach(() => {
    vi.resetAllMocks();
    verifier = new TickrTokenVerifier(jwt as never, prisma as never, resource);
  });

  it('accepts a valid token with an active membership and exposes the user', async () => {
    jwt.verifyAsync.mockResolvedValue(payload);
    prisma.membership.findUnique.mockResolvedValue({ role: Role.MEMBER });

    const info = await verifier.verifyAccessToken('token-1');

    expect(jwt.verifyAsync).toHaveBeenCalledWith('token-1');
    expect(prisma.membership.findUnique).toHaveBeenCalledWith({
      where: { userId_tenantId: { userId: 'user-1', tenantId: 'tenant-1' } },
      select: { role: true },
    });
    expect(info).toEqual({
      token: 'token-1',
      clientId: 'user-1',
      scopes: [],
      expiresAt: payload.exp,
      resource: new URL(resource),
      extra: {
        user: { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER },
      },
    });
  });

  it('refuses a token with a bad signature or expired', async () => {
    jwt.verifyAsync.mockRejectedValue(new Error('jwt expired'));

    await expect(verifier.verifyAccessToken('token-1')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(prisma.membership.findUnique).not.toHaveBeenCalled();
  });

  it('refuses a token without the expected claims', async () => {
    jwt.verifyAsync.mockResolvedValue({ sub: 'user-1', tenantId: 'tenant-1' });

    await expect(verifier.verifyAccessToken('token-1')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(prisma.membership.findUnique).not.toHaveBeenCalled();
  });

  it('refuses a user that is no longer a member of the organization', async () => {
    jwt.verifyAsync.mockResolvedValue(payload);
    prisma.membership.findUnique.mockResolvedValue(null);

    await expect(verifier.verifyAccessToken('token-1')).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
