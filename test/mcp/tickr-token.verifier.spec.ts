import { UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { TickrTokenVerifier } from '../../src/mcp/tickr-token.verifier.js';

describe('TickrTokenVerifier', () => {
  const resource = 'http://localhost:8000/mcp';
  const now = Math.floor(Date.now() / 1000);
  const payload = { sub: 'user-1', tenantId: 'tenant-1', exp: now + 900 };

  const jwt = { verifyAsync: vi.fn() };
  const prisma = {
    membership: { findUnique: vi.fn() },
    mcpToken: { findUnique: vi.fn(), update: vi.fn() },
  };
  let verifier: TickrTokenVerifier;

  beforeEach(() => {
    vi.resetAllMocks();
    prisma.mcpToken.findUnique.mockResolvedValue(null);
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

  it('accepts an OAuth access token for this resource with its scopes', async () => {
    jwt.verifyAsync.mockResolvedValue({
      ...payload,
      aud: resource,
      iss: new URL(resource).origin,
      scope: 'mcp',
      client_id: 'client-1',
    });
    prisma.membership.findUnique.mockResolvedValue({ role: Role.ADMIN });

    const info = await verifier.verifyAccessToken('token-1');

    expect(info).toMatchObject({
      clientId: 'client-1',
      scopes: ['mcp'],
      resource: new URL(resource),
    });
  });

  it('refuses an OAuth token for another audience or issuer', async () => {
    prisma.membership.findUnique.mockResolvedValue({ role: Role.ADMIN });
    jwt.verifyAsync.mockResolvedValue({
      ...payload,
      aud: 'http://localhost:9000/mcp',
      iss: new URL(resource).origin,
      scope: 'mcp',
    });
    await expect(verifier.verifyAccessToken('token-1')).rejects.toThrow(
      UnauthorizedException,
    );

    jwt.verifyAsync.mockResolvedValue({
      ...payload,
      aud: resource,
      iss: 'http://other.example',
      scope: 'mcp',
    });
    await expect(verifier.verifyAccessToken('token-1')).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
