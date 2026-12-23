import { Injectable } from '@nestjs/common';
import { Tool, type McpContext } from '@nestjs/mcp';
import { ClsService } from 'nestjs-cls';
import * as z from 'zod';
import { MetricsSummaryQueryDto } from '../metrics/dto/metrics-summary-query.dto.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { userFromContext } from './user-from-context.js';

export const getMetricsSchema = z.object({
  days: z
    .number()
    .int()
    .min(1)
    .max(365)
    .default(30)
    .describe('Window size in days, from 1 to 365. Defaults to 30'),
  projectId: z
    .uuid()
    .optional()
    .describe('Optional project id (UUID) to limit the metrics to one project'),
  assigneeId: z
    .uuid()
    .optional()
    .describe('Optional user id (UUID) to limit the metrics to one assignee'),
  stalledDays: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(7)
    .describe(
      'Days without movement after which an open issue counts as stalled, from 1 to 90. Defaults to 7',
    ),
});

@Injectable()
export class MetricsMcpTools {
  constructor(
    private readonly metrics: MetricsService,
    private readonly cls: ClsService,
  ) {}

  @Tool({
    name: 'get-metrics',
    description:
      'Read a summary of the organization metrics for a time window: issue counts by status, ' +
      'completion rate, created and closed issues, workload by project (and by assignee for ' +
      'administrators), timing, risk and activity. Members only see the projects assigned to them. ' +
      'Optional filters: projectId, assigneeId, days and stalledDays.',
    inputSchema: getMetricsSchema,
    annotations: { readOnlyHint: true },
  })
  getMetrics(
    query: {
      days: number;
      projectId?: string;
      assigneeId?: string;
      stalledDays: number;
    },
    ctx: McpContext,
  ) {
    const user = userFromContext(ctx);
    const summaryQuery = query as MetricsSummaryQueryDto;

    // Tool calls do not pass through AuthGuard: set the tenant for the scoped database client.
    return this.cls.run(() => {
      this.cls.set('tenantId', user.tenantId);
      return this.metrics.summary(user, summaryQuery);
    });
  }
}
