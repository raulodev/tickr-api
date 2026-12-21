import { RequestMethod } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SubtaskController } from '../../src/subtask/subtask.controller.js';
import { SubtaskService } from '../../src/subtask/subtask.service.js';
import { AuthGuard } from '../../src/auth/auth.guard.js';
import { RolesGuard } from '../../src/auth/roles.guard.js';
import { ROLES_KEY } from '../../src/auth/roles.decorator.js';
import { Role } from '../../src/generated/prisma/client.js';

// Avoids loading the real Prisma client
vi.mock('../generated/prisma/client', () => ({
  Prisma: {},
  PrismaClient: class {},
  Role: { ADMIN: 'ADMIN', MEMBER: 'MEMBER' },
}));

describe('SubtaskController', () => {
  let controller: SubtaskController;

  const subtasks = {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };
  const subtask = {
    id: 'subtask-1',
    issueId: 'issue-1',
    content: 'Escribir tests',
    completed: false,
  };

  beforeEach(async () => {
    vi.resetAllMocks();

    const module = await Test.createTestingModule({
      controllers: [SubtaskController],
      providers: [{ provide: SubtaskService, useValue: subtasks }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(SubtaskController);
  });

  describe('delegation to the service', () => {
    it('list passes the user and the issue id', async () => {
      subtasks.list.mockResolvedValue([subtask]);

      const result = await controller.list(user, 'issue-1');

      expect(subtasks.list).toHaveBeenCalledWith(user, 'issue-1');
      expect(result).toEqual([subtask]);
    });

    it('create passes the user, the issue and the DTO', async () => {
      const dto = { content: 'Escribir tests' };
      subtasks.create.mockResolvedValue(subtask);

      const result = await controller.create(user, 'issue-1', dto);

      expect(subtasks.create).toHaveBeenCalledWith(user, 'issue-1', dto);
      expect(result).toEqual(subtask);
    });

    it('update passes the subtask id and the DTO', async () => {
      const dto = { completed: true };
      subtasks.update.mockResolvedValue({ ...subtask, completed: true });

      const result = await controller.update(user, 'subtask-1', dto);

      expect(subtasks.update).toHaveBeenCalledWith(user, 'subtask-1', dto);
      expect(result).toEqual({ ...subtask, completed: true });
    });

    it('remove passes the id and returns no content', async () => {
      subtasks.remove.mockResolvedValue(undefined);

      await expect(
        controller.remove(user, 'subtask-1'),
      ).resolves.toBeUndefined();
      expect(subtasks.remove).toHaveBeenCalledWith(user, 'subtask-1');
    });

    it('propagates service errors without transforming them', async () => {
      const error = new Error('fallo');
      subtasks.list.mockRejectedValue(error);

      await expect(controller.list(user, 'issue-1')).rejects.toBe(error);
    });
  });

  describe('routes and response codes', () => {
    const proto = SubtaskController.prototype;
    // 'path' and 'method' are the metadata keys that Nest stores with @Get, @Post, etc.
    const route = (handler: keyof SubtaskController) => ({
      path: Reflect.getMetadata('path', proto[handler]),
      method: Reflect.getMetadata('method', proto[handler]),
    });

    it('exposes the expected routes', () => {
      expect(route('list')).toEqual({
        path: 'issues/:issueId/subtasks',
        method: RequestMethod.GET,
      });
      expect(route('create')).toEqual({
        path: 'issues/:issueId/subtasks',
        method: RequestMethod.POST,
      });
      expect(route('update')).toEqual({
        path: 'subtasks/:id',
        method: RequestMethod.PATCH,
      });
      expect(route('remove')).toEqual({
        path: 'subtasks/:id',
        method: RequestMethod.DELETE,
      });
    });

    it('delete responds 204', () => {
      expect(Reflect.getMetadata('__httpCode__', proto.remove)).toBe(204);
    });
  });

  describe('declared permissions', () => {
    it.each(['list', 'create', 'update', 'remove'] as const)(
      '%s is open to any member',
      (handler) => {
        expect(
          Reflect.getMetadata(ROLES_KEY, SubtaskController.prototype[handler]),
        ).toBeUndefined();
      },
    );
  });
});
