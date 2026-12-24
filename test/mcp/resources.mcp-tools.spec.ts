import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { ResourcesMcpTools } from '../../src/mcp/resources.mcp-tools.js';
import { ProjectService } from '../../src/project/project.service.js';

const projectId = '3f1c2a9e-8b1d-4f0a-9c7e-2d6b5a4c3e21';

describe('ResourcesMcpTools', () => {
  let resources: ResourcesMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const projects = { findOne: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    resources = new ResourcesMcpTools(
      projects as unknown as ProjectService,
      cls as never,
    );
  });

  it('reads the project for the user of the token', async () => {
    const project = { id: projectId, key: 'MCP', name: 'MCP Project' };
    projects.findOne.mockResolvedValue(project);

    const result = await resources.project({ id: projectId }, ctx());

    expect(result).toBe(project);
    expect(projects.findOne).toHaveBeenCalledWith(user, projectId);
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('reports an invalid project id as not found without querying', () => {
    expect(() => resources.project({ id: 'not-a-uuid' }, ctx())).toThrow(
      NotFoundException,
    );
    expect(projects.findOne).not.toHaveBeenCalled();
  });

  it('refuses a call without a verified user', () => {
    expect(() => resources.project({ id: projectId }, ctx(null))).toThrow(
      UnauthorizedException,
    );
    expect(projects.findOne).not.toHaveBeenCalled();
  });
});
