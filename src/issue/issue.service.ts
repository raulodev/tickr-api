import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import { Prisma } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';
import { CreateIssueDto } from './dto/create-issue.dto.js';
import { ListIssuesQueryDto } from './dto/list-issues-query.dto.js';
import { UpdateIssueDto } from './dto/update-issue.dto.js';
import { buildSearchFilter } from './issue-search.js';
import { PaginationQueryDto } from '../common/pagination-query.dto.js';
import { diffIssue } from './issue-history.js';
import { ProjectAccessService } from '../project/project-access.service.js';

const userSelect = { id: true, name: true, email: true } as const;

const include = {
  project: { select: { key: true } },
  reporter: { select: userSelect },
  assignee: { select: userSelect },
} as const;

// The list does not include the description: it can hold base64 images and is very heavy.
const listSelect = {
  id: true,
  tenantId: true,
  projectId: true,
  number: true,
  title: true,
  status: true,
  priority: true,
  labels: true,
  reporterId: true,
  assigneeId: true,
  createdAt: true,
  updatedAt: true,
  project: { select: { key: true } },
  reporter: { select: userSelect },
  assignee: { select: userSelect },
} as const;
type IssueListRow = Prisma.IssueGetPayload<{ select: typeof listSelect }>;

/** Adds the visible key (TKR-12) and hides the internal project object */
const toResponse = <T extends { project: { key: string }; number: number }>({
  project,
  ...issue
}: T) => ({
  ...issue,
  key: `${project.key}-${issue.number}`,
});

@Injectable()
export class IssueService {
  constructor(
    @InjectTenantDb() private db: ScopedPrismaClient,
    private prisma: PrismaService, // Membership has no tenant scoping: query it with an explicit tenantId
    private access: ProjectAccessService,
  ) {}

  async list(user: AuthUser, query: ListIssuesQueryDto) {
    const { page, limit, projectId, status, priority, assigneeId, label, q } =
      query;
    const projectFilter: Prisma.IssueWhereInput = projectId
      ? { projectId }
      : await this.accessibleProjectFilter(user);
    if (projectId) await this.access.assertProjectAccess(user, projectId);
    const where: Prisma.IssueWhereInput = {
      ...projectFilter,
      status,
      priority,
      assigneeId,
      ...(label ? { labels: { has: label } } : {}),
      ...(q ? buildSearchFilter(q) : {}),
    };

    const [issues, total] = await Promise.all([
      this.db.issue.findMany({
        where,
        select: listSelect,
        orderBy: [{ createdAt: 'desc' }, { number: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.issue.count({ where }),
    ]);
    return {
      data: issues.map((row: IssueListRow) => toResponse(row)),
      meta: { total, page, limit },
    };
  }

  async findOne(user: AuthUser, id: string) {
    return toResponse(await this.getOrFail(user, id));
  }

  /** Checks that the issue exists and the user can access its project. */
  async assertAccess(user: AuthUser, id: string) {
    const issue = await this.db.issue.findUnique({
      where: { id },
      select: { projectId: true },
    });
    if (!issue) throw new NotFoundException(t('issue.NOT_FOUND'));
    await this.access.assertProjectAccess(user, issue.projectId);
  }

  async create(user: AuthUser, dto: CreateIssueDto) {
    await this.access.assertProjectAccess(user, dto.projectId);
    if (dto.assigneeId) await this.assertMember(user.tenantId, dto.assigneeId);

    try {
      const issue = await this.db.$transaction(async (tx) => {
        // The UPDATE locks the project row until the commit: numbers are assigned one by one
        const { issueCounter } = await tx.project.update({
          where: { id: dto.projectId },
          data: { issueCounter: { increment: 1 } },
          select: { issueCounter: true },
        });

        const created = await tx.issue.create({
          data: {
            tenantId: user.tenantId,
            projectId: dto.projectId,
            number: issueCounter,
            title: dto.title,
            description: dto.description,
            priority: dto.priority,
            labels: dto.labels,
            assigneeId: dto.assigneeId,
            reporterId: user.sub,
          },
          include,
        });

        await tx.issueEvent.create({
          data: {
            tenantId: user.tenantId,
            issueId: created.id,
            actorId: user.sub,
            type: 'CREATED',
          },
        });

        return created;
      });
      return toResponse(issue);
    } catch (e) {
      // P2025: the project does not exist (or belongs to another organization: the scoped client cannot see it)
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2025'
      ) {
        throw new NotFoundException(t('project.NOT_FOUND'));
      }
      throw e;
    }
  }

  async update(user: AuthUser, id: string, dto: UpdateIssueDto) {
    await this.getOrFail(user, id); // 404 before any other validation
    if (dto.assigneeId) await this.assertMember(user.tenantId, dto.assigneeId);

    try {
      const issue = await this.db.$transaction(async (tx) => {
        // This write locks the row until the commit: concurrent edits apply one at a time
        await tx.issue.update({
          where: { id },
          data: { updatedAt: new Date() },
        });
        // With the lock held, these are the values that are really current
        const current = await tx.issue.findUniqueOrThrow({ where: { id } });

        const updated = await tx.issue.update({
          where: { id },
          data: {
            title: dto.title,
            description: dto.description,
            status: dto.status,
            priority: dto.priority,
            labels: dto.labels,
            assigneeId: dto.assigneeId,
          },
          include,
        });

        const changes = diffIssue(current, dto);
        if (changes.length > 0) {
          await tx.issueEvent.createMany({
            data: changes.map((change) => ({
              tenantId: user.tenantId,
              issueId: id,
              actorId: user.sub,
              ...change,
            })),
          });
        }
        return updated;
      });
      return toResponse(issue);
    } catch (e) {
      // P2025: the issue was deleted while it was being edited
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2025'
      ) {
        throw new NotFoundException(t('issue.NOT_FOUND'));
      }
      throw e;
    }
  }

  async remove(user: AuthUser, id: string) {
    await this.getOrFail(user, id);
    await this.db.issue.delete({ where: { id } });
  }

  async history(user: AuthUser, id: string, { page, limit }: PaginationQueryDto) {
    await this.getOrFail(user, id);
    const where = { issueId: id };

    const [data, total] = await Promise.all([
      this.db.issueEvent.findMany({
        where,
        include: { actor: { select: { id: true, name: true, email: true } } },
        orderBy: { seq: 'desc' }, // from newest to oldest
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.issueEvent.count({ where }),
    ]);
    return { data, meta: { total, page, limit } };
  }

  private async getOrFail(user: AuthUser, id: string) {
    const issue = await this.db.issue.findUnique({ where: { id }, include });
    if (!issue) throw new NotFoundException(t('issue.NOT_FOUND'));
    await this.access.assertProjectAccess(user, issue.projectId);
    return issue;
  }

  private async accessibleProjectFilter(user: AuthUser) {
    const allowed = await this.access.accessibleProjectIds(user);
    return allowed === null ? {} : { projectId: { in: allowed } };
  }

  private async assertMember(tenantId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_tenantId: { userId, tenantId } },
    });
    if (!membership)
      throw new BadRequestException(t('issue.ASSIGNEE_NOT_MEMBER'));
  }
}
