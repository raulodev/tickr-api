import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IssuePriority,
  IssueStatus,
  Role,
} from '../../src/generated/prisma/client.js';
import { IssuesMcpTools } from '../../src/mcp/issues.mcp-tools.js';
import { IssueService } from '../../src/issue/issue.service.js';

describe('IssuesMcpTools', () => {
  let tools: IssuesMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const issues = { list: vi.fn(), findOne: vi.fn(), history: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    tools = new IssuesMcpTools(
      issues as unknown as IssueService,
      cls as never,
    );
  });

  it('lists only OPEN issues of the project for the user of the token', async () => {
    const response = { data: [{ key: 'TKR-1' }], meta: { total: 1, page: 1, limit: 20 } };
    issues.list.mockResolvedValue(response);

    const result = await tools.listOpenIssues(
      { projectId: 'project-1', limit: 20 },
      ctx(),
    );

    expect(result).toBe(response);
    expect(issues.list).toHaveBeenCalledWith(user, {
      page: 1,
      limit: 20,
      projectId: 'project-1',
      status: IssueStatus.OPEN,
    });
    expect(cls.run).toHaveBeenCalledTimes(1);
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('sets the tenant inside the CLS context before querying', async () => {
    issues.list.mockImplementation(() => {
      // The scoped client reads tenantId from CLS while the query runs.
      expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
      return Promise.resolve({ data: [], meta: { total: 0, page: 1, limit: 10 } });
    });

    await tools.listOpenIssues({ projectId: 'project-1', limit: 10 }, ctx());

    expect(issues.list).toHaveBeenCalled();
  });

  it('reads one issue for the user of the token', async () => {
    const response = { id: 'issue-1', key: 'TKR-1', description: 'Details' };
    issues.findOne.mockResolvedValue(response);

    const result = await tools.getIssue({ issueId: 'issue-1' }, ctx());

    expect(result).toBe(response);
    expect(issues.findOne).toHaveBeenCalledWith(user, 'issue-1');
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('searches issues with the text and filters of the call', async () => {
    const response = { data: [{ key: 'TKR-1' }], meta: { total: 1, page: 1, limit: 10 } };
    issues.list.mockResolvedValue(response);

    const result = await tools.searchIssues(
      {
        q: 'TKR-1',
        projectId: 'project-1',
        priority: IssuePriority.HIGH,
        limit: 10,
      },
      ctx(),
    );

    expect(result).toBe(response);
    expect(issues.list).toHaveBeenCalledWith(user, {
      q: 'TKR-1',
      projectId: 'project-1',
      priority: IssuePriority.HIGH,
      limit: 10,
      page: 1,
    });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('reads the history of an issue for the user of the token', async () => {
    const response = { data: [{ type: 'CREATED' }], meta: { total: 1, page: 1, limit: 20 } };
    issues.history.mockResolvedValue(response);

    const result = await tools.getIssueHistory({ issueId: 'issue-1', limit: 20 }, ctx());

    expect(result).toBe(response);
    expect(issues.history).toHaveBeenCalledWith(user, 'issue-1', { page: 1, limit: 20 });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('refuses calls without a verified user', () => {
    expect(() =>
      tools.listOpenIssues({ projectId: 'project-1', limit: 20 }, ctx(null)),
    ).toThrow(UnauthorizedException);
    expect(() => tools.getIssue({ issueId: 'issue-1' }, ctx(null))).toThrow(
      UnauthorizedException,
    );
    expect(() => tools.searchIssues({ q: 'test', limit: 20 }, ctx(null))).toThrow(
      UnauthorizedException,
    );
    expect(() =>
      tools.getIssueHistory({ issueId: 'issue-1', limit: 20 }, ctx(null)),
    ).toThrow(UnauthorizedException);
    expect(issues.list).not.toHaveBeenCalled();
    expect(issues.findOne).not.toHaveBeenCalled();
    expect(issues.history).not.toHaveBeenCalled();
  });
});
