import { Test } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectAccessService } from '../../src/project/project-access.service.js';
import { ProjectService } from '../../src/project/project.service.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { Prisma } from '../../src/generated/prisma/client.js';

// Avoids loading the real Prisma client; the service only needs this error class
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

describe('ProjectService', () => {
  let service: ProjectService;

  const db = {
    project: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: 'MEMBER' } as never;
  const access = {
    accessibleProjectIds: vi.fn(),
    assertProjectAccess: vi.fn(),
  };

  const project = {
    id: 'project-1',
    tenantId: 'tenant-1',
    name: 'Tickr',
    key: 'TKR',
    createdAt: new Date('2026-01-01'),
  };

  const prismaError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('error', {
      code,
      clientVersion: 'test',
    });

  beforeEach(async () => {
    vi.resetAllMocks();
    access.accessibleProjectIds.mockResolvedValue(null);

    const module = await Test.createTestingModule({
      providers: [
        ProjectService,
        { provide: TENANT_DB, useValue: db },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(ProjectService);
  });

  describe('list', () => {
    it('returns the requested page with its metadata', async () => {
      db.project.findMany.mockResolvedValue([project]);
      db.project.count.mockResolvedValue(25);

      const result = await service.list(user, { page: 3, limit: 10 });

      expect(db.project.findMany).toHaveBeenCalledWith({
        where: { archivedAt: null },
        omit: { readme: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: 20,
        take: 10,
      });
      expect(db.project.count).toHaveBeenCalledWith({
        where: { archivedAt: null },
      });
      expect(result).toEqual({
        data: [project],
        meta: { total: 25, page: 3, limit: 10 },
      });
    });

    it('skips no record on the first page', async () => {
      db.project.findMany.mockResolvedValue([]);
      db.project.count.mockResolvedValue(0);

      const result = await service.list(user, { page: 1, limit: 20 });

      expect(db.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 0, take: 20 }),
      );
      expect(result).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20 },
      });
    });

    it('includes archived projects only when requested', async () => {
      db.project.findMany.mockResolvedValue([]);
      db.project.count.mockResolvedValue(0);

      await service.list(user, { page: 1, limit: 20, includeArchived: true });

      expect(db.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
      expect(db.project.count).toHaveBeenCalledWith({ where: {} });
    });

    it('keeps the archived filter with the accessible projects of a member', async () => {
      access.accessibleProjectIds.mockResolvedValue(['project-1']);
      db.project.findMany.mockResolvedValue([]);
      db.project.count.mockResolvedValue(0);

      await service.list(user, { page: 1, limit: 20 });

      expect(db.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: ['project-1'] }, archivedAt: null },
        }),
      );
    });
  });

  describe('findOne', () => {
    it('returns the project', async () => {
      db.project.findUnique.mockResolvedValue(project);

      await expect(service.findOne(user, 'project-1')).resolves.toEqual(project);
      expect(db.project.findUnique).toHaveBeenCalledWith({
        where: { id: 'project-1' },
      });
    });

    it('throws NotFoundException when it does not exist', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(service.findOne(user, 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
      // Outside a real request, the translation returns the key
      await expect(service.findOne(user, 'no-existe')).rejects.toThrow(
        'project.NOT_FOUND',
      );
    });
  });

  describe('create', () => {
    const dto = { name: 'Tickr', key: 'TKR' };

    it('creates the project with the given tenantId', async () => {
      db.project.create.mockResolvedValue(project);

      const result = await service.create('tenant-1', dto);

      expect(db.project.create).toHaveBeenCalledWith({
        data: { name: 'Tickr', key: 'TKR', tenantId: 'tenant-1' },
      });
      expect(result).toEqual(project);
    });

    it('throws ConflictException when the key already exists (P2002)', async () => {
      db.project.create.mockRejectedValue(prismaError('P2002'));

      await expect(service.create('tenant-1', dto)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.create('tenant-1', dto)).rejects.toThrow(
        'project.KEY_ALREADY_EXISTS',
      );
    });

    it('rethrows other Prisma errors without converting them', async () => {
      const error = prismaError('P2003');
      db.project.create.mockRejectedValue(error);

      await expect(service.create('tenant-1', dto)).rejects.toBe(error);
    });

    it('rethrows unexpected errors', async () => {
      const error = new Error('connection lost');
      db.project.create.mockRejectedValue(error);

      await expect(service.create('tenant-1', dto)).rejects.toBe(error);
    });
  });

  describe('update', () => {
    it('updates only the name', async () => {
      db.project.findUnique.mockResolvedValue(project);
      db.project.update.mockResolvedValue({ ...project, name: 'Renombrado' });

      const result = await service.update('project-1', { name: 'Renombrado' });

      expect(db.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { name: 'Renombrado' },
      });
      expect(result.name).toBe('Renombrado');
    });

    it('does not touch the key even when it comes in the data', async () => {
      db.project.findUnique.mockResolvedValue(project);
      db.project.update.mockResolvedValue(project);

      // Simulates a body that slipped through without the DTO
      await service.update('project-1', { name: 'X', key: 'ZZ' } as never);

      expect(db.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { name: 'X' },
      });
    });

    it('throws NotFoundException and does not update when the project does not exist', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(service.update('no-existe', { name: 'X' })).rejects.toThrow(
        NotFoundException,
      );
      expect(db.project.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('deletes the existing project', async () => {
      db.project.findUnique.mockResolvedValue(project);
      db.project.delete.mockResolvedValue(project);

      await expect(service.remove('project-1')).resolves.toBeUndefined();
      expect(db.project.delete).toHaveBeenCalledWith({
        where: { id: 'project-1' },
      });
    });

    it('throws NotFoundException and does not delete when the project does not exist', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(service.remove('no-existe')).rejects.toThrow(
        NotFoundException,
      );
      expect(db.project.delete).not.toHaveBeenCalled();
    });
  });

  describe('archive', () => {
    it('archives an existing project and omits the readme', async () => {
      db.project.findUnique.mockResolvedValue(project);
      const archived = { ...project, archivedAt: new Date('2026-12-28') };
      db.project.update.mockResolvedValue(archived);

      const result = await service.archive('project-1');

      expect(db.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { archivedAt: expect.any(Date) },
        omit: { readme: true },
      });
      expect(result).toEqual(archived);
    });

    it('unarchives an existing project', async () => {
      db.project.findUnique.mockResolvedValue({
        ...project,
        archivedAt: new Date('2026-12-28'),
      });
      db.project.update.mockResolvedValue({ ...project, archivedAt: null });

      const result = await service.unarchive('project-1');

      expect(db.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { archivedAt: null },
        omit: { readme: true },
      });
      expect(result.archivedAt).toBeNull();
    });

    it('throws NotFoundException and does not write when the project does not exist', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(service.archive('no-existe')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.unarchive('no-existe')).rejects.toThrow(
        NotFoundException,
      );
      expect(db.project.update).not.toHaveBeenCalled();
    });
  });

  describe('readme', () => {
    it('returns the readme of a project accessible to the user', async () => {
      db.project.findUnique.mockResolvedValue({
        ...project,
        readme: '# Nota',
      });

      await expect(service.findReadme(user, 'project-1')).resolves.toEqual({
        readme: '# Nota',
      });
      expect(access.assertProjectAccess).toHaveBeenCalledWith(
        user,
        'project-1',
      );
    });

    it('returns null when the project has no readme', async () => {
      db.project.findUnique.mockResolvedValue({ ...project, readme: null });

      await expect(service.findReadme(user, 'project-1')).resolves.toEqual({
        readme: null,
      });
    });

    it('checks the project access before updating the readme', async () => {
      db.project.findUnique.mockResolvedValue(project);
      db.project.update.mockResolvedValue({ readme: '# Nueva nota' });

      const result = await service.updateReadme(user, 'project-1', {
        readme: '# Nueva nota',
      });

      expect(access.assertProjectAccess).toHaveBeenCalledWith(
        user,
        'project-1',
      );
      expect(db.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { readme: '# Nueva nota' },
        select: { readme: true },
      });
      expect(result).toEqual({ readme: '# Nueva nota' });
    });

    it('propagates the access error and writes nothing when the member has no access', async () => {
      db.project.findUnique.mockResolvedValue(project);
      access.assertProjectAccess.mockRejectedValue(new NotFoundException());

      await expect(
        service.updateReadme(user, 'project-1', { readme: '# Hack' }),
      ).rejects.toThrow(NotFoundException);
      expect(db.project.update).not.toHaveBeenCalled();
    });

    it('clears the readme when it is deleted', async () => {
      db.project.findUnique.mockResolvedValue(project);
      db.project.update.mockResolvedValue({ id: 'project-1' });

      await expect(
        service.removeReadme(user, 'project-1'),
      ).resolves.toBeUndefined();
      expect(access.assertProjectAccess).toHaveBeenCalledWith(
        user,
        'project-1',
      );
      expect(db.project.update).toHaveBeenCalledWith({
        where: { id: 'project-1' },
        data: { readme: null },
        select: { id: true },
      });
    });

    it('throws NotFoundException and does not write when the project does not exist', async () => {
      db.project.findUnique.mockResolvedValue(null);

      await expect(
        service.updateReadme(user, 'no-existe', { readme: '# X' }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.removeReadme(user, 'no-existe'),
      ).rejects.toThrow(NotFoundException);
      expect(db.project.update).not.toHaveBeenCalled();
    });
  });
});
