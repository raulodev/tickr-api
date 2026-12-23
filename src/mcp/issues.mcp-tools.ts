import { Injectable } from '@nestjs/common';
import { Tool, type McpContext } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import {
  IssueLabel,
  IssuePriority,
  IssueStatus,
} from '../generated/prisma/client.js';
import { ListIssuesQueryDto } from '../issue/dto/list-issues-query.dto.js';
import { IssueService } from '../issue/issue.service.js';
import { userFromContext } from './user-from-context.js';

export const listOpenIssuesSchema = z.object({
  projectId: z
    .uuid()
    .describe(
      'The project id (UUID) inside the current organization, such as "3f1c2a9e-8b1d-4f0a-9c7e-2d6b5a4c3e21"',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of issues to return, from 1 to 100. Defaults to 20'),
});

export const getIssueSchema = z.object({
  issueId: z
    .uuid()
    .describe(
      'The issue id (UUID) inside the current organization, returned by list-open-issues or search-issues',
    ),
});

export const getIssueHistorySchema = z.object({
  issueId: z
    .uuid()
    .describe(
      'The issue id (UUID) inside the current organization, returned by list-open-issues or search-issues',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of events to return, from 1 to 100. Defaults to 20'),
});

export const searchIssuesSchema = z.object({
  q: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe(
      'Search text. Each word must appear in the title or description. A visible key such as "MCP-12" also matches the issue number',
    ),
  projectId: z
    .uuid()
    .optional()
    .describe('Optional project id (UUID) to limit the search to one project'),
  status: z
    .enum(IssueStatus)
    .optional()
    .describe('Optional status filter'),
  priority: z
    .enum(IssuePriority)
    .optional()
    .describe('Optional priority filter'),
  assigneeId: z
    .uuid()
    .optional()
    .describe('Optional user id (UUID) of the assignee'),
  label: z.enum(IssueLabel).optional().describe('Optional label filter'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of issues to return, from 1 to 100. Defaults to 20'),
});

@Injectable()
export class IssuesMcpTools {
  constructor(
    private readonly issues: IssueService,
    private readonly cls: ClsService,
  ) {}

  @Tool({
    name: 'list-open-issues',
    description:
      'List the open issues (status OPEN) of one project in the organization of the access token. ' +
      'Returns each issue key, title, priority, labels, assignee and dates, newest first. ' +
      'Only projects the user can access are visible; another project is reported as not found.',
    inputSchema: listOpenIssuesSchema,
    annotations: { readOnlyHint: true },
  })
  listOpenIssues(
    { projectId, limit }: { projectId: string; limit: number },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);
    const query = {
      page: 1,
      limit,
      projectId,
      status: IssueStatus.OPEN,
    } as ListIssuesQueryDto;

    // Tool calls do not pass through AuthGuard: set the tenant for the scoped database client.
    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.issues.list(user, query);
    });
  }

  @Tool({
    name: 'get-issue',
    description:
      'Read one issue of the organization of the access token, including its description, ' +
      'status, priority, labels, reporter, assignee and dates. ' +
      'An issue of another organization or of a project the user cannot access is reported as not found.',
    inputSchema: getIssueSchema,
    annotations: { readOnlyHint: true },
  })
  getIssue({ issueId }: { issueId: string }, ctx: McpContext) {
    const user = userFromContext(ctx);

    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.issues.findOne(user, issueId);
    });
  }

  @Tool({
    name: 'get-issue-history',
    description:
      'Read the change history of one issue in the organization of the access token, newest first. ' +
      'Returns each event type (CREATED, STATUS_CHANGED, PRIORITY_CHANGED, ASSIGNEE_CHANGED, ' +
      'LABELS_CHANGED), the actor, the old and new values and the date. ' +
      'An issue of another organization or of a project the user cannot access is reported as not found.',
    inputSchema: getIssueHistorySchema,
    annotations: { readOnlyHint: true },
  })
  getIssueHistory(
    { issueId, limit }: { issueId: string; limit: number },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);

    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.issues.history(user, issueId, { page: 1, limit });
    });
  }

  @Tool({
    name: 'search-issues',
    description:
      'Search issues and list the matches, newest first, without their description. ' +
      'Searches the title and description of the issues in the projects the user can access ' +
      'inside the organization of the access token. Optional filters: projectId, status, ' +
      'priority, assigneeId and label.',
    inputSchema: searchIssuesSchema,
    annotations: { readOnlyHint: true },
  })
  searchIssues(
    query: {
      q: string;
      projectId?: string;
      status?: IssueStatus;
      priority?: IssuePriority;
      assigneeId?: string;
      label?: IssueLabel;
      limit: number;
    },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);
    const listQuery = { ...query, page: 1 } as ListIssuesQueryDto;

    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.issues.list(user, listQuery);
    });
  }
}
