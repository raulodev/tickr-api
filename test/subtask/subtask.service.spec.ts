import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SubtaskService } from '../../src/subtask/subtask.service.js';
import { ProjectAccessService } from '../../src/project/project-access.service.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { Prisma } from '../../src/generated/prisma/client.js';

// Avoids loading the real Prisma client; the service needs the error class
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
  };
});

describe('SubtaskService', () => {
  let service: SubtaskService;

  const db = {
    subtask: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    issue: { findUnique: vi.fn() },
  };

  const access = {
    accessibleProjectIds: vi.fn(),
    assertProjectAccess: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: 'MEMBER' as never };

  const subtaskRow = {
    id: 'subtask-1',
    tenantId: 'tenant-1',
    issueId: 'issue-1',
    content: 'Escribir tests',
    completed: false,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };

  const prismaError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('error', {
      code,
      clientVersion: 'test',
    });

  beforeEach(async () => {
    vi.resetAllMocks();

    const module = await Test.createTestingModule({
      providers: [
        SubtaskService,
        { provide: TENANT_DB, useValue: db },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(SubtaskService);
  });

  describe('list', () => {
    it('returns the subtasks of the issue in creation order', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.findMany.mockResolvedValue([subtaskRow]);

      const result = await service.list(user, 'issue-1');

      expect(db.subtask.findMany).toHaveBeenCalledWith({
        where: { issueId: 'issue-1' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(result).toEqual([subtaskRow]);
    });

    it('checks that the issue exists first', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.findMany.mockResolvedValue([]);

      await service.list(user, 'issue-1');

      expect(db.issue.findUnique).toHaveBeenCalledWith({
        where: { id: 'issue-1' },
        select: { id: true, projectId: true },
      });
    });

    it('throws NotFoundException and does not query subtasks when the issue does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(service.list(user, 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.list(user, 'no-existe')).rejects.toThrow(
        'issue.NOT_FOUND',
      );
      expect(db.subtask.findMany).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    const dto = { content: 'Escribir tests' };

    it('creates the subtask with the organization of the authenticated user', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.create.mockResolvedValue(subtaskRow);

      const result = await service.create(user, 'issue-1', dto);

      expect(db.subtask.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          issueId: 'issue-1',
          content: 'Escribir tests',
        },
      });
      expect(result).toEqual(subtaskRow);
    });

    it('uses tenantId as the organization, not sub', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.create.mockResolvedValue(subtaskRow);

      await service.create(
        { ...user, sub: 'other-user', tenantId: 'other-tenant' },
        'issue-1',
        dto,
      );

      expect(db.subtask.create.mock.calls[0][0].data).toMatchObject({
        tenantId: 'other-tenant',
      });
    });

    it('checks the issue before writing', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.create.mockResolvedValue(subtaskRow);

      await service.create(user, 'issue-1', dto);

      expect(db.issue.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
        db.subtask.create.mock.invocationCallOrder[0],
      );
    });

    it('throws NotFoundException and creates nothing when the issue does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(service.create(user, 'no-existe', dto)).rejects.toThrow(
        NotFoundException,
      );
      expect(db.subtask.create).not.toHaveBeenCalled();
    });

    it('converts P2003 (the issue disappeared during the write) into 404', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.create.mockRejectedValue(prismaError('P2003'));

      await expect(service.create(user, 'issue-1', dto)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.create(user, 'issue-1', dto)).rejects.toThrow(
        'issue.NOT_FOUND',
      );
    });

    it('rethrows the other errors without converting them', async () => {
      const error = prismaError('P2002');
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.subtask.create.mockRejectedValue(error);

      await expect(service.create(user, 'issue-1', dto)).rejects.toBe(error);
    });
  });

  describe('update', () => {
    it('updates the content of the subtask', async () => {
      db.subtask.findUnique.mockResolvedValue({
        ...subtaskRow,
        issue: { projectId: 'project-1' },
      });
      db.subtask.update.mockResolvedValue({
        ...subtaskRow,
        content: 'Escribir más tests',
      });

      const result = await service.update(user, 'subtask-1', {
        content: 'Escribir más tests',
      });

      expect(db.subtask.update).toHaveBeenCalledWith({
        where: { id: 'subtask-1' },
        data: { content: 'Escribir más tests' },
      });
      expect(result.content).toBe('Escribir más tests');
    });

    it('marks the subtask as completed', async () => {
      db.subtask.findUnique.mockResolvedValue({
        ...subtaskRow,
        issue: { projectId: 'project-1' },
      });
      db.subtask.update.mockResolvedValue({ ...subtaskRow, completed: true });

      const result = await service.update(user, 'subtask-1', { completed: true });

      expect(db.subtask.update).toHaveBeenCalledWith({
        where: { id: 'subtask-1' },
        data: { completed: true },
      });
      expect(result.completed).toBe(true);
    });

    it('can update the content and the completed flag together', async () => {
      db.subtask.findUnique.mockResolvedValue({
        ...subtaskRow,
        issue: { projectId: 'project-1' },
      });
      db.subtask.update.mockResolvedValue(subtaskRow);

      await service.update(user, 'subtask-1', {
        content: 'Nuevo',
        completed: false,
      });

      expect(db.subtask.update).toHaveBeenCalledWith({
        where: { id: 'subtask-1' },
        data: { content: 'Nuevo', completed: false },
      });
    });

    it('writes only the allowed fields, even when other fields arrive', async () => {
      db.subtask.findUnique.mockResolvedValue({
        ...subtaskRow,
        issue: { projectId: 'project-1' },
      });
      db.subtask.update.mockResolvedValue(subtaskRow);

      await service.update(user, 'subtask-1', {
        completed: true,
        issueId: 'other-issue',
        tenantId: 'other-tenant',
      } as never);

      expect(db.subtask.update.mock.calls[0][0].data).toEqual({
        completed: true,
      });
    });

    it('throws NotFoundException and writes nothing when the subtask does not exist', async () => {
      db.subtask.findUnique.mockResolvedValue(null);

      await expect(
        service.update(user, 'no-existe', { completed: true }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.update(user, 'no-existe', { completed: true }),
      ).rejects.toThrow('subtask.NOT_FOUND');
      expect(db.subtask.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('deletes the subtask', async () => {
      db.subtask.findUnique.mockResolvedValue({
        ...subtaskRow,
        issue: { projectId: 'project-1' },
      });
      db.subtask.delete.mockResolvedValue(subtaskRow);

      await expect(service.remove(user, 'subtask-1')).resolves.toBeUndefined();
      expect(db.subtask.delete).toHaveBeenCalledWith({
        where: { id: 'subtask-1' },
      });
    });

    it('throws NotFoundException and deletes nothing when the subtask does not exist', async () => {
      db.subtask.findUnique.mockResolvedValue(null);

      await expect(service.remove(user, 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
      expect(db.subtask.delete).not.toHaveBeenCalled();
    });
  });
});
