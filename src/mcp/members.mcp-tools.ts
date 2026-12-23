import { Injectable } from '@nestjs/common';
import { Tool, type McpContext } from '@nestjs/mcp';
import * as z from 'zod';
import { TenantService } from '../tenant/tenant.service.js';
import { userFromContext } from './user-from-context.js';

export const listMembersSchema = z.object({});

@Injectable()
export class MembersMcpTools {
  constructor(private readonly tenants: TenantService) {}

  @Tool({
    name: 'list-members',
    description:
      'List the members of the organization of the access token. ' +
      'Returns each member userId (UUID), name, email and role (ADMIN or MEMBER), oldest first. ' +
      'Use the userId to filter issues or metrics by assignee.',
    inputSchema: listMembersSchema,
    annotations: { readOnlyHint: true },
  })
  listMembers(_input: Record<string, never>, ctx: McpContext) {
    const user = userFromContext(ctx);
    return this.tenants.listMembers(user.tenantId);
  }
}
