import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import {
  IssueStatus,
  Prisma,
  SprintStatus,
} from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';
import { AddBoardIssueDto } from './dto/add-board-issue.dto.js';
import { MoveBoardIssueDto } from './dto/move-board-issue.dto.js';
import { StartSprintDto } from './dto/start-sprint.dto.js';

const userSelect = { id: true, name: true, email: true } as const;

// Las columnas salen del enum, en este orden. No se guardan en la base.
const STATUSES: IssueStatus[] = [
  IssueStatus.OPEN,
  IssueStatus.IN_PROGRESS,
  IssueStatus.TO_VERIFY,
  IssueStatus.DONE,
];

// El WIP cuenta solo el trabajo en curso: OPEN es la cola y DONE ya salió.
const ACTIVE_STATUSES: IssueStatus[] = [
  IssueStatus.IN_PROGRESS,
  IssueStatus.TO_VERIFY,
];

const WIP_WARNING = 8;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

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

type IssueCardRow = Prisma.IssueGetPayload<{ select: typeof cardSelect }>;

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

@Injectable()
export class BoardService {
  constructor(@InjectTenantDb() private db: ScopedPrismaClient) {}

  async getBoard(user: AuthUser, projectId: string) {
    const project = await this.getProjectOrFail(projectId);
    const board = await this.getOrCreateBoard(user.tenantId, projectId);
    const sprint = await this.findActiveSprint(board.id);

    const items: SprintItemRow[] = sprint
      ? await this.db.sprintItem.findMany({
          where: { sprintId: sprint.id },
          include: itemInclude,
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        })
      : [];

    const columns = STATUSES.map((status) => {
      const cards = items
        .filter((item) => item.issue.status === status)
        .map((item) => ({ ...toCard(item.issue), position: item.position }));

      return { status, count: cards.length, cards };
    });

    const wip = columns
      .filter((column) => isActiveStatus(column.status))
      .reduce((total, column) => total + column.count, 0);

    return {
      project,
      boardId: board.id,
      wipLimit: board.wipLimit,
      sprint: sprint
        ? {
            id: sprint.id,
            number: sprint.number,
            name: sprint.name,
            startsAt: sprint.startsAt,
            endsAt: sprint.endsAt,
            durationWeeks: sprint.durationWeeks,
            status: sprint.status,
          }
        : null,
      columns,
      wip: {
        count: wip,
        limit: board.wipLimit,
        nearLimit: wip >= WIP_WARNING,
        atLimit: wip >= board.wipLimit,
      },
      totalCards: items.length,
      backlog: await this.listBacklog(projectId, sprint?.id),
    };
  }

  async startSprint(user: AuthUser, projectId: string, dto: StartSprintDto) {
    const { board } = await this.getActiveSprintContext(user, projectId);
    const carryOver = dto.carryOver ?? true;

    try {
      await this.db.$transaction(async (tx) => {
        const current = await tx.sprint.findFirst({
          where: { boardId: board.id, status: SprintStatus.ACTIVE },
          include: {
            items: {
              include: { issue: { select: { status: true } } },
              orderBy: [{ position: 'asc' }, { id: 'asc' }],
            },
          },
        });

        if (current) {
          await tx.sprint.update({
            where: { id: current.id },
            data: { status: SprintStatus.COMPLETED },
          });
        }

        const last = await tx.sprint.findFirst({
          where: { boardId: board.id },
          orderBy: { number: 'desc' },
          select: { number: true },
        });
        const number = (last?.number ?? 0) + 1;
        const startsAt = new Date();

        const sprint = await tx.sprint.create({
          data: {
            tenantId: user.tenantId,
            boardId: board.id,
            number,
            name: `Sprint ${number}`,
            startsAt,
            endsAt: new Date(
              startsAt.getTime() + dto.durationWeeks * WEEK_MS,
            ),
            durationWeeks: dto.durationWeeks,
          },
        });

        if (carryOver && current) {
          const counts: Partial<Record<IssueStatus, number>> = {};
          const data = current.items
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
      // El índice único parcial impide dos sprints activos a la vez
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(t('board.SPRINT_ACTIVE_EXISTS'));
      }
      throw e;
    }

    return this.getBoard(user, projectId);
  }

  async addIssue(user: AuthUser, projectId: string, dto: AddBoardIssueDto) {
    const { sprint } = await this.requireActiveSprint(user, projectId);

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
    if (existing)
      throw new ConflictException(t('board.ISSUE_IN_SPRINT'));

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

    return this.getBoard(user, projectId);
  }

  async removeIssue(user: AuthUser, projectId: string, issueId: string) {
    const { sprint } = await this.requireActiveSprint(user, projectId);

    const item = await this.db.sprintItem.findUnique({
      where: { sprintId_issueId: { sprintId: sprint.id, issueId } },
      include: { issue: { select: { status: true } } },
    });
    if (!item)
      throw new NotFoundException(t('board.ISSUE_NOT_IN_SPRINT'));

    await this.db.$transaction(async (tx) => {
      await tx.sprintItem.delete({ where: { id: item.id } });

      const rest = await tx.sprintItem.findMany({
        where: { sprintId: sprint.id, issue: { status: item.issue.status } },
        select: { id: true },
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
      });
      await this.renumber(tx, rest);
    });

    return this.getBoard(user, projectId);
  }

  async moveIssue(
    user: AuthUser,
    projectId: string,
    issueId: string,
    dto: MoveBoardIssueDto,
  ) {
    const { board, sprint } = await this.requireActiveSprint(
      user,
      projectId,
    );

    const item = await this.db.sprintItem.findUnique({
      where: { sprintId_issueId: { sprintId: sprint.id, issueId } },
      include: { issue: { select: { status: true } } },
    });
    if (!item)
      throw new NotFoundException(t('board.ISSUE_NOT_IN_SPRINT'));

    const from = item.issue.status;
    const to = dto.status;
    const changed = from !== to;

    // El tope WIP solo se revisa al entrar a una columna activa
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
        // Cierra el hueco que deja la tarjeta en su columna anterior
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

    return this.getBoard(user, projectId);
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

  private async getProjectOrFail(projectId: string) {
    const project = await this.db.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, key: true },
    });
    if (!project) throw new NotFoundException(t('project.NOT_FOUND'));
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
      // Dos primeras cargas a la vez: la restricción única decide y se lee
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

  private async findActiveSprint(boardId: string) {
    return this.db.sprint.findFirst({
      where: { boardId, status: SprintStatus.ACTIVE },
      orderBy: { number: 'desc' },
    });
  }

  private async getActiveSprintContext(
    user: AuthUser,
    projectId: string,
  ) {
    await this.getProjectOrFail(projectId);
    const board = await this.getOrCreateBoard(user.tenantId, projectId);
    return { board };
  }

  private async requireActiveSprint(user: AuthUser, projectId: string) {
    const { board } = await this.getActiveSprintContext(user, projectId);
    const sprint = await this.findActiveSprint(board.id);
    if (!sprint) {
      throw new BadRequestException(t('board.SPRINT_NOT_FOUND'));
    }
    return { board, sprint };
  }
}
