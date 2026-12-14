import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardService } from '../../src/board/board.service.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { Prisma, Role } from '../../src/generated/prisma/client.js';

// Los enums deben estar porque los DTOs los usan en @IsEnum al cargarse el módulo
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
    project: { findUnique: vi.fn() },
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

    db.$transaction.mockImplementation((cb) => cb(tx));
    db.project.findUnique.mockResolvedValue(project);
    db.agileBoard.upsert.mockResolvedValue(board);
    db.sprint.findMany.mockResolvedValue([]);
    db.sprint.findFirst.mockResolvedValue(null);
    db.sprintItem.findMany.mockResolvedValue([]);
    db.issue.findMany.mockResolvedValue([]);

    const module = await Test.createTestingModule({
      providers: [BoardService, { provide: TENANT_DB, useValue: db }],
    }).compile();

    service = module.get(BoardService);
  });

  describe('getBoard', () => {
    it('crea el tablero la primera vez y devuelve las columnas del enum', async () => {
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

    it('abre el sprint que contiene la fecha de hoy', async () => {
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

    it('abre el sprint pedido aunque no sea el actual', async () => {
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

    it('lanza 404 si el sprint pedido no existe', async () => {
      db.sprint.findMany.mockResolvedValue([sprintRow()]);

      await expect(
        service.getBoard(user, 'project-1', 'no-existe'),
      ).rejects.toThrow(NotFoundException);
    });

    it('agrupa las tarjetas por estado con su posición y cuenta solo el WIP activo', async () => {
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

    it('filtra las tarjetas de un responsable y deja el WIP y el backlog completos', async () => {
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
      // El WIP y el backlog no dependen del filtro
      expect(result.wip).toMatchObject({ count: 2 });
      expect(result.backlog).toHaveLength(1);
    });

    it('marca el límite cuando el WIP llega a 10 y el aviso desde 8', async () => {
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

    it('lanza 404 si el proyecto no existe o es de otra organización', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(service.getBoard(user, 'no-existe')).rejects.toThrow(
        'project.NOT_FOUND',
      );
      expect(db.agileBoard.upsert).not.toHaveBeenCalled();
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

    it('crea el siguiente sprint vacío sin cerrar el anterior', async () => {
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

    it('usa la fecha pedida y calcula el fin', async () => {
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

    it('trae los pendientes del sprint anterior', async () => {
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

    it('rechaza con 409 un sprint que se cruza con otro', async () => {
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

    it('convierte la fecha duplicada en 409', async () => {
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

    it('agrega la tarea al final de su columna', async () => {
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

    it('rechaza una tarea que ya está en el sprint', async () => {
      db.issue.findFirst.mockResolvedValue({ id: 'issue-1', status: 'OPEN' });
      db.sprintItem.findUnique.mockResolvedValue({ id: 'item-1' });

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        ConflictException,
      );
      expect(db.sprintItem.create).not.toHaveBeenCalled();
    });

    it('rechaza una tarea de otro proyecto', async () => {
      db.issue.findFirst.mockResolvedValue(null);

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lanza 404 si el sprint no existe', async () => {
      db.sprint.findFirst.mockResolvedValue(null);

      await expect(service.addIssue(user, 'project-1', dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rechaza con 400 un sprint terminado', async () => {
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

    it('saca la tarjeta y renumera su columna', async () => {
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

    it('lanza 404 si la tarea no está en el sprint', async () => {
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

    it('rechaza con 422 el movimiento que supera el límite WIP', async () => {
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

    it('cambia el estado, reordena ambas columnas y registra el evento', async () => {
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

    it('reordena dentro de la misma columna sin evento ni consulta WIP', async () => {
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

    it('lanza 404 si la tarea no está en el sprint', async () => {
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
