import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { connectMcpClient } from '@nestjs/mcp/testing';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { setupApp } from '../../src/setup-app.js';

const { getProvider, isCredentialsValid } = vi.hoisted(() => {
  const isCredentialsValid = vi.fn();
  return {
    isCredentialsValid,
    getProvider: vi.fn(() => ({ isCredentialsValid })),
  };
});

vi.mock('../../src/auth/providers/auth-provider.factory.js', () => ({
  AuthProviderFactory: { getProvider },
}));

describe('MCP server (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  const loginUser = async (email: string) => {
    const login = await api()
      .post('/api/auth/login')
      .send({
        email,
        provider: 'GITHUB',
        oAuthToken: 'mock-oauth-token',
        name: 'Test User',
      })
      .expect(200);
    return login.body.access_token as string;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    getProvider.mockReturnValue({ isCredentialsValid });
    isCredentialsValid.mockResolvedValue(true);
    await prisma.issue.deleteMany();
    await prisma.project.deleteMany();
    await prisma.membership.deleteMany();
    await prisma.user.deleteMany();
    await prisma.tenant.deleteMany();
  });

  afterAll(async () => {
    await app.close();
  });

  const setup = async () => {
    const token = await loginUser('admin@test.com');
    const me = await api().get('/api/auth/me').set(bearer(token)).expect(200);
    const tenantId = me.body.tenantId as string;
    const userId = me.body.sub as string;

    const project = await api()
      .post('/api/projects')
      .set(bearer(token))
      .send({ name: 'MCP Project', key: 'MCP' })
      .expect(201);

    await prisma.issue.createMany({
      data: [
        {
          tenantId,
          projectId: project.body.id,
          number: 1,
          title: 'Open one',
          status: 'OPEN',
          reporterId: userId,
        },
        {
          tenantId,
          projectId: project.body.id,
          number: 2,
          title: 'Done one',
          status: 'DONE',
          reporterId: userId,
        },
        {
          tenantId,
          projectId: project.body.id,
          number: 3,
          title: 'Open two',
          status: 'IN_PROGRESS',
          reporterId: userId,
        },
      ],
    });

    return { token, tenantId, projectId: project.body.id as string };
  };

  it('lists the initial tool', async () => {
    const { token } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining([
          'list-projects',
          'list-members',
          'list-open-issues',
          'get-issue',
          'get-issue-history',
          'list-comments',
          'list-subtasks',
          'search-issues',
          'get-metrics',
        ]),
      );
    } finally {
      await client.close();
    }
  });

  it('returns only the open issues of the requested project', async () => {
    const { token, projectId } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'list-open-issues',
        arguments: { projectId },
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject({
        key: 'MCP-1',
        title: 'Open one',
        status: 'OPEN',
      });
      expect(body.meta).toEqual({ total: 1, page: 1, limit: 20 });
    } finally {
      await client.close();
    }
  });

  it('lists the projects the user can access in the organization', async () => {
    const { token, projectId } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'list-projects',
        arguments: {},
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.data).toEqual([
        expect.objectContaining({ id: projectId, key: 'MCP', name: 'MCP Project' }),
      ]);
      expect(body.meta).toEqual({ total: 1, page: 1, limit: 20 });
    } finally {
      await client.close();
    }
  });

  it('hides the projects of the organization from a member without access', async () => {
    const { projectId } = await setup();
    const anaOwnToken = await loginUser('ana@test.com');

    const adminToken = await loginUser('admin@test.com');
    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminToken))
      .send({ email: 'ana@test.com' })
      .expect(201);
    const { tenantId } = (
      await api().get('/api/auth/me').set(bearer(adminToken)).expect(200)
    ).body;
    const anaToken = (
      await api()
        .post('/api/auth/switch-tenant')
        .set(bearer(anaOwnToken))
        .send({ tenantId })
        .expect(200)
    ).body.access_token as string;

    const client = await connectMcpClient(app, { token: anaToken });
    try {
      const result = await client.callTool({
        name: 'list-projects',
        arguments: {},
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.data.map((project: { id: string }) => project.id)).not.toContain(
        projectId,
      );
    } finally {
      await client.close();
    }
  });

  it('reads one issue with its description', async () => {
    const { token, projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'get-issue',
        arguments: { issueId: issue.id },
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body).toMatchObject({
        id: issue.id,
        key: 'MCP-1',
        title: 'Open one',
        status: 'OPEN',
      });
      expect(body).toHaveProperty('description');
    } finally {
      await client.close();
    }
  });

  it('lists the comments and subtasks of an issue', async () => {
    const { token, projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
    await api()
      .post(`/api/issues/${issue.id}/comments`)
      .set(bearer(token))
      .send({ body: 'First comment' })
      .expect(201);
    await api()
      .post(`/api/issues/${issue.id}/subtasks`)
      .set(bearer(token))
      .send({ content: 'First subtask' })
      .expect(201);

    const client = await connectMcpClient(app, { token });
    try {
      const comments = await client.callTool({
        name: 'list-comments',
        arguments: { issueId: issue.id },
      });
      expect(comments.isError).toBeFalsy();
      const commentsBody = JSON.parse(
        (comments.content as { type: string; text: string }[])[0].text,
      );
      expect(commentsBody.data).toHaveLength(1);
      expect(commentsBody.data[0]).toMatchObject({
        body: 'First comment',
        author: { email: 'admin@test.com' },
      });
      expect(commentsBody.meta).toEqual({ total: 1, page: 1, limit: 20 });

      const subtasks = await client.callTool({
        name: 'list-subtasks',
        arguments: { issueId: issue.id },
      });
      expect(subtasks.isError).toBeFalsy();
      const subtasksBody = JSON.parse(
        (subtasks.content as { type: string; text: string }[])[0].text,
      );
      expect(subtasksBody).toEqual([
        expect.objectContaining({ content: 'First subtask', completed: false }),
      ]);
    } finally {
      await client.close();
    }
  });

  it('reads the history of an issue', async () => {
    const { token, tenantId, projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
    const user = await prisma.user.findFirstOrThrow({
      where: { email: 'admin@test.com' },
    });
    await prisma.issueEvent.create({
      data: { tenantId, issueId: issue.id, actorId: user.id, type: 'CREATED' },
    });

    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'get-issue-history',
        arguments: { issueId: issue.id },
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.data).toEqual([
        expect.objectContaining({
          type: 'CREATED',
          actor: expect.objectContaining({ email: 'admin@test.com' }),
        }),
      ]);
      expect(body.meta).toEqual({ total: 1, page: 1, limit: 20 });
    } finally {
      await client.close();
    }
  });

  it('searches issues by text and filters', async () => {
    const { token } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'search-issues',
        arguments: { q: 'Open', status: 'OPEN' },
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.data).toHaveLength(1);
      expect(body.data[0]).toMatchObject({ key: 'MCP-1', title: 'Open one' });
      expect(body.meta).toEqual({ total: 1, page: 1, limit: 20 });
      expect(body.data[0]).not.toHaveProperty('description');
    } finally {
      await client.close();
    }
  });

  it('lists the members of the organization', async () => {
    const { token, tenantId } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'list-members',
        arguments: {},
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body).toEqual([
        expect.objectContaining({
          email: 'admin@test.com',
          role: 'ADMIN',
        }),
      ]);
      expect(tenantId).toBeTruthy();
    } finally {
      await client.close();
    }
  });

  it('reads the metrics summary of the organization', async () => {
    const { token, projectId } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'get-metrics',
        arguments: { days: 30, projectId },
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.scope).toEqual({ projectId, assigneeId: null });
      expect(body.window).toMatchObject({ days: 30, stalledDays: 7 });
      expect(body.issues).toMatchObject({ total: 3, open: 1, inProgress: 1, closed: 1 });
    } finally {
      await client.close();
    }
  });

  it('reports a project without access as not found for a member', async () => {
    const { projectId } = await setup();
    const anaOwnToken = await loginUser('ana@test.com');

    const adminToken = await loginUser('admin@test.com');
    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminToken))
      .send({ email: 'ana@test.com' })
      .expect(201);
    const { tenantId } = (
      await api().get('/api/auth/me').set(bearer(adminToken)).expect(200)
    ).body;
    const anaToken = (
      await api()
        .post('/api/auth/switch-tenant')
        .set(bearer(anaOwnToken))
        .send({ tenantId })
        .expect(200)
    ).body.access_token as string;

    const client = await connectMcpClient(app, { token: anaToken });
    try {
      const result = await client.callTool({
        name: 'list-open-issues',
        arguments: { projectId },
      });
      expect(result.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('refuses calls without a token or with an invalid token', async () => {
    const { token } = await setup();
    await expect(connectMcpClient(app)).rejects.toThrow();
    await expect(connectMcpClient(app, { token: 'not-a-token' })).rejects.toThrow();
    await expect(
      connectMcpClient(app, { token: token.slice(0, -2) + 'xx' }),
    ).rejects.toThrow();
  });

  it('returns a validation error for invalid arguments', async () => {
    const { token } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const result = await client.callTool({
        name: 'list-open-issues',
        arguments: { projectId: 'not-a-uuid' },
      });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        { type: 'text', text: expect.stringContaining('Input validation error') },
      ]);
    } finally {
      await client.close();
    }
  });

  it('answers HTTP requests without a token with 401 and the metadata challenge', async () => {
    const response = await api()
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });

    expect(response.status).toBe(401);
    expect(response.headers['www-authenticate']).toContain('resource_metadata=');
  });
});
