import { Injectable } from '@nestjs/common';
import { Tool, type McpContext } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { SubtaskService } from '../subtask/subtask.service.js';
import { userFromContext } from './user-from-context.js';

export const listSubtasksSchema = z.object({
  issueId: z
    .uuid()
    .describe(
      'The issue id (UUID) inside the current organization, returned by list-open-issues or search-issues',
    ),
});

@Injectable()
export class SubtasksMcpTools {
  constructor(
    private readonly subtasks: SubtaskService,
    private readonly cls: ClsService,
  ) {}

  @Tool({
    name: 'list-subtasks',
    description:
      'List the subtasks of one issue in the organization of the access token, oldest first. ' +
      'Returns each subtask id, content, completed flag and dates. ' +
      'An issue of another organization or of a project the user cannot access is reported as not found.',
    inputSchema: listSubtasksSchema,
    annotations: { readOnlyHint: true },
  })
  listSubtasks({ issueId }: { issueId: string }, ctx: McpContext) {
    const user = userFromContext(ctx);

    // Tool calls do not pass through AuthGuard: set the tenant for the scoped database client.
    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.subtasks.list(user, issueId);
    });
  }
}
