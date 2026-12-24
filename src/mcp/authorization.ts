import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { Role } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';

/** Roles allowed to call MCP write tools. Add new roles here explicitly. */
const MCP_WRITE_ROLES: ReadonlySet<Role> = new Set([Role.ADMIN, Role.MEMBER]);

/**
 * Default-deny role check for MCP write tools. Project-level access (all
 * projects for ADMIN, assigned projects for MEMBER) is checked separately.
 */
export function assertMcpWriteRole(user: AuthUser) {
  if (!MCP_WRITE_ROLES.has(user.role)) {
    throw new ForbiddenException(t('auth.FORBIDDEN'));
  }
}
