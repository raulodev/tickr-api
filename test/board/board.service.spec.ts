import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardService } from '../../src/board/board.service.js';
import { ProjectAccessService } from '../../src/project/project-access.service.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { Prisma, Role } from '../../src/generated/prisma/client.js';

// The enums must be present because the DTOs use them in @IsEnum when the module loads
vi.mock('../generated/prisma/client', () => {
  class PrismaClientKnownRequestError extends Error {
    code: string;
    constructor(
      message: string,
      opts: { code: string; clientVersion?: string },
    ) {
      super(message);
      this.code = opts.code;
    }
  }
  return {
    Prisma: { PrismaClientKnownRequestError },
    PrismaClient: class {},
    Role: { ADMIN: 'ADMIN', MEMBER: 'MEMBER' },
    IssueStatus: {
      OPEN: 'OPEN',
      IN_PROGRESS: 'IN_PROGRESS',
      TO_VERIFY: 'TO_VERIFY',
      DONE: 'DONE',
    },
    IssuePriority: {
      LOW: 'LOW',
      MEDIUM: 'MEDIUM',
      HIGH: 'HIGH',
      URGENT: 'URGENT',
    },
    IssueLabel: {
      BUG: 'BUG',
      FEATURE: 'FEATURE',
      DOCUMENTATION: 'DOCUMENTATION',
      ENHANCEMENT: 'ENHANCEMENT',
      QUESTION: 'QUESTION',
      DESIGN: 'DESIGN',
      PERFORMANCE: 'PERFORMANCE',
      SECURITY: 'SECURITY',
      CHORE: 'CHORE',
    },
  };
});

describe('BoardService', () => {
  let service: BoardService;

  const tx = {
    sprint: { findFirst: vi.fn(), create: vi.fn() },
    sprintItem: {
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      createMany: vi.fn(),
    },
    issue: { update: vi.fn() },
    issueEvent: { create: vi.fn() },
  };

  const db = {
    project: { findUnique: vi.fn(), findMany: vi.fn() },
    agileBoard: { upsert: vi.fn(), findUnique: vi.fn() },
    sprint: { findFirst: vi.fn(), findMany: vi.fn() },
    sprintItem: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
    },
    issue: { findFirst: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  };

  const access = {
    accessibleProjectIds: vi.fn(),
    assertProjectAccess: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };
  const project = { id: 'project-1', name: 'Tickr', key: 'TKR' };
  const board = { id: 'board-1', wipLimit: 10 };

  const sprintRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'sprint-1',
    number: 1,
    name: 'Sprint 1',
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: new Date('2026-12-15T00:00:00Z'),
    durationWeeks: 2,
    ...overrides,
  });

  const issueRow = (status: string) => ({
    id: 'issue-1',
    tenantId: 'tenant-1',
    projectId: 'project-1',
    number: 12,
    title: 'Bug',
    status,
    priority: 'MEDIUM',
    labels: [],
    reporterId: 'user-1',
    assigneeId: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    project: { key: 'TKR' },
    reporter: { id: 'user-1', name: 'Ana', email: 'ana@example.com' },
    assignee: null,
  });

  const prismaError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('error', {
      code,
      clientVersion: 'test',
    });

  beforeEach(async () => {
    vi.resetAllMocks();
    access.accessibleProjectIds.mockResolvedValue(null);

    db.$transaction.mockImplementation((cb) => cb(tx));
    db.project.findUnique.mockResolvedValue(project);
    db.agileBoard.upsert.mockResolvedValue(board);
    db.sprint.findMany.mockResolvedValue([]);
    db.sprint.findFirst.mockResolvedValue(null);
    db.sprintItem.findMany.mockResolvedValue([]);
    db.issue.findMany.mockResolvedValue([]);

    const module = await Test.createTestingModule({
      providers: [
        BoardService,
        { provide: TENANT_DB, useValue: db },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(BoardService);
  });

  describe('getBoard', () => {
    it('creates the board the first time and returns the columns from the enum', async () => {
      const result = await service.getBoard(user, 'project-1');

      expect(db.agileBoard.upsert).toHaveBeenCalledWith({
        where: { projectId: 'project-1' },
        create: { tenantId: 'tenant-1', projectId: 'project-1' },
        update: {},
        select: { id: true, wipLimit: true },
      });
      expect(result.project).toEqual(project);
      expect(result.sprint).toBeNull();
      expect(result.sprints).toEqual([]);
      expect(result.currentSprintId).toBeNull();
      expect(result.columns.map((column) => column.status)).toEqual([
        'OPEN',
        'IN_PROGRESS',
        'TO_VERIFY',
        'DONE',
      ]);
      expect(result.columns.every((column) => column.cards.length === 0)).toBe(
        true,
      );
      expect(result.wip).toEqual({
        count: 0,
        limit: 10,
        nearLimit: false,
        atLimit: false,
      });
    });

    it('opens the sprint that contains today\'s date', async () => {
      db.sprint.findMany.mockResolvedValue([
        sprintRow({
          id: 'sprint-1',
          number: 1,
          startsAt: new Date('2026-11-01T00:00:00Z'),
          endsAt: new Date('2026-11-15T00:00:00Z'),
        }),
        sprintRow({ id: 'sprint-2', number: 2 }),
        sprintRow({
          id: 'sprint-3',
          number: 3,
          startsAt: new Date('2027-01-01T00:00:00Z'),
          endsAt: new Date('2027-01-15T00:00:00Z'),
        }),
      ]);

      const result = await service.getBoard(user, 'project-1');

      expect(result.sprint?.id).toBe('sprint-2');
      expect(result.currentSprintId).toBe('sprint-2');
      expect(result.sprints).toEqual([
        expect.objectContaining({ id: 'sprint-1', state: 'COMPLETED' }),
        expect.objectContaining({ id: 'sprint-2', state: 'ACTIVE' }),
        expect.objectContaining({ id: 'sprint-3', state: 'PLANNED' }),
      ]);
      expect(db.sprintItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { sprintId: 'sprint-2' } }),
      );
    });

    it('opens the requested sprint even when it is not the current one', async () => {
      const sprints = [
        sprintRow({
          id: 'sprint-1',
          number: 1,
          startsAt: new Date('2026-11-01T00:00:00Z'),
          endsAt: new Date('2026-11-15T00:00:00Z'),
        }),
        sprintRow({ id: 'sprint-2', number: 2 }),
      ];
      db.sprint.findMany.mockResolvedValue(sprints);

      const result = await service.getBoard(user, 'project-1', 'sprint-1');

      expect(result.sprint).toMatchObject({ id: 'sprint-1', state: 'COMPLETED' });
      expect(result.currentSprintId).toBe('sprint-2');
      expect(db.sprintItem.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { sprintId: 'sprint-1' } }),
      );
    });

    it('throws 404 when the requested sprint does not exist', async () => {
      db.sprint.findMany.mockResolvedValue([sprintRow()]);

      await expect(
        service.getBoard(user, 'project-1', 'no-existe'),
      ).rejects.toThrow(NotFoundException);
    });

    it('groups the cards by status with their position and counts only active WIP', async () => {
      db.sprint.findMany.mockResolvedValue([sprintRow({ number: 2 })]);
      db.sprintItem.findMany.mockResolvedValue([
        { position: 0, issue: issueRow('IN_PROGRESS') },
        {
          position: 1,
          issue: { ...issueRow('TO_VERIFY'), id: 'issue-2', number: 13 },
        },
        {
          position: 0,
          issue: { ...issueRow('DONE'), id: 'issue-3', number: 14 },
        },
      ]);

      const result = await service.getBoard(user, 'project-1');

      expect(result.sprint).toMatchObject({ id: 'sprint-1', number: 2 });
      expect(result.totalCards).toBe(3);
      expect(result.columns[0].cards).toEqual([]);
      expect(result.columns[1].cards[0]).toMatchObject({
        key: 'TKR-12',
        position: 0,
      });
      expect(result.columns[2].cards[0]).toMatchObject({ position: 1 });
      expect(result.columns[3].cards[0]).toMatchObject({ key: 'TKR-14' });
      expect(result.columns[1].cards[0]).not.toHaveProperty('project');
      expect(result.wip).toMatchObject({ count: 2, atLimit: false });
    });

    it('filters the cards of one assignee and leaves WIP and backlog complete', async () => {
      db.sprint.findMany.mockResolvedValue([sprintRow()]);
      db.sprintItem.findMany.mockResolvedValue([
        {
          position: 0,
          issue: { ...issueRow('IN_PROGRESS'), assigneeId: 'user-1' },
        },
        {
          position: 1,
          issue: {
            ...issueRow('IN_PROGRESS'),
            id: 'issue-2',
            number: 13,
            assigneeId: 'user-2',
          },
        },
        {
          position: 0,
          issue: { ...issueRow('DONE'), id: 'issue-3', number: 14 },
        },
      ]);
      db.issue.findMany.mockResolvedValue([
        { ...issueRow('OPEN'), id: 'issue-9', number: 20 },
      ]);

      const result = await service.getBoard(
        user,
        'project-1',
        undefined,
        'user-1',
      );

      expect(result.columns[1].count).toBe(1);
      expect(result.columns[1].cards).toEqual([
        expect.objectContaining({ key: 'TKR-12', position: 0 }),
      ]);
      expect(result.columns[3].count).toBe(0);
      expect(result.totalCards).toBe(1);
      // WIP and backlog do not depend on the filter
      expect(result.wip).toMatchObject({ count: 2 });
      expect(result.backlog).toHaveLength(1);
    });

    it('marks the limit when WIP reaches 10 and the warning from 8', async () => {
      db.sprint.findMany.mockResolvedValue([sprintRow()]);
      db.sprintItem.findMany.mockResolvedValue(
        Array.from({ length: 10 }, (_, index) => ({
          position: index,
          issue: {
            ...issueRow('IN_PROGRESS'),
            id: `issue-${index}`,
            number: index + 1,
          },
        })),
      );

      const atLimit = await service.getBoard(user, 'project-1');
      expect(atLimit.wip).toEqual({
        count: 10,
        limit: 10,
        nearLimit: true,
        atLimit: true,
      });

      db.sprintItem.findMany.mockResolvedValue(
        Array.from({ length: 8 }, (_, index) => ({
          position: index,
          issue: {
            ...issueRow('TO_VERIFY'),
            id: `issue-${index}`,
            number: index + 1,
          },
        })),
      );

      const near = await service.getBoard(user, 'project-1');
      expect(near.wip).toMatchObject({
        count: 8,
        nearLimit: true,
        atLimit: false,
      });
    });

    it('throws 404 when the project does not exist or belongs to another organization', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(service.getBoard(user, 'no-existe')).rejects.toThrow(
        'project.NOT_FOUND',
      );
      expect(db.agileBoard.upsert).not.toHaveBeenCalled();
    });
  });

  describe('listBoards', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.now();

    const sprintsWithCount = (items: number) => [
      sprintRow({
        id: 'sprint-1',
        number: 1,
        startsAt: new Date(now - 10 * DAY),
        endsAt: new Date(now - 3 * DAY),
        _count: { items: 5 },
      }),
      sprintRow({
        id: 'sprint-2',
        number: 2,
        startsAt: new Date(now - DAY),
        endsAt: new Date(now + DAY),
        _count: { items },
      }),
      sprintRow({
        id: 'sprint-3',
        number: 3,
        startsAt: new Date(now + 5 * DAY),
        endsAt: new Date(now + 12 * DAY),
        _count: { items: 0 },
      }),
    ];

    it('returns one board per project and creates the missing board', async () => {
      db.project.findMany.mockResolvedValue([
        {
          ...project,
          board: { id: 'board-1', sprints: sprintsWithCount(2) },
        },
        {
          id: 'project-2',
          name: 'Web',
          key: 'WEB',
          board: null,
        },
      ]);
      db.agileBoard.upsert.mockResolvedValue({ id: 'board-2', wipLimit: 10 });

      const result = await service.listBoards(user);

      expect(db.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
      );
      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        id: 'board-1',
        project: { id: 'project-1', name: 'Tickr', key: 'TKR' },
        sprint: expect.objectContaining({ id: 'sprint-2', state: 'ACTIVE' }),
        totalCards: 2,
      });
      expect(result[0].sprint).not.toHaveProperty('_count');
      expect(result[1]).toEqual({
        id: 'board-2',
        project: { id: 'project-2', name: 'Web', key: 'WEB' },
        sprint: null,
        totalCards: 0,
      });
      expect(db.agileBoard.upsert).toHaveBeenCalledTimes(1);
      expect(db.agileBoard.upsert).toHaveBeenCalledWith({
        where: { projectId: 'project-2' },
        create: { tenantId: 'tenant-1', projectId: 'project-2' },
        update: {},
        select: { id: true, wipLimit: true },
      });
    });

    it('returns an empty list when there are no projects', async () => {
      db.project.findMany.mockResolvedValue([]);

      await expect(service.listBoards(user)).resolves.toEqual([]);
    });

    it('returns a board without sprints and with no cards', async () => {
      db.project.findMany.mockResolvedValue([
        { ...project, board: { id: 'board-1', sprints: [] } },
      ]);

      await expect(service.listBoards(user)).resolves.toEqual([
        {
          id: 'board-1',
          project: { id: 'project-1', name: 'Tickr', key: 'TKR' },
          sprint: null,
          totalCards: 0,
        },
      ]);
      expect(db.agileBoard.upsert).not.toHaveBeenCalled();
    });

    it('uses the last started sprint when there is no active sprint', async () => {
      db.project.findMany.mockResolvedValue([
        {
          ...project,
          board: {
            id: 'board-1',
            sprints: [
              sprintRow({
                id: 'sprint-old',
                number: 1,
                startsAt: new Date(now - 20 * DAY),
                endsAt: new Date(now - 10 * DAY),
                _count: { items: 4 },
              }),
              sprintRow({
                id: 'sprint-future',
                number: 2,
                startsAt: new Date(now + 5 * DAY),
                endsAt: new Date(now + 12 * DAY),
                _count: { items: 0 },
              }),
            ],
          },
        },
      ]);

      const result = await service.listBoards(user);

      expect(result[0].sprint).toMatchObject({
        id: 'sprint-old',
        state: 'COMPLETED',
      });
      expect(result[0].totalCards).toBe(4);
    });
  });

  describe('createSprint', () => {
    const lastSprint = {
      id: 'sprint-1',
      number: 1,
      endsAt: new Date('2026-12-20T00:00:00Z'),
      items: [
        { issueId: 'issue-1', position: 0, issue: { status: 'IN_PROGRESS' } },
        { issueId: 'issue-2', position: 1, issue: { status: 'DONE' } },
        { issueId: 'issue-3', position: 2, issue: { status: 'IN_PROGRESS' } },
      ],
    };

    beforeEach(() => {
      tx.sprint.findFirst
        .mockResolvedValueOnce(lastSprint)
        .mockResolvedValueOnce(null);
      tx.sprint.create.mockResolvedValue({ id: 'sprint-2', number: 2 });
      vi.spyOn(service, 'getBoard').mockResolvedValue({} as never);
    });

    it('creates the next empty sprint without closing the previous one', async () => {
      await service.createSprint(user, 'project-1', {
        durationWeeks: 2,
        carryOver: false,
      });

      expect(tx.sprint.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          tenantId: 'tenant-1',
          boardId: 'board-1',
          number: 2,
          name: 'Sprint 2',
          durationWeeks: 2,
        }),
      });
      expect(tx.sprintItem.createMany).not.toHaveBeenCalled();
    });

    it('uses the requested date and computes the end', async () => {
      await service.createSprint(user, 'project-1', {
        startsAt: '2027-01-04',
        durationWeeks: 3,
        carryOver: false,
      });

      expect(tx.sprint.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          startsAt: new Date('2027-01-04T00:00:00Z'),
          endsAt: new Date('2027-01-25T00:00:00Z'),
        }),
      });
    });

    it('brings the pending items from the previous sprint', async () => {
      await service.createSprint(user, 'project-1', {
        durationWeeks: 2,
        carryOver: true,
      });

      expect(tx.sprintItem.createMany).toHaveBeenCalledWith({
        data: [
          {
            tenantId: 'tenant-1',
            sprintId: 'sprint-2',
            issueId: 'issue-1',
            position: 0,
          },
          {
            tenantId: 'tenant-1',
            sprintId: 'sprint-2',
            issueId: 'issue-3',
            position: 1,
          },
        ],
      });
    });

    it('rejects with 409 a sprint that overlaps another one', async () => {
      tx.sprint.findFirst
        .mockReset()
        .mockResolvedValueOnce(lastSprint)
        .mockResolvedValueOnce({ id: 'sprint-1' });

      await expect(
        service.createSprint(user, 'project-1', {
          startsAt: '2026-12-10',
          durationWeeks: 2,
        }),
      ).rejects.toThrow(ConflictException);
      expect(tx.sprint.create).not.toHaveBeenCalled();
    });

    it('converts the duplicate date into 409', async () => {
      db.$transaction.mockRejectedValue(prismaError('P2002'));

      await expect(
        service.createSprint(user, 'project-1', { durationWeeks: 1 }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('addIssue', () => {
    const dto = { issueId: 'issue-1', sprintId: 'sprint-1' };

    beforeEach(() => {
      db.sprint.findFirst.mockResolvedValue(
        sprintRow({ endsAt: new Date('2099-01-01T00:00:00Z') }),
      );
      vi.spyOn(service, 'getBoard').mockResolvedValue({} as never);
    });

    it('adds the task at the end of its column', async () => {
      db.issue.findFirst.mockResolvedValue({ id: 'issue-1', status: 'OPEN' });
      db.sprintItem.findUnique.mockResolvedValue(null);
      db.sprintItem.count.mockResolvedValue(2);

      await service.addIssue(user, 'project-1', dto);

      expect(db.issue.findFirst).toHaveBeenCalledWith({
        where: { id: 'issue-1', projectId: 'project-1' },
        select: { id: true, status: true },
      });
      expect(db.sprintItem.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          sprintId: 'sprint-1',
          issueId: 'issue-1',
          position: 2,
        },
      });
    });

    it('rejects a task that is already in the sprint', async () => {
      db.issue.findFirst.mockResolvedValue({ id: 'issue-1', status: 'OPEN' });
      db.sprintItem.findUnique.mockResolvedValue({ id: 'item-1' });

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        ConflictException,
      );
      expect(db.sprintItem.create).not.toHaveBeenCalled();
    });

    it('rejects a task from another project', async () => {
      db.issue.findFirst.mockResolvedValue(null);

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws 404 when the sprint does not exist', async () => {
      db.sprint.findFirst.mockResolvedValue(null);

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rejects a finished sprint with 400', async () => {
      db.sprint.findFirst.mockResolvedValue(
        sprintRow({ endsAt: new Date('2020-01-01T00:00:00Z') }),
      );

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('removeIssue', () => {
    beforeEach(() => {
      db.sprint.findFirst.mockResolvedValue(
        sprintRow({ endsAt: new Date('2099-01-01T00:00:00Z') }),
      );
    });

    it('takes the card out and renumbers its column', async () => {
      db.sprintItem.findUnique.mockResolvedValue({
        id: 'item-1',
        issue: { status: 'OPEN' },
      });
      tx.sprintItem.findMany.mockResolvedValue([
        { id: 'item-2' },
        { id: 'item-3' },
      ]);
      vi.spyOn(service, 'getBoard').mockResolvedValue({} as never);

      await service.removeIssue(user, 'project-1', 'sprint-1', 'issue-1');

      expect(tx.sprintItem.delete).toHaveBeenCalledWith({
        where: { id: 'item-1' },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'item-2' },
        data: { position: 0 },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'item-3' },
        data: { position: 1 },
      });
    });

    it('throws 404 when the task is not in the sprint', async () => {
      db.sprintItem.findUnique.mockResolvedValue(null);

      await expect(
        service.removeIssue(user, 'project-1', 'sprint-1', 'issue-1'),
      ).rejects.toThrow('board.ISSUE_NOT_IN_SPRINT');
    });
  });

  describe('moveIssue', () => {
    beforeEach(() => {
      db.sprint.findFirst.mockResolvedValue(
        sprintRow({ endsAt: new Date('2099-01-01T00:00:00Z') }),
      );
      vi.spyOn(service, 'getBoard').mockResolvedValue({} as never);
    });

    it('rejects with 422 the move that exceeds the WIP limit', async () => {
      db.sprintItem.findUnique.mockResolvedValue({
        id: 'item-1',
        issue: { status: 'OPEN' },
      });
      db.sprintItem.count.mockResolvedValue(10);

      await expect(
        service.moveIssue(user, 'project-1', 'issue-1', {
          sprintId: 'sprint-1',
          status: 'IN_PROGRESS',
          position: 0,
        }),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('changes the status, reorders both columns and records the event', async () => {
      db.sprintItem.findUnique.mockResolvedValue({
        id: 'item-1',
        issue: { status: 'OPEN' },
      });
      db.sprintItem.count.mockResolvedValue(4);
      tx.sprintItem.findMany
        .mockResolvedValueOnce([{ id: 'item-2' }, { id: 'item-3' }])
        .mockResolvedValueOnce([{ id: 'item-4' }]);

      await service.moveIssue(user, 'project-1', 'issue-1', {
        sprintId: 'sprint-1',
        status: 'IN_PROGRESS',
        position: 1,
      });

      expect(tx.issue.update).toHaveBeenCalledWith({
        where: { id: 'issue-1' },
        data: { status: 'IN_PROGRESS' },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'item-2' },
        data: { position: 0 },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'item-1' },
        data: { position: 1 },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(3, {
        where: { id: 'item-3' },
        data: { position: 2 },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(4, {
        where: { id: 'item-4' },
        data: { position: 0 },
      });
      expect(tx.issueEvent.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          issueId: 'issue-1',
          actorId: 'user-1',
          type: 'STATUS_CHANGED',
          oldValue: 'OPEN',
          newValue: 'IN_PROGRESS',
        },
      });
    });

    it('reorders inside the same column with no event and no WIP query', async () => {
      db.sprintItem.findUnique.mockResolvedValue({
        id: 'item-1',
        issue: { status: 'OPEN' },
      });
      tx.sprintItem.findMany.mockResolvedValueOnce([
        { id: 'item-1' },
        { id: 'item-2' },
      ]);

      await service.moveIssue(user, 'project-1', 'issue-1', {
        sprintId: 'sprint-1',
        status: 'OPEN',
        position: 1,
      });

      expect(db.sprintItem.count).not.toHaveBeenCalled();
      expect(tx.issue.update).not.toHaveBeenCalled();
      expect(tx.issueEvent.create).not.toHaveBeenCalled();
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'item-2' },
        data: { position: 0 },
      });
      expect(tx.sprintItem.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'item-1' },
        data: { position: 1 },
      });
    });

    it('throws 404 when the task is not in the sprint', async () => {
      db.sprintItem.findUnique.mockResolvedValue(null);

      await expect(
        service.moveIssue(user, 'project-1', 'issue-1', {
          sprintId: 'sprint-1',
          status: 'DONE',
          position: 0,
        }),
      ).rejects.toThrow('board.ISSUE_NOT_IN_SPRINT');
    });
  });
});
