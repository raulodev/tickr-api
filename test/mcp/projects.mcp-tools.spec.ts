import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { ProjectsMcpTools } from '../../src/mcp/projects.mcp-tools.js';
import { ProjectService } from '../../src/project/project.service.js';

describe('ProjectsMcpTools', () => {
  let tools: ProjectsMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const projects = { list: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    tools = new ProjectsMcpTools(
      projects as unknown as ProjectService,
      cls as never,
    );
  });

  it('lists the accessible projects for the user of the token', async () => {
    const response = { data: [{ id: 'project-1', key: 'MCP' }], meta: { total: 1, page: 1, limit: 20 } };
    projects.list.mockResolvedValue(response);

    const result = await tools.listProjects({ limit: 20 }, ctx());

    expect(result).toBe(response);
    expect(projects.list).toHaveBeenCalledWith(user, {
      page: 1,
      limit: 20,
      includeArchived: false,
    });
    expect(cls.run).toHaveBeenCalledTimes(1);
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('includes archived projects only when the caller asks for them', async () => {
    projects.list.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20 },
    });

    await tools.listProjects({ limit: 20, includeArchived: true }, ctx());

    expect(projects.list).toHaveBeenCalledWith(user, {
      page: 1,
      limit: 20,
      includeArchived: true,
    });
  });

  it('sets the tenant inside the CLS context before querying', async () => {
    projects.list.mockImplementation(() => {
      expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
      return Promise.resolve({ data: [], meta: { total: 0, page: 1, limit: 10 } });
    });

    await tools.listProjects({ limit: 10 }, ctx());

    expect(projects.list).toHaveBeenCalled();
  });

  it('refuses a call without a verified user', () => {
    expect(() => tools.listProjects({ limit: 20 }, ctx(null))).toThrow(
      UnauthorizedException,
    );
    expect(projects.list).not.toHaveBeenCalled();
  });
});
