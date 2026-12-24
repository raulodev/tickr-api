import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentService } from '../../src/comment/comment.service.js';
import { IssuePriority, IssueStatus, Role } from '../../src/generated/prisma/client.js';
import { IssueService } from '../../src/issue/issue.service.js';
import { PromptsMcpTools } from '../../src/mcp/prompts.mcp-tools.js';

const issueId = '3f1c2a9e-8b1d-4f0a-9c7e-2d6b5a4c3e21';

describe('PromptsMcpTools', () => {
  let prompts: PromptsMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const issues = { findOne: vi.fn() };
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
    prompts = new PromptsMcpTools(
      issues as unknown as IssueService,
      comments as unknown as CommentService,
      cls as never,
    );
  });

  it('builds the reply prompt with the issue and its comments oldest first', async () => {
    issues.findOne.mockResolvedValue({
      id: issueId,
      key: 'MCP-1',
      title: 'Login fails',
      description: 'Steps to reproduce',
      status: IssueStatus.OPEN,
      priority: IssuePriority.HIGH,
      reporter: { name: 'Admin', email: 'admin@test.com' },
      assignee: null,
    });
    comments.list.mockResolvedValue({
      data: [
        {
          body: 'Second comment',
          author: { name: null, email: 'b@test.com' },
        },
        {
          body: 'First comment',
          author: { name: 'Ana', email: 'ana@test.com' },
        },
      ],
      meta: { total: 2, page: 1, limit: 20 },
    });

    const result = await prompts.draftIssueReply({ issueId }, ctx());

    expect(issues.findOne).toHaveBeenCalledWith(user, issueId);
    expect(comments.list).toHaveBeenCalledWith(user, issueId, {
      page: 1,
      limit: 20,
    });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
    expect(result).toContain('Issue: MCP-1 - Login fails');
    expect(result).toContain('Reporter: Admin <admin@test.com>');
    expect(result).toContain('Assignee: Unassigned');
    expect(result).toContain('Steps to reproduce');
    expect(result.indexOf('First comment')).toBeLessThan(
      result.indexOf('Second comment'),
    );
  });

  it('handles an issue without description or comments', async () => {
    issues.findOne.mockResolvedValue({
      id: issueId,
      key: 'MCP-2',
      title: 'Empty issue',
      description: null,
      status: IssueStatus.OPEN,
      priority: IssuePriority.MEDIUM,
      reporter: { name: 'Admin', email: 'admin@test.com' },
      assignee: { name: 'Ana', email: 'ana@test.com' },
    });
    comments.list.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20 },
    });

    const result = await prompts.draftIssueReply(
      { issueId, instructions: 'Use a friendly tone' },
      ctx(),
    );

    expect(result).toContain('(empty)');
    expect(result).toContain('(none)');
    expect(result).toContain('Extra instructions: Use a friendly tone');
  });

  it('refuses a call without a verified user', () => {
    expect(() => prompts.draftIssueReply({ issueId }, ctx(null))).toThrow(
      UnauthorizedException,
    );
    expect(issues.findOne).not.toHaveBeenCalled();
  });
});
