import { Test } from '@nestjs/testing';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentService } from '../../src/comment/comment.service.js';
import { ProjectAccessService } from '../../src/project/project-access.service.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { Prisma, Role } from '../../src/generated/prisma/client.js';

// Avoids loading the real Prisma client; the service needs the error class and the Role enum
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

describe('CommentService', () => {
  let service: CommentService;

  const db = {
    comment: {
      findMany: vi.fn(),
      count: vi.fn(),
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

  const author = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };
  const admin = { sub: 'admin-1', tenantId: 'tenant-1', role: Role.ADMIN };
  const stranger = { sub: 'user-2', tenantId: 'tenant-1', role: Role.MEMBER };

  const include = { author: { select: { id: true, name: true, email: true } } };
  const commentRow = {
    id: 'comment-1',
    tenantId: 'tenant-1',
    issueId: 'issue-1',
    authorId: 'user-1',
    body: 'Hola',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    author: { id: 'user-1', name: 'Ana', email: 'ana@test.com' },
  };

  const commentWithIssue = {
    ...commentRow,
    issue: { projectId: 'project-1' },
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
        CommentService,
        { provide: TENANT_DB, useValue: db },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(CommentService);
  });

  describe('list', () => {
    it('returns the page newest first with its metadata', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.findMany.mockResolvedValue([commentRow]);
      db.comment.count.mockResolvedValue(25);

      const result = await service.list(author, 'issue-1', { page: 2, limit: 10 });

      expect(db.comment.findMany).toHaveBeenCalledWith({
        where: { issueId: 'issue-1' },
        include,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: 10,
        take: 10,
      });
      expect(db.comment.count).toHaveBeenCalledWith({
        where: { issueId: 'issue-1' },
      });
      expect(result).toEqual({
        data: [commentRow],
        meta: { total: 25, page: 2, limit: 10 },
      });
    });

    it('checks that the issue exists first', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.findMany.mockResolvedValue([]);
      db.comment.count.mockResolvedValue(0);

      await service.list(author, 'issue-1', { page: 1, limit: 20 });

      expect(db.issue.findUnique).toHaveBeenCalledWith({
        where: { id: 'issue-1' },
        select: { id: true, projectId: true },
      });
    });

    it('throws NotFoundException and does not query comments when the issue does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(
        service.list(author, 'no-existe', { page: 1, limit: 20 }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.list(author, 'no-existe', { page: 1, limit: 20 }),
      ).rejects.toThrow('issue.NOT_FOUND');
      expect(db.comment.findMany).not.toHaveBeenCalled();
      expect(db.comment.count).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    const dto = { body: 'Hola' };

    it('creates the comment with the author and organization of the authenticated user', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.create.mockResolvedValue(commentRow);

      const result = await service.create(author, 'issue-1', dto);

      expect(db.comment.create).toHaveBeenCalledWith({
        data: {
          tenantId: 'tenant-1',
          issueId: 'issue-1',
          authorId: 'user-1',
          body: 'Hola',
        },
        include,
      });
      expect(result).toEqual(commentRow);
    });

    it('uses sub as the author and tenantId as the organization, not the other way around', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.create.mockResolvedValue(commentRow);

      await service.create(
        { ...author, sub: 'other-user', tenantId: 'other-tenant' },
        'issue-1',
        dto,
      );

      expect(db.comment.create.mock.calls[0][0].data).toMatchObject({
        authorId: 'other-user',
        tenantId: 'other-tenant',
      });
    });

    it('checks the issue before writing', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.create.mockResolvedValue(commentRow);

      await service.create(author, 'issue-1', dto);

      expect(db.issue.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
        db.comment.create.mock.invocationCallOrder[0],
      );
    });

    it('throws NotFoundException and creates nothing when the issue does not exist', async () => {
      db.issue.findUnique.mockResolvedValue(null);

      await expect(service.create(author, 'no-existe', dto)).rejects.toThrow(
        NotFoundException,
      );
      expect(db.comment.create).not.toHaveBeenCalled();
    });

    it('converts P2003 (the issue disappeared during the write) into 404', async () => {
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.create.mockRejectedValue(prismaError('P2003'));

      await expect(service.create(author, 'issue-1', dto)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.create(author, 'issue-1', dto)).rejects.toThrow(
        'issue.NOT_FOUND',
      );
    });

    it('rethrows the other errors without converting them', async () => {
      const error = prismaError('P2002');
      db.issue.findUnique.mockResolvedValue({
        id: 'issue-1',
        projectId: 'project-1',
      });
      db.comment.create.mockRejectedValue(error);

      await expect(service.create(author, 'issue-1', dto)).rejects.toBe(error);
    });
  });

  describe('update', () => {
    it('the author edits the text of their comment', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);
      db.comment.update.mockResolvedValue({ ...commentRow, body: 'Editado' });

      const result = await service.update(author, 'comment-1', {
        body: 'Editado',
      });

      expect(db.comment.update).toHaveBeenCalledWith({
        where: { id: 'comment-1' },
        data: { body: 'Editado' },
        include,
      });
      expect(result.body).toBe('Editado');
    });

    it('writes only the text, even when other fields arrive', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);
      db.comment.update.mockResolvedValue(commentRow);

      await service.update(author, 'comment-1', {
        body: 'Editado',
        authorId: 'other-user',
        issueId: 'other-issue',
        tenantId: 'other-tenant',
      } as never);

      expect(db.comment.update.mock.calls[0][0].data).toEqual({
        body: 'Editado',
      });
    });

    it('throws ForbiddenException when another member edits it, and writes nothing', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);

      await expect(
        service.update(stranger, 'comment-1', { body: 'hack' }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.update(stranger, 'comment-1', { body: 'hack' }),
      ).rejects.toThrow('comment.EDIT_NOT_ALLOWED');
      expect(db.comment.update).not.toHaveBeenCalled();
    });

    it('not even an admin can edit the comment of another user', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);

      await expect(
        service.update(admin, 'comment-1', { body: 'hack' }),
      ).rejects.toThrow(ForbiddenException);
      expect(db.comment.update).not.toHaveBeenCalled();
    });

    it('throws NotFoundException and writes nothing when the comment does not exist', async () => {
      db.comment.findUnique.mockResolvedValue(null);

      await expect(
        service.update(author, 'no-existe', { body: 'x' }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.update(author, 'no-existe', { body: 'x' }),
      ).rejects.toThrow('comment.NOT_FOUND');
      expect(db.comment.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('the author deletes their comment', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);
      db.comment.delete.mockResolvedValue(commentRow);

      await expect(
        service.remove(author, 'comment-1'),
      ).resolves.toBeUndefined();
      expect(db.comment.delete).toHaveBeenCalledWith({
        where: { id: 'comment-1' },
      });
    });

    it('an admin can delete the comment of another user (moderation)', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);
      db.comment.delete.mockResolvedValue(commentRow);

      await expect(service.remove(admin, 'comment-1')).resolves.toBeUndefined();
      expect(db.comment.delete).toHaveBeenCalledWith({
        where: { id: 'comment-1' },
      });
    });

    it('throws ForbiddenException when another member tries to delete it, and deletes nothing', async () => {
      db.comment.findUnique.mockResolvedValue(commentWithIssue);

      await expect(service.remove(stranger, 'comment-1')).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.remove(stranger, 'comment-1')).rejects.toThrow(
        'comment.DELETE_NOT_ALLOWED',
      );
      expect(db.comment.delete).not.toHaveBeenCalled();
    });

    it('throws NotFoundException and deletes nothing when the comment does not exist', async () => {
      db.comment.findUnique.mockResolvedValue(null);

      await expect(service.remove(admin, 'no-existe')).rejects.toThrow(
        NotFoundException,
      );
      expect(db.comment.delete).not.toHaveBeenCalled();
    });
  });
});
