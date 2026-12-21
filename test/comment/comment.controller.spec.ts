import { RequestMethod } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentController } from '../../src/comment/comment.controller.js';
import { CommentService } from '../../src/comment/comment.service.js';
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

describe('CommentController', () => {
  let controller: CommentController;

  const comments = {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };
  const comment = { id: 'comment-1', issueId: 'issue-1', body: 'Hola' };

  beforeEach(async () => {
    vi.resetAllMocks();

    const module = await Test.createTestingModule({
      controllers: [CommentController],
      providers: [{ provide: CommentService, useValue: comments }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(CommentController);
  });

  describe('delegation to the service', () => {
    it('list passes the user, the issue id and the pagination', async () => {
      const response = {
        data: [comment],
        meta: { total: 1, page: 2, limit: 10 },
      };
      comments.list.mockResolvedValue(response);

      const result = await controller.list(user, 'issue-1', {
        page: 2,
        limit: 10,
      });

      expect(comments.list).toHaveBeenCalledWith(user, 'issue-1', {
        page: 2,
        limit: 10,
      });
      expect(result).toEqual(response);
    });

    it('create passes the user, the issue and the DTO', async () => {
      const dto = { body: 'Hola' };
      comments.create.mockResolvedValue(comment);

      const result = await controller.create(user, 'issue-1', dto);

      expect(comments.create).toHaveBeenCalledWith(user, 'issue-1', dto);
      expect(result).toEqual(comment);
    });

    it('update passes the user, the comment id and the DTO', async () => {
      const dto = { body: 'Editado' };
      comments.update.mockResolvedValue({ ...comment, body: 'Editado' });

      const result = await controller.update(user, 'comment-1', dto);

      expect(comments.update).toHaveBeenCalledWith(user, 'comment-1', dto);
      expect(result).toEqual({ ...comment, body: 'Editado' });
    });

    it('remove passes the user and the id, and returns no content', async () => {
      comments.remove.mockResolvedValue(undefined);

      await expect(
        controller.remove(user, 'comment-1'),
      ).resolves.toBeUndefined();
      expect(comments.remove).toHaveBeenCalledWith(user, 'comment-1');
    });

    it('propagates service errors without transforming them', async () => {
      const error = new Error('fallo');
      comments.list.mockRejectedValue(error);

      await expect(
        controller.list(user, 'issue-1', { page: 1, limit: 20 }),
      ).rejects.toBe(error);
    });
  });

  describe('routes and response codes', () => {
    const proto = CommentController.prototype;
    // 'path' and 'method' are the metadata keys that Nest stores with @Get, @Post, etc.
    const route = (handler: keyof CommentController) => ({
      path: Reflect.getMetadata('path', proto[handler]),
      method: Reflect.getMetadata('method', proto[handler]),
    });

    it('exposes the expected routes', () => {
      expect(route('list')).toEqual({
        path: 'issues/:issueId/comments',
        method: RequestMethod.GET,
      });
      expect(route('create')).toEqual({
        path: 'issues/:issueId/comments',
        method: RequestMethod.POST,
      });
      expect(route('update')).toEqual({
        path: 'comments/:id',
        method: RequestMethod.PATCH,
      });
      expect(route('remove')).toEqual({
        path: 'comments/:id',
        method: RequestMethod.DELETE,
      });
    });

    it('delete responds 204', () => {
      expect(Reflect.getMetadata('__httpCode__', proto.remove)).toBe(204);
    });
  });

  describe('declared permissions', () => {
    // Permissions depend on authorship and the service decides them, not @Roles
    it.each(['list', 'create', 'update', 'remove'] as const)(
      '%s no declara roles',
      (handler) => {
        expect(
          Reflect.getMetadata(ROLES_KEY, CommentController.prototype[handler]),
        ).toBeUndefined();
      },
    );
  });
});
