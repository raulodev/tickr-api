import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentService } from '../../src/comment/comment.service.js';
import { Role } from '../../src/generated/prisma/client.js';
import { CommentsMcpTools } from '../../src/mcp/comments.mcp-tools.js';

describe('CommentsMcpTools', () => {
  let tools: CommentsMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const comments = { list: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    tools = new CommentsMcpTools(
      comments as unknown as CommentService,
      cls as never,
    );
  });

  it('lists the comments of the issue for the user of the token', async () => {
    const response = { data: [{ id: 'comment-1' }], meta: { total: 1, page: 1, limit: 20 } };
    comments.list.mockResolvedValue(response);

    const result = await tools.listComments({ issueId: 'issue-1', limit: 20 }, ctx());

    expect(result).toBe(response);
    expect(comments.list).toHaveBeenCalledWith(user, 'issue-1', { page: 1, limit: 20 });
    expect(cls.run).toHaveBeenCalledTimes(1);
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('refuses a call without a verified user', () => {
    expect(() =>
      tools.listComments({ issueId: 'issue-1', limit: 20 }, ctx(null)),
    ).toThrow(UnauthorizedException);
    expect(comments.list).not.toHaveBeenCalled();
  });
});
