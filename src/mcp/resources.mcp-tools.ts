import { Injectable, NotFoundException } from '@nestjs/common';
import { type McpContext, ResourceTemplate } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { t } from '../i18n/t.js';
import { ProjectService } from '../project/project.service.js';
import { userFromContext } from './user-from-context.js';

@Injectable()
export class ResourcesMcpTools {
  constructor(
    private readonly projects: ProjectService,
    private readonly cls: ClsService,
  ) {}

  @ResourceTemplate({
    name: 'project',
    uriTemplate: 'tickr://projects/{id}',
    mimeType: 'application/json',
    description:
      'Read one project of the organization of the access token as JSON. ' +
      'The id is the project id (UUID) returned by list-projects. ' +
      'A project of another organization or of a project the user cannot access is reported as not found.',
  })
  project({ id }: { id: string }, ctx: McpContext) {
    const user = userFromContext(ctx);
    if (!z.uuid().safeParse(id).success) {
      throw new NotFoundException(t('project.NOT_FOUND'));
    }

    // Resource calls do not pass through AuthGuard: set the tenant for the scoped database client.
    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.projects.findOne(user, id);
    });
  }
}
