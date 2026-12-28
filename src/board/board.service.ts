import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import { IssueStatus, Prisma } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';
import { AddBoardIssueDto } from './dto/add-board-issue.dto.js';
import { type SprintState } from './dto/board-response.dto.js';
import { CreateSprintDto } from './dto/create-sprint.dto.js';
import { MoveBoardIssueDto } from './dto/move-board-issue.dto.js';
import { ProjectAccessService } from '../project/project-access.service.js';

const userSelect = { id: true, name: true, email: true } as const;

// The columns come from the enum, in this order. They are not stored in the database.
const STATUSES: IssueStatus[] = [
  IssueStatus.OPEN,
  IssueStatus.IN_PROGRESS,
  IssueStatus.TO_VERIFY,
  IssueStatus.DONE,
];

// WIP counts only work in progress: OPEN is the queue and DONE has already left.
const ACTIVE_STATUSES: IssueStatus[] = [
  IssueStatus.IN_PROGRESS,
  IssueStatus.TO_VERIFY,
];

const WIP_WARNING = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

const cardSelect = {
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

const sprintSelect = {
  id: true,
  number: true,
  name: true,
  startsAt: true,
  endsAt: true,
  durationWeeks: true,
} as const;

type IssueCardRow = Prisma.IssueGetPayload<{ select: typeof cardSelect }>;
type SprintRow = Prisma.SprintGetPayload<{ select: typeof sprintSelect }>;

const itemInclude = { issue: { select: cardSelect } } as const;
type SprintItemRow = Prisma.SprintItemGetPayload<{
  include: typeof itemInclude;
}>;

const toCard = ({ project, ...issue }: IssueCardRow) => ({
  ...issue,
  key: `${project.key}-${issue.number}`,
});

const isActiveStatus = (status: IssueStatus) =>
  ACTIVE_STATUSES.includes(status);

// The start date is stored at 00:00 UTC of the chosen day.
const startOfDay = (value: Date | string) => {
  const date = new Date(value);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
};

// The state comes from the dates: it never becomes outdated.
const sprintState = (
  sprint: Pick<SprintRow, 'startsAt' | 'endsAt'>,
  now = new Date(),
): SprintState => {
  if (now < sprint.startsAt) return 'PLANNED';
  if (now >= sprint.endsAt) return 'COMPLETED';
  return 'ACTIVE';
};

const toSprint = (sprint: SprintRow, now = new Date()) => ({
  ...sprint,
  state: sprintState(sprint, now),
});

// The sprint that opens by default: today's sprint, else the last one started, else the first.
const pickSprint = <T extends Pick<SprintRow, 'startsAt' | 'endsAt'>>(
  sprints: T[],
  now: Date,
): T | undefined =>
  sprints.find((sprint) => sprintState(sprint, now) === 'ACTIVE') ??
  [...sprints].reverse().find((sprint) => sprint.startsAt <= now) ??
  sprints[0];

@Injectable()
export class BoardService {
  constructor(
    @InjectTenantDb() private db: ScopedPrismaClient,
    private access: ProjectAccessService,
  ) {}

  async getBoard(
    user: AuthUser,
    projectId: string,
    sprintId?: string,
    assigneeId?: string,
  ) {
    const project = await this.getProjectOrFail(user, projectId);
    const board = await this.getOrCreateBoard(user.tenantId, projectId);
    const now = new Date();

    const sprints = await this.db.sprint.findMany({
      where: { boardId: board.id },
      select: sprintSelect,
      orderBy: { number: 'asc' },
    });

    const current =
      sprints.find((sprint) => sprintState(sprint, now) === 'ACTIVE') ?? null;

    // Without a requested sprint, today's sprint opens; if there is none, the last one started.
    const selected = sprintId
      ? sprints.find((sprint) => sprint.id === sprintId)
      : pickSprint(sprints, now);

    if (sprintId && !selected) {
      throw new NotFoundException(t('board.SPRINT_NOT_FOUND'));
    }

    const items: SprintItemRow[] = selected
      ? await this.db.sprintItem.findMany({
          where: { sprintId: selected.id },
          include: itemInclude,
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        })
      : [];

    // The assignee filter is only for the view: WIP measures the whole sprint.
    const visible = assigneeId
      ? items.filter((item) => item.issue.assigneeId === assigneeId)
      : items;

    const columns = STATUSES.map((status) => {
      const cards = visible
        .filter((item) => item.issue.status === status)
        .map((item) => ({ ...toCard(item.issue), position: item.position }));

      return { status, count: cards.length, cards };
    });

    const wip = items.filter((item) => isActiveStatus(item.issue.status)).length;

    return {
      project,
      boardId: board.id,
      wipLimit: board.wipLimit,
      sprint: selected ? toSprint(selected, now) : null,
      sprints: sprints.map((sprint) => toSprint(sprint, now)),
      currentSprintId: current?.id ?? null,
      columns,
      wip: {
        count: wip,
        limit: board.wipLimit,
        nearLimit: wip >= WIP_WARNING,
        atLimit: wip >= board.wipLimit,
      },
      totalCards: visible.length,
      backlog: await this.listBacklog(projectId, selected?.id),
    };
  }

  // One board per project: projects without a board get one here.
  async listBoards(user: AuthUser) {
    const allowed = await this.access.accessibleProjectIds(user);
    const projects = await this.db.project.findMany({
      where: {
        // Archived projects are hidden from the default views.
        archivedAt: null,
        ...(allowed === null ? {} : { id: { in: allowed } }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        key: true,
        board: {
          select: {
            id: true,
            sprints: {
              select: {
                ...sprintSelect,
                _count: { select: { items: true } },
              },
              orderBy: { number: 'asc' },
            },
          },
        },
      },
    });

    const now = new Date();
    return Promise.all(
      projects.map(async (project) => {
        const board =
          project.board ??
          (await this.getOrCreateBoard(user.tenantId, project.id));
        const summary = {
          id: board.id,
          project: { id: project.id, name: project.name, key: project.key },
        };
        const selected = pickSprint(project.board?.sprints ?? [], now);
        if (!selected) {
          return { ...summary, sprint: null, totalCards: 0 };
        }
        const { _count, ...sprint } = selected;
        return {
          ...summary,
          sprint: toSprint(sprint, now),
          totalCards: _count.items,
        };
      }),
    );
  }

  async createSprint(
    user: AuthUser,
    projectId: string,
    dto: CreateSprintDto,
  ) {
    const { board } = await this.requireBoard(user, projectId);
    const now = new Date();

    try {
      await this.db.$transaction(async (tx) => {
        const last = await tx.sprint.findFirst({
          where: { boardId: board.id },
          orderBy: { number: 'desc' },
          include: {
            items: {
              include: { issue: { select: { status: true } } },
              orderBy: [{ position: 'asc' }, { id: 'asc' }],
            },
          },
        });

        const number = (last?.number ?? 0) + 1;
        const startsAt = dto.startsAt
          ? startOfDay(dto.startsAt)
          : last
            ? new Date(
                Math.max(last.endsAt.getTime(), startOfDay(now).getTime()),
              )
            : startOfDay(now);
        const endsAt = new Date(startsAt.getTime() + dto.durationWeeks * WEEK_MS);

        const overlap = await tx.sprint.findFirst({
          where: {
            boardId: board.id,
            startsAt: { lt: endsAt },
            endsAt: { gt: startsAt },
          },
          select: { id: true },
        });
        if (overlap) {
          throw new ConflictException(t('board.SPRINT_OVERLAP'));
        }

        const sprint = await tx.sprint.create({
          data: {
            tenantId: user.tenantId,
            boardId: board.id,
            number,
            name: `Sprint ${number}`,
            startsAt,
            endsAt,
            durationWeeks: dto.durationWeeks,
          },
        });

        if (dto.carryOver !== false && last) {
          const counts: Partial<Record<IssueStatus, number>> = {};
          const data = last.items
            .filter((item) => item.issue.status !== IssueStatus.DONE)
            .map((item) => {
              const status = item.issue.status;
              const position = counts[status] ?? 0;
              counts[status] = position + 1;
              return {
                tenantId: user.tenantId,
                sprintId: sprint.id,
                issueId: item.issueId,
                position,
              };
            });

          if (data.length > 0) {
            await tx.sprintItem.createMany({ data });
          }
        }
      });
    } catch (e) {
      // Two creations with the same date at once: the unique index decides
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(t('board.SPRINT_OVERLAP'));
      }
      throw e;
    }

    return this.getBoard(user, projectId);
  }

  async addIssue(user: AuthUser, projectId: string, dto: AddBoardIssueDto) {
    const { sprint } = await this.requireEditableSprint(
      user,
      projectId,
      dto.sprintId,
    );

    const issue = await this.db.issue.findFirst({
      where: { id: dto.issueId, projectId },
      select: { id: true, status: true },
    });
    if (!issue) throw new NotFoundException(t('board.ISSUE_NOT_FOUND'));

    const existing = await this.db.sprintItem.findUnique({
      where: {
        sprintId_issueId: { sprintId: sprint.id, issueId: issue.id },
      },
      select: { id: true },
    });
    if (existing) throw new ConflictException(t('board.ISSUE_IN_SPRINT'));

    const position = await this.db.sprintItem.count({
      where: { sprintId: sprint.id, issue: { status: issue.status } },
    });

    await this.db.sprintItem.create({
      data: {
        tenantId: user.tenantId,
        sprintId: sprint.id,
        issueId: issue.id,
        position,
      },
    });

    return this.getBoard(user, projectId, sprint.id);
  }

  async removeIssue(
    user: AuthUser,
    projectId: string,
    sprintId: string,
    issueId: string,
  ) {
    const { sprint } = await this.requireEditableSprint(
      user,
      projectId,
      sprintId,
    );

    const item = await this.db.sprintItem.findUnique({
      where: { sprintId_issueId: { sprintId: sprint.id, issueId } },
      include: { issue: { select: { status: true } } },
    });
    if (!item) throw new NotFoundException(t('board.ISSUE_NOT_IN_SPRINT'));

    await this.db.$transaction(async (tx) => {
      await tx.sprintItem.delete({ where: { id: item.id } });

      const rest = await tx.sprintItem.findMany({
        where: { sprintId: sprint.id, issue: { status: item.issue.status } },
        select: { id: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      await this.renumber(tx, rest);
    });

    return this.getBoard(user, projectId, sprint.id);
  }

  async moveIssue(
    user: AuthUser,
    projectId: string,
    issueId: string,
    dto: MoveBoardIssueDto,
  ) {
    const { board, sprint } = await this.requireEditableSprint(
      user,
      projectId,
      dto.sprintId,
    );

    const item = await this.db.sprintItem.findUnique({
      where: { sprintId_issueId: { sprintId: sprint.id, issueId } },
      include: { issue: { select: { status: true } } },
    });
    if (!item) throw new NotFoundException(t('board.ISSUE_NOT_IN_SPRINT'));

    const from = item.issue.status;
    const to = dto.status;
    const changed = from !== to;

    // The WIP limit is only checked when entering an active column
    if (changed && isActiveStatus(to) && !isActiveStatus(from)) {
      const wip = await this.db.sprintItem.count({
        where: {
          sprintId: sprint.id,
          issue: { status: { in: ACTIVE_STATUSES } },
        },
      });
      if (wip >= board.wipLimit) {
        throw new UnprocessableEntityException(
          t('board.WIP_LIMIT_REACHED', { limit: board.wipLimit }),
        );
      }
    }

    await this.db.$transaction(async (tx) => {
      if (changed) {
        await tx.issue.update({
          where: { id: issueId },
          data: { status: to },
        });
      }

      const target = await tx.sprintItem.findMany({
        where: { sprintId: sprint.id, issue: { status: to } },
        select: { id: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });

      const ids = target
        .map((row) => row.id)
        .filter((id) => id !== item.id);
      const index = Math.min(dto.position, ids.length);
      ids.splice(index, 0, item.id);
      await this.renumber(tx, ids.map((id) => ({ id })));

      if (changed) {
        // Closes the gap that the card leaves in its previous column
        const source = await tx.sprintItem.findMany({
          where: { sprintId: sprint.id, issue: { status: from } },
          select: { id: true },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        });
        await this.renumber(tx, source);

        await tx.issueEvent.create({
          data: {
            tenantId: user.tenantId,
            issueId,
            actorId: user.sub,
            type: 'STATUS_CHANGED',
            oldValue: from,
            newValue: to,
          },
        });
      }
    });

    return this.getBoard(user, projectId, sprint.id);
  }

  private async renumber(
    tx: {
      sprintItem: {
        update: (args: {
          where: { id: string };
          data: { position: number };
        }) => Promise<unknown>;
      };
    },
    rows: { id: string }[],
  ) {
    await Promise.all(
      rows.map((row, position) =>
        tx.sprintItem.update({
          where: { id: row.id },
          data: { position },
        }),
      ),
    );
  }

  private async listBacklog(projectId: string, sprintId?: string) {
    const issues = await this.db.issue.findMany({
      where: {
        projectId,
        status: { not: IssueStatus.DONE },
        ...(sprintId ? { sprintItems: { none: { sprintId } } } : {}),
      },
      select: cardSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 100,
    });
    return issues.map((issue) => toCard(issue));
  }

  private async getProjectOrFail(user: AuthUser, projectId: string) {
    const project = await this.db.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, key: true },
    });
    if (!project) throw new NotFoundException(t('project.NOT_FOUND'));
    await this.access.assertProjectAccess(user, projectId);
    return project;
  }

  private async getOrCreateBoard(tenantId: string, projectId: string) {
    try {
      return await this.db.agileBoard.upsert({
        where: { projectId },
        create: { tenantId, projectId },
        update: {},
        select: { id: true, wipLimit: true },
      });
    } catch (e) {
      // Two first loads at once: the unique constraint decides and the row is read
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const board = await this.db.agileBoard.findUnique({
          where: { projectId },
          select: { id: true, wipLimit: true },
        });
        if (board) return board;
      }
      throw e;
    }
  }

  private async requireBoard(user: AuthUser, projectId: string) {
    await this.getProjectOrFail(user, projectId);
    const board = await this.getOrCreateBoard(user.tenantId, projectId);
    return { board };
  }

  // A sprint that already ended is read-only.
  private async requireEditableSprint(
    user: AuthUser,
    projectId: string,
    sprintId: string,
  ) {
    const { board } = await this.requireBoard(user, projectId);
    const sprint = await this.db.sprint.findFirst({
      where: { id: sprintId, boardId: board.id },
      select: { ...sprintSelect, id: true },
    });
    if (!sprint) throw new NotFoundException(t('board.SPRINT_NOT_FOUND'));
    if (sprint.endsAt <= new Date()) {
      throw new BadRequestException(t('board.SPRINT_CLOSED'));
    }
    return { board, sprint };
  }
}
