import { Injectable } from '@nestjs/common';
import { Tool, type McpContext } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { CommentService } from '../comment/comment.service.js';
import { userFromContext } from './user-from-context.js';

export const listCommentsSchema = z.object({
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
    .describe('Maximum number of comments to return, from 1 to 100. Defaults to 20'),
});

@Injectable()
export class CommentsMcpTools {
  constructor(
    private readonly comments: CommentService,
    private readonly cls: ClsService,
  ) {}

  @Tool({
    name: 'list-comments',
    description:
      'List the comments of one issue in the organization of the access token, newest first. ' +
      'Returns each comment id, body, author (id, name, email) and dates. ' +
      'An issue of another organization or of a project the user cannot access is reported as not found.',
    inputSchema: listCommentsSchema,
    annotations: { readOnlyHint: true },
  })
  listComments(
    { issueId, limit }: { issueId: string; limit: number },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);

    // Tool calls do not pass through AuthGuard: set the tenant for the scoped database client.
    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.comments.list(user, issueId, { page: 1, limit });
    });
  }
}
