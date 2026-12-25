import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentService } from '../../src/comment/comment.service.js';
import {
  IssuePriority,
  IssueStatus,
  Role,
} from '../../src/generated/prisma/client.js';
import { IssueService } from '../../src/issue/issue.service.js';
import { WriteMcpTools } from '../../src/mcp/write.mcp-tools.js';
import { ProjectAccessService } from '../../src/project/project-access.service.js';

describe('WriteMcpTools', () => {
  let tools: WriteMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const issues = { create: vi.fn(), update: vi.fn(), assertAccess: vi.fn() };
  const comments = { create: vi.fn() };
  const access = { assertProjectAccess: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (
    authUser: unknown = user,
    inputResponses?: Record<string, unknown>,
    capabilities: Record<string, unknown> | undefined = { elicitation: {} },
  ) =>
    ({
      authInfo: { extra: { user: authUser } },
      server: {
        mcpReq: {
          inputResponses,
          envelope:
            capabilities === undefined
              ? undefined
              : { [CLIENT_CAPABILITIES_META_KEY]: capabilities },
        },
      },
    }) as unknown as McpContext;

  const accepted = {
    confirm: { action: 'accept', content: { confirm: true } },
  };
  const declined = { confirm: { action: 'decline' } };

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    tools = new WriteMcpTools(
      issues as unknown as IssueService,
      comments as unknown as CommentService,
      access as unknown as ProjectAccessService,
      cls as never,
    );
  });

  it('asks for confirmation before creating an issue', async () => {
    const result = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue' },
      ctx(),
    );

    expect(result).toMatchObject({
      resultType: 'input_required',
      inputRequests: {
        confirm: { method: 'elicitation/create' },
      },
    });
    expect(access.assertProjectAccess).toHaveBeenCalledWith(user, 'project-1');
    expect(issues.create).not.toHaveBeenCalled();
  });

  it('creates the issue after confirmation', async () => {
    const created = { id: 'issue-1', key: 'TKR-4' };
    issues.create.mockResolvedValue(created);

    const result = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue', priority: IssuePriority.HIGH },
      ctx(user, accepted),
    );

    expect(result).toBe(created);
    expect(issues.create).toHaveBeenCalledWith(user, {
      projectId: 'project-1',
      title: 'New issue',
      priority: IssuePriority.HIGH,
    });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('does not create the issue when the user declines', async () => {
    const result = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue' },
      ctx(user, declined),
    );

    expect(result).toMatchObject({ isError: true });
    expect(issues.create).not.toHaveBeenCalled();
  });

  it('does not create the issue when confirm is false', async () => {
    const result = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue' },
      ctx(user, { confirm: { action: 'accept', content: { confirm: false } } }),
    );

    expect(result).toMatchObject({ isError: true });
    expect(issues.create).not.toHaveBeenCalled();
  });

  it('requires confirm: true when the client does not support elicitation', async () => {
    const pending = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue' },
      ctx(user, undefined, {}),
    );
    expect(pending).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining('confirm to true') }],
    });
    expect(issues.create).not.toHaveBeenCalled();

    const notConfirmed = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue', confirm: false },
      ctx(user, undefined, {}),
    );
    expect(notConfirmed).toMatchObject({ isError: true });
    expect(issues.create).not.toHaveBeenCalled();

    const created = { id: 'issue-1', key: 'TKR-4' };
    issues.create.mockResolvedValue(created);
    const result = await tools.createIssue(
      { projectId: 'project-1', title: 'New issue', confirm: true },
      ctx(user, undefined, {}),
    );
    expect(result).toBe(created);
    expect(issues.create).toHaveBeenCalledWith(user, {
      projectId: 'project-1',
      title: 'New issue',
    });
  });

  it('requires confirm: true for comments and status changes without elicitation', async () => {
    const commentPending = await tools.addComment(
      { issueId: 'issue-1', body: 'Looks good' },
      ctx(user, undefined, {}),
    );
    expect(commentPending).toMatchObject({ isError: true });
    const statusPending = await tools.changeIssueStatus(
      { issueId: 'issue-1', status: IssueStatus.DONE },
      ctx(user, undefined, { elicitation: { url: {} } }),
    );
    expect(statusPending).toMatchObject({ isError: true });
    expect(comments.create).not.toHaveBeenCalled();
    expect(issues.update).not.toHaveBeenCalled();

    comments.create.mockResolvedValue({ id: 'comment-1' });
    issues.update.mockResolvedValue({ id: 'issue-1', status: IssueStatus.DONE });
    await tools.addComment(
      { issueId: 'issue-1', body: 'Looks good', confirm: true },
      ctx(user, undefined, {}),
    );
    await tools.changeIssueStatus(
      { issueId: 'issue-1', status: IssueStatus.DONE, confirm: true },
      ctx(user, undefined, {}),
    );
    expect(comments.create).toHaveBeenCalledWith(user, 'issue-1', {
      body: 'Looks good',
    });
    expect(issues.update).toHaveBeenCalledWith(user, 'issue-1', {
      status: IssueStatus.DONE,
    });
  });

  it('checks project access before asking for confirmation', async () => {
    access.assertProjectAccess.mockRejectedValue(new NotFoundException());

    await expect(
      tools.createIssue({ projectId: 'project-1', title: 'New issue' }, ctx()),
    ).rejects.toThrow(NotFoundException);
    expect(issues.create).not.toHaveBeenCalled();
  });

  it('asks for confirmation before adding a comment', async () => {
    const result = await tools.addComment(
      { issueId: 'issue-1', body: 'Looks good' },
      ctx(),
    );

    expect(result).toMatchObject({
      resultType: 'input_required',
      inputRequests: { confirm: { method: 'elicitation/create' } },
    });
    expect(issues.assertAccess).toHaveBeenCalledWith(user, 'issue-1');
    expect(comments.create).not.toHaveBeenCalled();
  });

  it('adds the comment as the token user after confirmation', async () => {
    const created = { id: 'comment-1', body: 'Looks good' };
    comments.create.mockResolvedValue(created);

    const result = await tools.addComment(
      { issueId: 'issue-1', body: 'Looks good' },
      ctx(user, accepted),
    );

    expect(result).toBe(created);
    expect(comments.create).toHaveBeenCalledWith(user, 'issue-1', {
      body: 'Looks good',
    });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('does not add the comment when the user declines', async () => {
    const result = await tools.addComment(
      { issueId: 'issue-1', body: 'Looks good' },
      ctx(user, declined),
    );

    expect(result).toMatchObject({ isError: true });
    expect(comments.create).not.toHaveBeenCalled();
  });

  it('asks for confirmation before changing the status', async () => {
    const result = await tools.changeIssueStatus(
      { issueId: 'issue-1', status: IssueStatus.DONE },
      ctx(),
    );

    expect(result).toMatchObject({
      resultType: 'input_required',
      inputRequests: { confirm: { method: 'elicitation/create' } },
    });
    expect(issues.assertAccess).toHaveBeenCalledWith(user, 'issue-1');
    expect(issues.update).not.toHaveBeenCalled();
  });

  it('changes the status after confirmation', async () => {
    const updated = { id: 'issue-1', status: IssueStatus.DONE };
    issues.update.mockResolvedValue(updated);

    const result = await tools.changeIssueStatus(
      { issueId: 'issue-1', status: IssueStatus.DONE },
      ctx(user, accepted),
    );

    expect(result).toBe(updated);
    expect(issues.update).toHaveBeenCalledWith(user, 'issue-1', {
      status: IssueStatus.DONE,
    });
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('does not change the status when the user declines', async () => {
    const result = await tools.changeIssueStatus(
      { issueId: 'issue-1', status: IssueStatus.DONE },
      ctx(user, declined),
    );

    expect(result).toMatchObject({ isError: true });
    expect(issues.update).not.toHaveBeenCalled();
  });

  it('refuses calls without a verified user', () => {
    expect(() =>
      tools.createIssue(
        { projectId: 'project-1', title: 'New issue' },
        ctx(null),
      ),
    ).toThrow(UnauthorizedException);
    expect(() =>
      tools.addComment({ issueId: 'issue-1', body: 'Hi' }, ctx(null)),
    ).toThrow(UnauthorizedException);
    expect(() =>
      tools.changeIssueStatus(
        { issueId: 'issue-1', status: IssueStatus.DONE },
        ctx(null),
      ),
    ).toThrow(UnauthorizedException);
    expect(issues.create).not.toHaveBeenCalled();
    expect(comments.create).not.toHaveBeenCalled();
    expect(issues.update).not.toHaveBeenCalled();
  });

  it('denies roles without write permission before any query', () => {
    const viewer = { ...user, role: 'VIEWER' as Role };

    expect(() =>
      tools.createIssue(
        { projectId: 'project-1', title: 'New issue' },
        ctx(viewer),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      tools.addComment({ issueId: 'issue-1', body: 'Hi' }, ctx(viewer)),
    ).toThrow(ForbiddenException);
    expect(() =>
      tools.changeIssueStatus(
        { issueId: 'issue-1', status: IssueStatus.DONE },
        ctx(viewer),
      ),
    ).toThrow(ForbiddenException);
    expect(access.assertProjectAccess).not.toHaveBeenCalled();
    expect(issues.assertAccess).not.toHaveBeenCalled();
  });
});
