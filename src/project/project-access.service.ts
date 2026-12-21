import { Injectable, NotFoundException } from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import { Role } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';

/**
 * Project-level permissions: administrators can access every project of the
 * organization; members can only access the projects assigned to them.
 */
@Injectable()
export class ProjectAccessService {
  constructor(@InjectTenantDb() private db: ScopedPrismaClient) {}

  /** Assigned project ids for a member, or null when the user can see all projects. */
  async accessibleProjectIds(user: AuthUser): Promise<string[] | null> {
    if (user.role === Role.ADMIN) return null;

    const rows = await this.db.projectMember.findMany({
      where: { userId: user.sub },
      select: { projectId: true },
    });
    return rows.map((row) => row.projectId);
  }

  /** Same as 404 as a missing project: it does not reveal that the project exists. */
  async assertProjectAccess(user: AuthUser, projectId: string) {
    if (user.role === Role.ADMIN) return;

    const access = await this.db.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: user.sub } },
      select: { id: true },
    });
    if (!access) throw new NotFoundException(t('project.NOT_FOUND'));
  }
}
