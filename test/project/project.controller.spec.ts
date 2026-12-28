import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectController } from '../../src/project/project.controller.js';
import { ProjectService } from '../../src/project/project.service.js';
import { AuthGuard } from '../../src/auth/auth.guard.js';
import { RolesGuard } from '../../src/auth/roles.guard.js';
import { ROLES_KEY } from '../../src/auth/roles.decorator.js';
import { Role } from '../../src/generated/prisma/client.js';

// Avoids loading the real Prisma client
vi.mock('../generated/prisma/client', () => ({
  Role: { ADMIN: 'ADMIN', MEMBER: 'MEMBER' },
  PrismaClient: class {},
  Prisma: {},
}));

describe('ProjectController', () => {
  let controller: ProjectController;

  const projects = {
    list: vi.fn(),
    findOne: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    archive: vi.fn(),
    unarchive: vi.fn(),
    findReadme: vi.fn(),
    updateReadme: vi.fn(),
    removeReadme: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };
  const project = {
    id: 'project-1',
    tenantId: 'tenant-1',
    name: 'Tickr',
    key: 'TKR',
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const module = await Test.createTestingModule({
      controllers: [ProjectController],
      providers: [{ provide: ProjectService, useValue: projects }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(ProjectController);
  });

  describe('delegation to the service', () => {
    it('list passes pagination and returns the service response', async () => {
      const response = {
        data: [project],
        meta: { total: 1, page: 2, limit: 10 },
      };
      projects.list.mockResolvedValue(response);

      const result = await controller.list(user, { page: 2, limit: 10 });

      expect(projects.list).toHaveBeenCalledWith(user, { page: 2, limit: 10 });
      expect(result).toEqual(response);
    });

    it('findOne passes the id and returns the project', async () => {
      projects.findOne.mockResolvedValue(project);

      const result = await controller.findOne(user, 'project-1');

      expect(projects.findOne).toHaveBeenCalledWith(user, 'project-1');
      expect(result).toEqual(project);
    });

    it('create uses the tenantId of the authenticated user, not their id', async () => {
      const dto = { name: 'Tickr', key: 'TKR' };
      projects.create.mockResolvedValue(project);

      const result = await controller.create(user, dto);

      expect(projects.create).toHaveBeenCalledWith('tenant-1', dto);
      expect(result).toEqual(project);
    });

    it('update passes the id and the data', async () => {
      const dto = { name: 'Renombrado' };
      projects.update.mockResolvedValue({ ...project, ...dto });

      const result = await controller.update('project-1', dto);

      expect(projects.update).toHaveBeenCalledWith('project-1', dto);
      expect(result).toEqual({ ...project, name: 'Renombrado' });
    });

    it('remove passes the id and returns no content', async () => {
      projects.remove.mockResolvedValue(undefined);

      await expect(controller.remove('project-1')).resolves.toBeUndefined();
      expect(projects.remove).toHaveBeenCalledWith('project-1');
    });

    it('archive passes the id and returns the archived project', async () => {
      const archived = { ...project, archivedAt: new Date('2026-12-28') };
      projects.archive.mockResolvedValue(archived);

      const result = await controller.archive('project-1');

      expect(projects.archive).toHaveBeenCalledWith('project-1');
      expect(result).toEqual(archived);
    });

    it('unarchive passes the id and returns the restored project', async () => {
      const restored = { ...project, archivedAt: null };
      projects.unarchive.mockResolvedValue(restored);

      const result = await controller.unarchive('project-1');

      expect(projects.unarchive).toHaveBeenCalledWith('project-1');
      expect(result).toEqual(restored);
    });

    it('findReadme passes the user and the id', async () => {
      projects.findReadme.mockResolvedValue({ readme: '# Nota' });

      const result = await controller.findReadme(user, 'project-1');

      expect(projects.findReadme).toHaveBeenCalledWith(user, 'project-1');
      expect(result).toEqual({ readme: '# Nota' });
    });

    it('updateReadme passes the user, the id and the note', async () => {
      const dto = { readme: '# Nota' };
      projects.updateReadme.mockResolvedValue(dto);

      const result = await controller.updateReadme(user, 'project-1', dto);

      expect(projects.updateReadme).toHaveBeenCalledWith(
        user,
        'project-1',
        dto,
      );
      expect(result).toEqual(dto);
    });

    it('removeReadme passes the user and the id', async () => {
      projects.removeReadme.mockResolvedValue(undefined);

      await expect(
        controller.removeReadme(user, 'project-1'),
      ).resolves.toBeUndefined();
      expect(projects.removeReadme).toHaveBeenCalledWith(user, 'project-1');
    });

    it('propagates service errors without transforming them', async () => {
      const error = new Error('fallo');
      projects.findOne.mockRejectedValue(error);

      await expect(controller.findOne(user, 'project-1')).rejects.toBe(error);
    });
  });

  describe('declared permissions', () => {
    const rolesOf = (handler: keyof ProjectController) =>
      Reflect.getMetadata(ROLES_KEY, ProjectController.prototype[handler]);

    it.each(['create', 'update', 'remove', 'archive', 'unarchive'] as const)(
      '%s requires the ADMIN role',
      (handler) => {
        expect(rolesOf(handler)).toEqual([Role.ADMIN]);
      },
    );

    it.each([
      'list',
      'findOne',
      'findReadme',
      'updateReadme',
      'removeReadme',
    ] as const)(
      '%s is open to any member',
      (handler) => {
        expect(rolesOf(handler)).toBeUndefined();
      },
    );
  });
});
