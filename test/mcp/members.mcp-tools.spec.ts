import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { MembersMcpTools } from '../../src/mcp/members.mcp-tools.js';
import { TenantService } from '../../src/tenant/tenant.service.js';

describe('MembersMcpTools', () => {
  let tools: MembersMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const tenants = { listMembers: vi.fn() };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    tools = new MembersMcpTools(tenants as unknown as TenantService);
  });

  it('lists the members of the tenant of the token', async () => {
    const response = [
      { userId: 'user-1', email: 'admin@test.com', name: 'Admin', role: Role.ADMIN },
    ];
    tenants.listMembers.mockResolvedValue(response);

    const result = await tools.listMembers({}, ctx());

    expect(result).toBe(response);
    expect(tenants.listMembers).toHaveBeenCalledWith('tenant-1');
  });

  it('refuses a call without a verified user', () => {
    expect(() => tools.listMembers({}, ctx(null))).toThrow(UnauthorizedException);
    expect(tenants.listMembers).not.toHaveBeenCalled();
  });
});
