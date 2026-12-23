import { UnauthorizedException } from '@nestjs/common';
import type { McpContext } from '@nestjs/mcp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Role } from '../../src/generated/prisma/client.js';
import { MetricsMcpTools } from '../../src/mcp/metrics.mcp-tools.js';
import { MetricsService } from '../../src/metrics/metrics.service.js';

describe('MetricsMcpTools', () => {
  let tools: MetricsMcpTools;
  const user = { sub: 'user-1', tenantId: 'tenant-1', role: Role.ADMIN };

  const metrics = { summary: vi.fn() };
  const cls = {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn(),
  };

  const ctx = (authUser: unknown = user) =>
    ({ authInfo: { extra: { user: authUser } } }) as unknown as McpContext;

  beforeEach(() => {
    vi.resetAllMocks();
    cls.run.mockImplementation((callback: () => unknown) => callback());
    tools = new MetricsMcpTools(metrics as unknown as MetricsService, cls as never);
  });

  it('returns the metrics summary for the user of the token', async () => {
    const response = { issues: { total: 3 } };
    metrics.summary.mockResolvedValue(response);

    const query = { days: 30, stalledDays: 7, projectId: 'project-1' };
    const result = await tools.getMetrics(query, ctx());

    expect(result).toBe(response);
    expect(metrics.summary).toHaveBeenCalledWith(user, query);
    expect(cls.run).toHaveBeenCalledTimes(1);
    expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('sets the tenant inside the CLS context before querying', async () => {
    metrics.summary.mockImplementation(() => {
      expect(cls.set).toHaveBeenCalledWith('tenantId', 'tenant-1');
      return Promise.resolve({});
    });

    await tools.getMetrics({ days: 7, stalledDays: 3 }, ctx());

    expect(metrics.summary).toHaveBeenCalled();
  });

  it('refuses a call without a verified user', () => {
    expect(() =>
      tools.getMetrics({ days: 30, stalledDays: 7 }, ctx(null)),
    ).toThrow(UnauthorizedException);
    expect(metrics.summary).not.toHaveBeenCalled();
  });
});
