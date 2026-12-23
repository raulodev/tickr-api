import { Injectable } from '@nestjs/common';
import { Tool, type McpContext } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { ProjectService } from '../project/project.service.js';
import { userFromContext } from './user-from-context.js';

export const listProjectsSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of projects to return, from 1 to 100. Defaults to 20'),
});

@Injectable()
export class ProjectsMcpTools {
  constructor(
    private readonly projects: ProjectService,
    private readonly cls: ClsService,
  ) {}

  @Tool({
    name: 'list-projects',
    description:
      'List the projects of the organization of the access token that the user can access. ' +
      'Returns each project id (UUID), key, name and dates, newest first. ' +
      'Call this tool before list-open-issues to find the projectId.',
    inputSchema: listProjectsSchema,
    annotations: { readOnlyHint: true },
  })
  listProjects({ limit }: { limit: number }, ctx: McpContext) {
    const user = userFromContext(ctx);

    // Tool calls do not pass through AuthGuard: set the tenant for the scoped database client.
    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.projects.list(user, { page: 1, limit });
    });
  }
}
