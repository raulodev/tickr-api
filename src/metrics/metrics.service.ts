import { Injectable, NotFoundException } from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import { Prisma, Role } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';
import { MetricsSummaryQueryDto } from './dto/metrics-summary-query.dto.js';
import { ProjectAccessService } from '../project/project-access.service.js';
import {
  MetricsAssigneeWorkloadDto,
  MetricsProjectWorkloadDto,
  MetricsSummaryResponseDto,
} from './dto/metrics-summary-response.dto.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Rounds to one decimal place; averages and percentages are easier to read this way. */
const round1 = (value: number) => Math.round(value * 10) / 10;

const average = (values: number[]): number | null =>
  values.length === 0
    ? null
    : round1(values.reduce((sum, value) => sum + value, 0) / values.length);

const ratio = (part: number, total: number): number | null =>
  total === 0 ? null : round1((part / total) * 100);

@Injectable()
export class MetricsService {
  constructor(
    @InjectTenantDb() private db: ScopedPrismaClient,
    private prisma: PrismaService, // User has no tenant scoping: query it by ids already filtered
    private access: ProjectAccessService,
  ) {}

  async summary(
    user: AuthUser,
    query: MetricsSummaryQueryDto,
  ): Promise<MetricsSummaryResponseDto> {
    const now = new Date();
    const from = new Date(now.getTime() - query.days * DAY);
    const stalledCutoff = new Date(now.getTime() - query.stalledDays * DAY);

    if (query.projectId) await this.assertProject(user, query.projectId);

    const allowed = await this.access.accessibleProjectIds(user);
    const projectScope: Prisma.IssueWhereInput = query.projectId
      ? { projectId: query.projectId }
      : allowed === null
        ? {}
        : { projectId: { in: allowed } };
    const scope: Prisma.IssueWhereInput = {
      ...projectScope,
      ...(query.assigneeId ? { assigneeId: query.assigneeId } : {}),
    };
    const openWhere: Prisma.IssueWhereInput = {
      ...scope,
      status: { not: 'DONE' },
    };

    const [
      statusGroups,
      projectGroups,
      createdInWindow,
      closedEvents,
      openIssues,
      totalComments,
      commentsInWindow,
      eventActors,
      commentAuthors,
    ] = await Promise.all([
      this.db.issue.groupBy({ by: ['status'], where: scope, _count: true }),
      this.db.issue.groupBy({
        by: ['projectId', 'status'],
        where: scope,
        _count: true,
      }),
      this.db.issue.count({ where: { ...scope, createdAt: { gte: from } } }),
      // An issue closed in the window: its last status event to DONE
      this.db.issueEvent.findMany({
        where: {
          type: 'STATUS_CHANGED',
          newValue: 'DONE',
          createdAt: { gte: from },
          issue: scope,
        },
        select: { issueId: true, createdAt: true },
      }),
      this.db.issue.findMany({
        where: openWhere,
        select: {
          id: true,
          status: true,
          priority: true,
          assigneeId: true,
          createdAt: true,
        },
      }),
      this.db.comment.count({ where: { issue: scope } }),
      this.db.comment.count({
        where: { createdAt: { gte: from }, issue: scope },
      }),
      this.db.issueEvent.findMany({
        where: { createdAt: { gte: from }, issue: scope },
        select: { actorId: true },
        distinct: ['actorId'],
      }),
      this.db.comment.findMany({
        where: { createdAt: { gte: from }, issue: scope },
        select: { authorId: true },
        distinct: ['authorId'],
      }),
    ]);

    const statusCount = new Map(statusGroups.map((g) => [g.status, g._count]));
    const open = statusCount.get('OPEN') ?? 0;
    const inProgress = statusCount.get('IN_PROGRESS') ?? 0;
    const toVerify = statusCount.get('TO_VERIFY') ?? 0;
    const closed = statusCount.get('DONE') ?? 0;
    const total = open + inProgress + toVerify + closed;

    // Date of the last close per issue inside the window
    const closedAt = new Map<string, Date>();
    for (const event of closedEvents) {
      const current = closedAt.get(event.issueId);
      if (!current || event.createdAt > current)
        closedAt.set(event.issueId, event.createdAt);
    }
    const closedIssueIds = [...closedAt.keys()];

    const openIssueIds = openIssues.map((issue) => issue.id);
    const urgentOpen = openIssues.filter((i) => i.priority === 'URGENT').length;
    const unassignedOpen = openIssues.filter((i) => !i.assigneeId).length;

    const [closedIssues, progressEvents, latestOpenEvents, createdIssues] =
      await Promise.all([
        closedIssueIds.length
          ? this.db.issue.findMany({
              where: { id: { in: closedIssueIds } },
              select: { id: true, createdAt: true },
            })
          : Promise.resolve([]),
        closedIssueIds.length
          ? this.db.issueEvent.groupBy({
              by: ['issueId'],
              where: {
                issueId: { in: closedIssueIds },
                type: 'STATUS_CHANGED',
                newValue: 'IN_PROGRESS',
              },
              _min: { createdAt: true },
            })
          : Promise.resolve([]),
        openIssueIds.length
          ? this.db.issueEvent.groupBy({
              by: ['issueId'],
              where: { issueId: { in: openIssueIds } },
              _max: { createdAt: true },
            })
          : Promise.resolve([]),
        this.db.issue.findMany({
          where: { ...scope, createdAt: { gte: from } },
          select: { id: true, createdAt: true },
        }),
      ]);

    // First response: first comment of each issue created in the window
    const firstComments = createdIssues.length
      ? await this.db.comment.groupBy({
          by: ['issueId'],
          where: { issueId: { in: createdIssues.map((i) => i.id) } },
          _min: { createdAt: true },
        })
      : [];
    const firstCommentAt = new Map(
      firstComments.map((g) => [g.issueId, g._min.createdAt]),
    );

    const createdById = new Map(createdIssues.map((i) => [i.id, i.createdAt]));
    const firstResponseHours: number[] = [];
    for (const [issueId, commentAt] of firstCommentAt) {
      const issueCreatedAt = createdById.get(issueId);
      if (!commentAt || !issueCreatedAt || commentAt < issueCreatedAt) continue;
      firstResponseHours.push(
        (commentAt.getTime() - issueCreatedAt.getTime()) / HOUR,
      );
    }

    const resolutionHours = closedIssues.flatMap((issue) => {
      const closedAtDate = closedAt.get(issue.id);
      return closedAtDate
        ? [(closedAtDate.getTime() - issue.createdAt.getTime()) / HOUR]
        : [];
    });

    const progressStarts = new Map(
      progressEvents.map((g) => [g.issueId, g._min.createdAt]),
    );
    const inProgressHours: number[] = [];
    for (const [issueId, start] of progressStarts) {
      const end = closedAt.get(issueId);
      if (!start || !end || end <= start) continue;
      inProgressHours.push((end.getTime() - start.getTime()) / HOUR);
    }

    const backlogAgeDays = openIssues.map(
      (issue) => (now.getTime() - issue.createdAt.getTime()) / DAY,
    );

    const latestEventAt = new Map(
      latestOpenEvents.map((g) => [g.issueId, g._max.createdAt]),
    );
    const stalledOpen = openIssues.filter((issue) => {
      const last = latestEventAt.get(issue.id);
      return !last || last < stalledCutoff;
    }).length;

    // Workload per project: projects with issues in the queried scope
    const projectIds = [...new Set(projectGroups.map((g) => g.projectId))];
    const projects = projectIds.length
      ? await this.db.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, name: true, key: true },
        })
      : [];
    const byProject: MetricsProjectWorkloadDto[] = projects
      .map((project) => {
        const groups = projectGroups.filter((g) => g.projectId === project.id);
        const count = (status: string) =>
          groups.find((g) => g.status === status)?._count ?? 0;
        const openCount = count('OPEN');
        const inProgressCount = count('IN_PROGRESS');
        const toVerifyCount = count('TO_VERIFY');
        const closedCount = count('DONE');
        return {
          projectId: project.id,
          name: project.name,
          key: project.key,
          open: openCount,
          inProgress: inProgressCount,
          toVerify: toVerifyCount,
          closed: closedCount,
          total: openCount + inProgressCount + toVerifyCount + closedCount,
        };
      })
      .sort((a, b) => b.total - a.total);

    // Workload per person: only administrators see the split between members
    let byAssignee: MetricsAssigneeWorkloadDto[] | null = null;
    if (user.role === Role.ADMIN) {
      const perAssignee = new Map<
        string,
        { open: number; inProgress: number; toVerify: number }
      >();
      for (const issue of openIssues) {
        if (!issue.assigneeId) continue;
        const entry = perAssignee.get(issue.assigneeId) ?? {
          open: 0,
          inProgress: 0,
          toVerify: 0,
        };
        if (issue.status === 'OPEN') entry.open += 1;
        else if (issue.status === 'TO_VERIFY') entry.toVerify += 1;
        else entry.inProgress += 1;
        perAssignee.set(issue.assigneeId, entry);
      }

      const assigneeIds = [...perAssignee.keys()];
      const users = assigneeIds.length
        ? await this.prisma.user.findMany({
            where: { id: { in: assigneeIds } },
            select: { id: true, name: true, email: true },
          })
        : [];

      byAssignee = users
        .map((member) => ({
          assigneeId: member.id,
          name: member.name,
          email: member.email,
          ...(perAssignee.get(member.id) ?? {
            open: 0,
            inProgress: 0,
            toVerify: 0,
          }),
        }))
        .sort(
          (a, b) =>
            b.open +
            b.inProgress +
            b.toVerify -
            (a.open + a.inProgress + a.toVerify),
        );
    }

    const activeMembers = new Set([
      ...eventActors.map((event) => event.actorId),
      ...commentAuthors.map((comment) => comment.authorId),
    ]).size;

    return {
      generatedAt: now,
      window: {
        days: query.days,
        from,
        to: now,
        stalledDays: query.stalledDays,
      },
      scope: {
        projectId: query.projectId ?? null,
        assigneeId: query.assigneeId ?? null,
      },
      issues: {
        total,
        open,
        inProgress,
        toVerify,
        closed,
        completionRate: ratio(closed, total),
      },
      flow: {
        created: createdInWindow,
        closed: closedIssueIds.length,
        net: createdInWindow - closedIssueIds.length,
      },
      workload: { byProject, byAssignee },
      timing: {
        avgResolutionHours: average(resolutionHours),
        avgTimeInProgressHours: average(inProgressHours),
        avgBacklogAgeDays: average(backlogAgeDays),
        oldestOpenAgeDays:
          backlogAgeDays.length === 0
            ? null
            : round1(Math.max(...backlogAgeDays)),
      },
      risk: {
        urgentOpen,
        urgentOpenRate: ratio(urgentOpen, total - closed),
        unassignedOpen,
        stalledOpen,
      },
      activity: {
        activeMembers,
        comments: commentsInWindow,
        commentsPerIssue: total === 0 ? null : round1(totalComments / total),
        avgFirstResponseHours: average(firstResponseHours),
      },
    };
  }

  private async assertProject(user: AuthUser, projectId: string) {
    const project = await this.db.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException(t('project.NOT_FOUND'));
    await this.access.assertProjectAccess(user, projectId);
  }
}
