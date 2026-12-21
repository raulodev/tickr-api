import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MetricsService } from '../../src/metrics/metrics.service.js';
import { ProjectAccessService } from '../../src/project/project-access.service.js';
import { MetricsSummaryQueryDto } from '../../src/metrics/dto/metrics-summary-query.dto.js';
import { TENANT_DB } from '../../src/prisma/tenant-db.provider.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { Role } from '../../src/generated/prisma/client.js';

vi.mock('../generated/prisma/client', () => ({
  Prisma: {},
  PrismaClient: class {},
  Role: { ADMIN: 'ADMIN', MEMBER: 'MEMBER' },
}));

const DAY = 24 * 60 * 60 * 1000;

const admin = { sub: 'admin-1', tenantId: 'tenant-1', role: Role.ADMIN };
const member = { sub: 'user-1', tenantId: 'tenant-1', role: Role.MEMBER };

const query = (overrides: Partial<MetricsSummaryQueryDto> = {}) =>
  Object.assign(new MetricsSummaryQueryDto(), overrides);

describe('MetricsService', () => {
  let service: MetricsService;

  const db = {
    issue: { groupBy: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    issueEvent: { findMany: vi.fn(), groupBy: vi.fn() },
    comment: { count: vi.fn(), findMany: vi.fn(), groupBy: vi.fn() },
    project: { findUnique: vi.fn(), findMany: vi.fn() },
  };

  const prisma = { user: { findMany: vi.fn() } };
  const access = {
    accessibleProjectIds: vi.fn(),
    assertProjectAccess: vi.fn(),
  };

  const emptyData = () => {
    db.issue.groupBy.mockResolvedValue([]);
    db.issue.count.mockResolvedValue(0);
    db.issue.findMany.mockResolvedValue([]);
    db.issueEvent.findMany.mockResolvedValue([]);
    db.issueEvent.groupBy.mockResolvedValue([]);
    db.comment.count.mockResolvedValue(0);
    db.comment.findMany.mockResolvedValue([]);
    db.comment.groupBy.mockResolvedValue([]);
    db.project.findMany.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([]);
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    emptyData();
    access.accessibleProjectIds.mockResolvedValue(null);

    const module = await Test.createTestingModule({
      providers: [
        MetricsService,
        { provide: TENANT_DB, useValue: db },
        { provide: PrismaService, useValue: prisma },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(MetricsService);
  });

  it('returns zeros and nulls when the organization has no issues', async () => {
    const result = await service.summary(admin, query());

    expect(result.issues).toEqual({
      total: 0,
      open: 0,
      inProgress: 0,
      toVerify: 0,
      closed: 0,
      completionRate: null,
    });
    expect(result.timing).toEqual({
      avgResolutionHours: null,
      avgTimeInProgressHours: null,
      avgBacklogAgeDays: null,
      oldestOpenAgeDays: null,
    });
    expect(result.risk).toEqual({
      urgentOpen: 0,
      urgentOpenRate: null,
      unassignedOpen: 0,
      stalledOpen: 0,
    });
    expect(result.activity).toEqual({
      activeMembers: 0,
      comments: 0,
      commentsPerIssue: null,
      avgFirstResponseHours: null,
    });
    expect(result.workload.byProject).toEqual([]);
    expect(result.window.days).toBe(30);
    expect(result.window.stalledDays).toBe(7);
  });

  it('computes counts, flow, timings and risk for the scope', async () => {
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms);

    db.issue.groupBy.mockResolvedValue([
      { status: 'OPEN', _count: 2 },
      { status: 'IN_PROGRESS', _count: 1 },
      { status: 'TO_VERIFY', _count: 1 },
      { status: 'DONE', _count: 1 },
    ]);
    db.issue.count.mockResolvedValue(5);
    db.issueEvent.findMany.mockImplementation(async (args: any) => {
      if (args.where?.createdAt) {
        return [{ issueId: 'i3', createdAt: ago(1 * DAY) }];
      }
      return [{ actorId: 'u1' }, { actorId: 'u2' }];
    });
    db.issue.findMany.mockImplementation(async (args: any) => {
      if (args.where?.id?.in) {
        return [{ id: 'i3', createdAt: ago(5 * DAY) }];
      }
      if (args.where?.createdAt) {
        return [{ id: 'i5', createdAt: ago(2 * DAY) }];
      }
      return [
        {
          id: 'i1',
          status: 'OPEN',
          priority: 'URGENT',
          assigneeId: 'u1',
          createdAt: ago(10 * DAY),
        },
        {
          id: 'i2',
          status: 'OPEN',
          priority: 'LOW',
          assigneeId: null,
          createdAt: ago(3 * DAY),
        },
        {
          id: 'i4',
          status: 'IN_PROGRESS',
          priority: 'MEDIUM',
          assigneeId: 'u1',
          createdAt: ago(2 * DAY),
        },
      ];
    });
    db.issueEvent.groupBy.mockImplementation(async (args: any) => {
      if (args._max) {
        return [
          { issueId: 'i1', _max: { createdAt: ago(1 * DAY) } },
          { issueId: 'i2', _max: { createdAt: ago(10 * DAY) } },
          { issueId: 'i4', _max: { createdAt: ago(1 * DAY) } },
        ];
      }
      return [{ issueId: 'i3', _min: { createdAt: ago(4 * DAY) } }];
    });
    db.issue.groupBy.mockImplementation(async (args: any) => {
      if (args.by.includes('projectId')) {
        return [
          { projectId: 'p1', status: 'OPEN', _count: 2 },
          { projectId: 'p1', status: 'IN_PROGRESS', _count: 1 },
          { projectId: 'p1', status: 'TO_VERIFY', _count: 1 },
          { projectId: 'p1', status: 'DONE', _count: 1 },
        ];
      }
      return [
        { status: 'OPEN', _count: 2 },
        { status: 'IN_PROGRESS', _count: 1 },
        { status: 'TO_VERIFY', _count: 1 },
        { status: 'DONE', _count: 1 },
      ];
    });
    db.comment.count.mockImplementation(async (args: any) =>
      args.where?.createdAt ? 3 : 8,
    );
    db.comment.findMany.mockResolvedValue([
      { authorId: 'u2' },
      { authorId: 'u3' },
    ]);
    db.comment.groupBy.mockResolvedValue([
      { issueId: 'i5', _min: { createdAt: ago(2 * DAY - 2 * 60 * 60 * 1000) } },
    ]);
    db.project.findMany.mockResolvedValue([
      { id: 'p1', name: 'Web', key: 'WEB' },
    ]);
    prisma.user.findMany.mockResolvedValue([
      { id: 'u1', name: 'Ana', email: 'ana@test.com' },
    ]);

    const result = await service.summary(admin, query());

    expect(result.issues).toEqual({
      total: 5,
      open: 2,
      inProgress: 1,
      toVerify: 1,
      closed: 1,
      completionRate: 20,
    });
    expect(result.flow).toEqual({ created: 5, closed: 1, net: 4 });
    expect(result.timing).toEqual({
      avgResolutionHours: 96,
      avgTimeInProgressHours: 72,
      avgBacklogAgeDays: 5,
      oldestOpenAgeDays: 10,
    });
    expect(result.risk).toEqual({
      urgentOpen: 1,
      urgentOpenRate: 25,
      unassignedOpen: 1,
      stalledOpen: 1,
    });
    expect(result.activity).toEqual({
      activeMembers: 3,
      comments: 3,
      commentsPerIssue: 1.6,
      avgFirstResponseHours: 2,
    });
    expect(result.workload.byProject).toEqual([
      {
        projectId: 'p1',
        name: 'Web',
        key: 'WEB',
        open: 2,
        inProgress: 1,
        toVerify: 1,
        closed: 1,
        total: 5,
      },
    ]);
    expect(result.workload.byAssignee).toEqual([
      {
        assigneeId: 'u1',
        name: 'Ana',
        email: 'ana@test.com',
        open: 1,
        inProgress: 1,
        toVerify: 0,
      },
    ]);
  });

  it('hides the workload per person from members', async () => {
    const result = await service.summary(member, query());

    expect(result.workload.byAssignee).toBeNull();
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('throws 404 when the project does not exist or belongs to another organization', async () => {
    db.project.findUnique.mockResolvedValue(null);

    await expect(
      service.summary(admin, query({ projectId: 'p-other' })),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.summary(admin, query({ projectId: 'p-other' })),
    ).rejects.toThrow('project.NOT_FOUND');
  });
});
