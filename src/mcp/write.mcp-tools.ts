import { Injectable } from '@nestjs/common';
import { type McpContext, Tool } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { CommentService } from '../comment/comment.service.js';
import {
  IssueLabel,
  IssuePriority,
  IssueStatus,
} from '../generated/prisma/client.js';
import { IssueService } from '../issue/issue.service.js';
import { ProjectAccessService } from '../project/project-access.service.js';
import { assertMcpWriteRole } from './authorization.js';
import { confirmAction } from './confirmation.js';
import { userFromContext } from './user-from-context.js';

const issueIdField = z
  .uuid()
  .describe(
    'The issue id (UUID) inside the current organization, returned by list-open-issues or search-issues',
  );

const confirmField = z
  .boolean()
  .optional()
  .describe(
    'Set to true only after the user confirms this action in the conversation. ' +
      'Required when the client does not support MCP elicitation; ignored when the server can ask directly',
  );

export const createIssueSchema = z.object({
  projectId: z
    .uuid()
    .describe(
      'The project id (UUID) inside the current organization, returned by list-projects',
    ),
  title: z
    .string()
    .trim()
    .min(3)
    .max(200)
    .describe('Issue title, from 3 to 200 characters'),
  description: z
    .string()
    .max(2_000_000)
    .optional()
    .describe('Optional issue description in markdown'),
  priority: z
    .enum(IssuePriority)
    .optional()
    .describe('Optional priority: LOW, MEDIUM, HIGH or URGENT. Defaults to MEDIUM'),
  labels: z
    .array(z.enum(IssueLabel))
    .max(9)
    .optional()
    .describe('Optional list of labels, at most 9'),
  assigneeId: z
    .uuid()
    .optional()
    .describe('Optional user id (UUID) of the assignee, from list-members'),
  confirm: confirmField,
});

export const addCommentSchema = z.object({
  issueId: issueIdField,
  body: z
    .string()
    .trim()
    .min(1)
    .max(5000)
    .describe('Comment text, from 1 to 5000 characters'),
  confirm: confirmField,
});

export const changeIssueStatusSchema = z.object({
  issueId: issueIdField,
  status: z
    .enum(IssueStatus)
    .describe('New status: OPEN, IN_PROGRESS, TO_VERIFY or DONE'),
  confirm: confirmField,
});

@Injectable()
export class WriteMcpTools {
  constructor(
    private readonly issues: IssueService,
    private readonly comments: CommentService,
    private readonly access: ProjectAccessService,
    private readonly cls: ClsService,
  ) {}

  @Tool({
    name: 'create-issue',
    description:
      'Create an issue in one project of the organization of the access token. ' +
      'The user must confirm the action before the issue is created. ' +
      'If the client does not support MCP elicitation, ask the user to confirm and call again with confirm: true. ' +
      'Administrators can create issues in every project; members only in assigned projects. ' +
      'Returns the created issue, including its key and id.',
    inputSchema: createIssueSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
  })
  createIssue(
    input: {
      projectId: string;
      title: string;
      description?: string;
      priority?: IssuePriority;
      labels?: IssueLabel[];
      assigneeId?: string;
      confirm?: boolean;
    },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);
    assertMcpWriteRole(user);
    const { confirm, ...data } = input;

    return this.cls.run(async () => {
      this.cls.set('tenantId', user.tenantId);
      // Check access before asking the user to confirm a forbidden action.
      await this.access.assertProjectAccess(user, input.projectId);

      const pending = confirmAction(
        ctx,
        `Create issue "${input.title}" in project ${input.projectId}?`,
        confirm,
      );
      if (pending) return pending;

      return this.issues.create(user, data);
    });
  }

  @Tool({
    name: 'add-comment',
    description:
      'Add a comment to an issue of the organization of the access token, as the token author. ' +
      'The user must confirm the action before the comment is created. ' +
      'If the client does not support MCP elicitation, ask the user to confirm and call again with confirm: true. ' +
      'Administrators can comment on issues of every project; members only on assigned projects. ' +
      'Returns the created comment with its author.',
    inputSchema: addCommentSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
  })
  addComment(
    input: { issueId: string; body: string; confirm?: boolean },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);
    assertMcpWriteRole(user);

    return this.cls.run(async () => {
      this.cls.set('tenantId', user.tenantId);
      await this.issues.assertAccess(user, input.issueId);

      const pending = confirmAction(
        ctx,
        `Add this comment to issue ${input.issueId}?\n\n${input.body}`,
        input.confirm,
      );
      if (pending) return pending;

      return this.comments.create(user, input.issueId, { body: input.body });
    });
  }

  @Tool({
    name: 'change-issue-status',
    description:
      'Change the status of one issue in the organization of the access token and record the change in its history. ' +
      'The user must confirm the action before the status changes. ' +
      'If the client does not support MCP elicitation, ask the user to confirm and call again with confirm: true. ' +
      'Administrators can change issues of every project; members only issues of assigned projects. ' +
      'Returns the updated issue.',
    inputSchema: changeIssueStatusSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
  })
  changeIssueStatus(
    input: { issueId: string; status: IssueStatus; confirm?: boolean },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);
    assertMcpWriteRole(user);

    return this.cls.run(async () => {
      this.cls.set('tenantId', user.tenantId);
      await this.issues.assertAccess(user, input.issueId);

      const pending = confirmAction(
        ctx,
        `Change the status of issue ${input.issueId} to ${input.status}?`,
        input.confirm,
      );
      if (pending) return pending;

      return this.issues.update(user, input.issueId, { status: input.status });
    });
  }
}
