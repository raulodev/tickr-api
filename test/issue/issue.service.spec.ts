import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IssueService } from '../../src/issue/issue.service.js';
import { ProjectAccessService } from '../../src/project/project-access.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { Prisma, Role } from '../../src/generated/prisma/client.js';

// Avoids loading the real Prisma client. The enums must be present because the DTOs
// use them in @IsEnum when the module loads.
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

describe('IssueService', () => {
  let service: IssueService;

  const tx = {
    project: { update: vi.fn() },
    issue: { create: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    issueEvent: { create: vi.fn(), createMany: vi.fn() },
  };

  const db = {
    issue: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    issueEvent: { findMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(),
  };
  const prisma = { membership: { findUnique: vi.fn() } };
  const access = {
    accessibleProjectIds: vi.fn(),
    assertProjectAccess: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };
  const userSelect = { id: true, name: true, email: true };
  const include = {
    project: { select: { key: true } },
    reporter: { select: userSelect },
    assignee: { select: userSelect },
  };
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
  };

  // Row as Prisma returns it (with the project and user includes)
  const issueRow = {
    id: 'issue-1',
    tenantId: 'tenant-1',
    projectId: 'project-1',
    number: 12,
    title: 'Bug',
    description: null,
    status: 'OPEN',
    priority: 'MEDIUM',
    labels: [],
    reporterId: 'user-1',
    assigneeId: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    project: { key: 'TKR' },
    reporter: { id: 'user-1', name: 'Ana', email: 'ana@example.com' },
    assignee: null,
  };
  // Expected response: without the project object and with the visible key
  const { project: _project, ...issueFields } = issueRow;
  const response = { ...issueFields, key: 'TKR-12' };

  // The list does not include the description.
  const { description: _description, ...listFields } = issueRow;
  const listRow = { ...listFields, project: issueRow.project };
  const { project: _listProject, ...listIssueFields } = listRow;
  const listResponse = { ...listIssueFields, key: 'TKR-12' };

  const prismaError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('error', {
      code,
      clientVersion: 'test',
    });

  beforeEach(async () => {
    vi.resetAllMocks();
    access.accessibleProjectIds.mockResolvedValue(null);
    db.$transaction.mockImplementation((cb) => cb(tx));

    const module = await Test.createTestingModule({
      providers: [
        IssueService,
        { provide: TENANT_DB, useValue: db },
        { provide: PrismaService, useValue: prisma },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(IssueService);
  });

  describe('list', () => {
    it('applies the filters and pagination and adds the visible key', async () => {
      db.issue.findMany.mockResolvedValue([listRow]);
      db.issue.count.mockResolvedValue(7);

      const result = await service.list(user, {
        page: 2,
        limit: 5,
        projectId: 'project-1',
        status: 'OPEN',
        priority: 'HIGH',
        assigneeId: 'user-2',
        label: 'BUG',
      } as never);

      const where = {
        projectId: 'project-1',
        status: 'OPEN',
        priority: 'HIGH',
        assigneeId: 'user-2',
        labels: { has: 'BUG' },
      };
      expect(db.issue.findMany).toHaveBeenCalledWith({
        where,
        select: listSelect,
        orderBy: [{ createdAt: 'desc' }, { number: 'desc' }, { id: 'asc' }],
        skip: 5,
        take: 5,
      });
      expect(db.issue.count).toHaveBeenCalledWith({ where });
      expect(result).toEqual({
        data: [listResponse],
        meta: { total: 7, page: 2, limit: 5 },
      });
      expect(result.data[0]).not.toHaveProperty('project');
      expect(result.data[0]).not.toHaveProperty('description');
    });

    it('without filters it does not restrict the query', async () => {
      db.issue.findMany.mockResolvedValue([]);
      db.issue.count.mockResolvedValue(0);

      await service.list(user, { page: 1, limit: 20 } as never);

      expect(db.issue.findMany.mock.calls[0][0].where).toEqual({});
      expect(db.issue.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 20 }),
      );
    });

    it('with q it combines the text search with the other filters', async () => {
      db.issue.findMany.mockResolvedValue([]);
      db.issue.count.mockResolvedValue(0);

      await service.list(user, {
        page: 1,
        limit: 20,
        projectId: 'project-1',
        q: 'login',
      } as never);

      const where = {
        projectId: 'project-1',
        AND: [
          {
            OR: [
              { title: { contains: 'login', mode: 'insensitive' } },
              { description: { contains: 'login', mode: 'insensitive' } },
            ],
          },
        ],
      };
      expect(db.issue.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
      expect(db.issue.count).toHaveBeenCalledWith({ where });
    });
  });

  describe('findOne', () => {
    it('returns the issue with its key', async () => {
      db.issue.findUnique.mockResolvedValue(issueRow);

      await expect(service.findOne(user, 'issue-1')).resolves.toEqual(response);
      expect(db.issue.findUnique).toHaveBeenCalledWith({
        where: { id: 'issue-1' },
        include,
      });
    });

    it('throws NotFoundException when it does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(service.findOne(user, 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.findOne(user, 'no-existe')).rejects.toThrow(
        'issue.NOT_FOUND',
      );
    });
  });

  describe('create', () => {
    const dto = {
      projectId: 'project-1',
      title: 'Bug',
      description: 'Detalle',
      priority: 'HIGH',
    } as never;

    it('increments the project counter and uses that number', async () => {
      tx.project.update.mockResolvedValue({ issueCounter: 12 });
      tx.issue.create.mockResolvedValue(issueRow);

      const result = await service.create(user, dto);

      expect(tx.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { issueCounter: { increment: 1 } },
        select: { issueCounter: true },
      });
      expect(tx.issue.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          projectId: 'project-1',
          number: 12,
          title: 'Bug',
          description: 'Detalle',
          priority: 'HIGH',
          labels: undefined,
          assigneeId: undefined,
          reporterId: 'user-1',
        },
        include,
      });
      expect(result).toEqual(response);
    });

    it('reserves the number before creating the issue', async () => {
      tx.project.update.mockResolvedValue({ issueCounter: 1 });
      tx.issue.create.mockResolvedValue(issueRow);

      await service.create(user, dto);

      expect(tx.project.update.mock.invocationCallOrder[0]).toBeLessThan(
        tx.issue.create.mock.invocationCallOrder[0],
      );
    });

    it('records the user as author and the token organization as organization', async () => {
      tx.project.update.mockResolvedValue({ issueCounter: 1 });
      tx.issue.create.mockResolvedValue(issueRow);

      await service.create(
        { ...user, sub: 'other-user', tenantId: 'other-tenant' },
        dto,
      );

      expect(tx.issue.create.mock.calls[0][0].data).toMatchObject({
        reporterId: 'other-user',
        tenantId: 'other-tenant',
      });
    });

    it('does not query the membership when there is no assignee', async () => {
      tx.project.update.mockResolvedValue({ issueCounter: 1 });
      tx.issue.create.mockResolvedValue(issueRow);

      await service.create(user, dto);

      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    });

    it('accepts a member of the organization as assignee', async () => {
      prisma.membership.findUnique.mockResolvedValue({ id: 'membership-2' });
      tx.project.update.mockResolvedValue({ issueCounter: 1 });
      tx.issue.create.mockResolvedValue({ ...issueRow, assigneeId: 'user-2' });

      await service.create(user, {
        ...(dto as object),
        assigneeId: 'user-2',
      } as never);

      expect(prisma.membership.findUnique).toHaveBeenCalledWith({
        where: { userId_tenantId: { userId: 'user-2', tenantId: 'tenant-1' } },
      });
      expect(tx.issue.create.mock.calls[0][0].data.assigneeId).toBe('user-2');
    });

    it('throws BadRequestException when the assignee is not a member and does not open the transaction', async () => {
      prisma.membership.findUnique.mockResolvedValue(null);

      await expect(
        service.create(user, {
          ...(dto as object),
          assigneeId: 'user-2',
        } as never),
      ).rejects.toThrow(BadRequestException);
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the project does not exist or belongs to another organization (P2025)', async () => {
      db.$transaction.mockRejectedValue(prismaError('P2025'));

      await expect(service.create(user, dto)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.create(user, dto)).rejects.toThrow(
        'project.NOT_FOUND',
      );
    });

    it('rethrows the other errors without converting them', async () => {
      const error = prismaError('P2002');
      db.$transaction.mockRejectedValue(error);

      await expect(service.create(user, dto)).rejects.toBe(error);
    });

    it('records the CREATED event in the same transaction', async () => {
      tx.project.update.mockResolvedValue({ issueCounter: 12 });
      tx.issue.create.mockResolvedValue(issueRow);

      await service.create(user, dto);

      expect(tx.issueEvent.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          issueId: 'issue-1',
          actorId: 'user-1',
          type: 'CREATED',
        },
      });
    });
  });

  describe('update', () => {
    const updatedRow = { ...issueRow, title: 'Nuevo', status: 'DONE' };
    const lastUpdate = () => tx.issue.update.mock.calls.at(-1)![0];
    const eventsWritten = () => tx.issueEvent.createMany.mock.calls[0][0].data;

    beforeEach(() => {
      db.issue.findUnique.mockResolvedValue(issueRow); // existencia (getOrFail)
      tx.issue.update.mockResolvedValue(updatedRow);
      tx.issue.findUniqueOrThrow.mockResolvedValue(issueRow); // current values after the lock
    });

    it('updates the allowed fields and returns the issue with its key', async () => {
      const result = await service.update(user, 'issue-1', {
        title: 'Nuevo',
        status: 'DONE',
      } as never);

      expect(tx.issue.update).toHaveBeenCalledTimes(2); // lock + real update
      expect(lastUpdate()).toEqual({
        where: { id: 'issue-1' },
        data: expect.objectContaining({ title: 'Nuevo', status: 'DONE' }),
        include,
      });
      expect(result).toMatchObject({
        key: 'TKR-12',
        title: 'Nuevo',
        status: 'DONE',
      });
      expect(result).not.toHaveProperty('project');
    });

    it('locks the row before reading the current values and before writing', async () => {
      await service.update(user, 'issue-1', { title: 'Nuevo' } as never);

      const [lock, write] = tx.issue.update.mock.invocationCallOrder;
      const read = tx.issue.findUniqueOrThrow.mock.invocationCallOrder[0];
      expect(lock).toBeLessThan(read);
      expect(read).toBeLessThan(write);
    });

    it('records an event for each tracked field that changes, with author and values', async () => {
      await service.update(user, 'issue-1', {
        title: 'Nuevo',
        status: 'DONE',
        priority: 'HIGH',
      } as never);

      expect(eventsWritten()).toEqual([
        {
          tenantId: 'tenant-1',
          issueId: 'issue-1',
          actorId: 'user-1',
          type: 'STATUS_CHANGED',
          oldValue: 'OPEN',
          newValue: 'DONE',
        },
        {
          tenantId: 'tenant-1',
          issueId: 'issue-1',
          actorId: 'user-1',
          type: 'PRIORITY_CHANGED',
          oldValue: 'MEDIUM',
          newValue: 'HIGH',
        },
      ]);
    });

    it('writes no events when only title or description change, or the value is the same', async () => {
      await service.update(user, 'issue-1', {
        title: 'Nuevo',
        description: 'Texto',
        status: 'OPEN',
      } as never);

      expect(tx.issueEvent.createMany).not.toHaveBeenCalled();
    });

    it('compares with the current value after the lock, not with the one read before', async () => {
      tx.issue.findUniqueOrThrow.mockResolvedValue({
        ...issueRow,
        status: 'IN_PROGRESS',
      });

      await service.update(user, 'issue-1', { status: 'DONE' } as never);

      expect(eventsWritten()[0]).toMatchObject({
        oldValue: 'IN_PROGRESS',
        newValue: 'DONE',
      });
    });

    it('ignores number, projectId, reporterId and tenantId even when they come in the data', async () => {
      await service.update(user, 'issue-1', {
        title: 'Nuevo',
        number: 99,
        projectId: 'other-project',
        reporterId: 'other-user',
        tenantId: 'other-tenant',
      } as never);

      for (const field of ['number', 'projectId', 'reporterId', 'tenantId']) {
        expect(lastUpdate().data).not.toHaveProperty(field);
      }
    });

    it('throws NotFoundException and does not open the transaction when the issue does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(
        service.update(user, 'no-existe', { title: 'X' } as never),
      ).rejects.toThrow(NotFoundException);
      expect(db.$transaction).not.toHaveBeenCalled();
      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
    });

    it('converts P2025 into 404 when the issue disappears during the transaction', async () => {
      db.$transaction.mockRejectedValue(prismaError('P2025'));

      await expect(
        service.update(user, 'issue-1', { title: 'X' } as never),
      ).rejects.toThrow('issue.NOT_FOUND');
    });

    it('validates that the new assignee is a member and does not open the transaction', async () => {
      prisma.membership.findUnique.mockResolvedValue(null);

      await expect(
        service.update(user, 'issue-1', { assigneeId: 'user-2' } as never),
      ).rejects.toThrow(BadRequestException);
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('assigns a valid member and records the assignee change', async () => {
      prisma.membership.findUnique.mockResolvedValue({ id: 'membership-2' });
      tx.issue.findUniqueOrThrow.mockResolvedValue({
        ...issueRow,
        assigneeId: 'user-3',
      });

      await service.update(user, 'issue-1', { assigneeId: 'user-2' } as never);

      expect(prisma.membership.findUnique).toHaveBeenCalledWith({
        where: { userId_tenantId: { userId: 'user-2', tenantId: 'tenant-1' } },
      });
      expect(lastUpdate().data).toMatchObject({ assigneeId: 'user-2' });
      expect(eventsWritten()[0]).toMatchObject({
        type: 'ASSIGNEE_CHANGED',
        oldValue: 'user-3',
        newValue: 'user-2',
      });
    });

    it('assigneeId null removes the assignee without querying memberships and records it', async () => {
      tx.issue.findUniqueOrThrow.mockResolvedValue({
        ...issueRow,
        assigneeId: 'user-3',
      });

      await service.update(user, 'issue-1', { assigneeId: null } as never);

      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
      expect(lastUpdate().data).toMatchObject({ assigneeId: null });
      expect(eventsWritten()[0]).toMatchObject({
        oldValue: 'user-3',
        newValue: null,
      });
    });
  });
  describe('remove', () => {
    it('deletes the existing issue', async () => {
      db.issue.findUnique.mockResolvedValue(issueRow);
      db.issue.delete.mockResolvedValue(issueRow);

      await expect(service.remove(user, 'issue-1')).resolves.toBeUndefined();
      expect(db.issue.delete).toHaveBeenCalledWith({
        where: { id: 'issue-1' },
      });
    });

    it('throws NotFoundException and does not delete when it does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(service.remove(user, 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
      expect(db.issue.delete).not.toHaveBeenCalled();
    });
  });

  describe('history', () => {
    const event = {
      id: 'event-1',
      seq: 3,
      type: 'STATUS_CHANGED',
      oldValue: 'OPEN',
      newValue: 'DONE',
    };

    it('returns the requested page, from newest to oldest', async () => {
      db.issue.findUnique.mockResolvedValue(issueRow);
      db.issueEvent.findMany.mockResolvedValue([event]);
      db.issueEvent.count.mockResolvedValue(9);

      const result = await service.history(user, 'issue-1', { page: 2, limit: 5 });

      expect(db.issueEvent.findMany).toHaveBeenCalledWith({
        where: { issueId: 'issue-1' },
        include: { actor: { select: { id: true, name: true, email: true } } },
        orderBy: { seq: 'desc' },
        skip: 5,
        take: 5,
      });
      expect(db.issueEvent.count).toHaveBeenCalledWith({
        where: { issueId: 'issue-1' },
      });
      expect(result).toEqual({
        data: [event],
        meta: { total: 9, page: 2, limit: 5 },
      });
    });

    it('throws NotFoundException and does not query events when the issue does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(
        service.history(user, 'no-existe', { page: 1, limit: 20 }),
      ).rejects.toThrow(NotFoundException);
      expect(db.issueEvent.findMany).not.toHaveBeenCalled();
    });
  });
});
