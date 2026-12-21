import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IssueController } from '../../src/issue/issue.controller.js';
import { IssueService } from '../../src/issue/issue.service.js';
import { AuthGuard } from '../../src/auth/auth.guard.js';
import { RolesGuard } from '../../src/auth/roles.guard.js';
import { ROLES_KEY } from '../../src/auth/roles.decorator.js';
import { Role } from '../../src/generated/prisma/client.js';

// The enums must be present because the DTOs use them in @IsEnum when the module loads
vi.mock('../generated/prisma/client', () => ({
  Prisma: {},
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
}));

describe('IssueController', () => {
  let controller: IssueController;

  const issues = {
    list: vi.fn(),
    findOne: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    history: vi.fn(),
  };

  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };
  const issue = { id: 'issue-1', key: 'TKR-1', number: 1, title: 'Bug' };

  beforeEach(async () => {
    vi.resetAllMocks();

    const module = await Test.createTestingModule({
      controllers: [IssueController],
      providers: [{ provide: IssueService, useValue: issues }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(IssueController);
  });

  describe('delegation to the service', () => {
    it('list passes the whole query and returns the response', async () => {
      const query = {
        page: 2,
        limit: 10,
        projectId: 'project-1',
        status: 'OPEN',
      } as never;
      const response = {
        data: [issue],
        meta: { total: 1, page: 2, limit: 10 },
      };
      issues.list.mockResolvedValue(response);

      const result = await controller.list(user, query);

      expect(issues.list).toHaveBeenCalledWith(user, query);
      expect(result).toEqual(response);
    });

    it('findOne passes the id', async () => {
      issues.findOne.mockResolvedValue(issue);

      const result = await controller.findOne(user, 'issue-1');

      expect(issues.findOne).toHaveBeenCalledWith(user, 'issue-1');
      expect(result).toEqual(issue);
    });

    it('create passes the authenticated user and the DTO', async () => {
      const dto = { projectId: 'project-1', title: 'Bug' } as never;
      issues.create.mockResolvedValue(issue);

      const result = await controller.create(user, dto);

      expect(issues.create).toHaveBeenCalledWith(user, dto);
      expect(result).toEqual(issue);
    });

    it('update passes the user, the id and the data', async () => {
      const dto = { title: 'Nuevo' } as never;
      issues.update.mockResolvedValue({ ...issue, title: 'Nuevo' });

      const result = await controller.update(user, 'issue-1', dto);

      expect(issues.update).toHaveBeenCalledWith(user, 'issue-1', dto);
      expect(result).toEqual({ ...issue, title: 'Nuevo' });
    });

    it('remove passes the id and returns no content', async () => {
      issues.remove.mockResolvedValue(undefined);

      await expect(controller.remove(user, 'issue-1')).resolves.toBeUndefined();
      expect(issues.remove).toHaveBeenCalledWith(user, 'issue-1');
    });

    it('propagates service errors without transforming them', async () => {
      const error = new Error('fallo');
      issues.findOne.mockRejectedValue(error);

      await expect(controller.findOne(user, 'issue-1')).rejects.toBe(error);
    });
  });

  describe('declared permissions', () => {
    const rolesOf = (handler: keyof IssueController) =>
      Reflect.getMetadata(ROLES_KEY, IssueController.prototype[handler]);

    it('remove requires the ADMIN role', () => {
      expect(rolesOf('remove')).toEqual([Role.ADMIN]);
    });

    it.each(['list', 'findOne', 'create', 'update', 'history'] as const)(
      '%s is open to any member',
      (handler) => {
        expect(rolesOf(handler)).toBeUndefined();
      },
    );

    it('history passes the id and the pagination', async () => {
      const response = { data: [], meta: { total: 0, page: 1, limit: 20 } };
      issues.history.mockResolvedValue(response);

      const result = await controller.history(user, 'issue-1', {
        page: 1,
        limit: 20,
      });

      expect(issues.history).toHaveBeenCalledWith(user, 'issue-1', {
        page: 1,
        limit: 20,
      });
      expect(result).toEqual(response);
    });
  });
});
