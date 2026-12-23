import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { SubtasksMcpTools } from '../../src/mcp/subtasks.mcp-tools.js';
import { SubtaskService } from '../../src/subtask/subtask.service.js';

describe('SubtasksMcpTools', () => {
  let tools: SubtasksMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };

  const subtasks = { list: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    tools = new SubtasksMcpTools(
      subtasks as unknown as SubtaskService,
      cls as never,
    );
  });

  it('lists the subtasks of the issue for the user of the token', async () => {
    const response = [{ id: 'subtask-1', content: 'Do it', completed: false }];
    subtasks.list.mockResolvedValue(response);

    const result = await tools.listSubtasks({ issueId: 'issue-1' }, ctx());

    expect(result).toBe(response);
    expect(subtasks.list).toHaveBeenCalledWith(user, 'issue-1');
    expect(cls.run).toHaveBeenCalledTimes(1);
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('refuses a call without a verified user', () => {
    expect(() => tools.listSubtasks({ issueId: 'issue-1' }, ctx(null))).toThrow(
      UnauthorizedException,
    );
    expect(subtasks.list).not.toHaveBeenCalled();
  });
});
