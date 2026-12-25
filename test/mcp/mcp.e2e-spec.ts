import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { McpHttpService } from '@nestjs/mcp';
import { connectMcpClient } from '@nestjs/mcp/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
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

    await prisma.project.update({
      where: { id: project.body.id },
      data: { issueCounter: 3 },
    });

    return { token, tenantId, projectId: project.body.id as string };
  };

  const connectConfirmingClient = async (
    token: string,
    decision: 'accept' | 'decline' = 'accept',
  ) => {
    await app.init();
    const http = app.get(McpHttpService, { strict: false });
    const transport = new StreamableHTTPClientTransport(
      new URL('http://localhost/mcp'),
      {
        fetch: (input, init) => {
          const request = new Request(input, init);
          if (!request.headers.has('host')) {
            request.headers.set('host', new URL(request.url).host);
          }
          const { pathname, search } = new URL(request.url);
          const platformRequest = {
            method: request.method,
            url: pathname + search,
            headers: Object.fromEntries(request.headers),
          };
          return http.fetch(request, { platformRequest });
        },
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      },
    );
    const confirmations: string[] = [];
    const client = new Client(
      { name: 'tickr-write-test', version: '0.0.0' },
      {
        capabilities: { elicitation: {} },
        versionNegotiation: { mode: { pin: '2026-07-28' } },
      },
    );
    client.setRequestHandler('elicitation/create', async (request) => {
      confirmations.push(request.params.message);
      return decision === 'accept'
        ? { action: 'accept' as const, content: { confirm: true } }
        : { action: 'decline' as const };
    });
    await client.connect(transport);
    return { client, confirmations };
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
          'create-issue',
          'add-comment',
          'change-issue-status',
        ]),
      );
      expect(
        tools.find((tool) => tool.name === 'create-issue')?.annotations
          ?.readOnlyHint,
      ).toBe(false);
      expect(
        tools.find((tool) => tool.name === 'create-issue')?.annotations
          ?.destructiveHint,
      ).toBe(false);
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

  it('creates an issue only after the user confirms', async () => {
    const { token, projectId } = await setup();
    const { client, confirmations } = await connectConfirmingClient(token);
    try {
      const result = await client.callTool({
        name: 'create-issue',
        arguments: {
          projectId,
          title: 'Created from MCP',
          priority: 'HIGH',
        },
      });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body).toMatchObject({
        key: 'MCP-4',
        title: 'Created from MCP',
        status: 'OPEN',
        priority: 'HIGH',
      });
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]).toContain('Created from MCP');
      const stored = await prisma.issue.findUniqueOrThrow({
        where: { id: body.id },
      });
      expect(stored.reporterId).toBeTruthy();
    } finally {
      await client.close();
    }
  });

  it('does not write when the user declines the confirmation', async () => {
    const { token, projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
    const { client, confirmations } = await connectConfirmingClient(
      token,
      'decline',
    );
    try {
      const created = await client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Not created' },
      });
      expect(created.isError).toBe(true);
      expect(await prisma.issue.count({ where: { projectId } })).toBe(3);

      const commented = await client.callTool({
        name: 'add-comment',
        arguments: { issueId: issue.id, body: 'Not posted' },
      });
      expect(commented.isError).toBe(true);
      expect(await prisma.comment.count({ where: { issueId: issue.id } })).toBe(0);

      const changed = await client.callTool({
        name: 'change-issue-status',
        arguments: { issueId: issue.id, status: 'DONE' },
      });
      expect(changed.isError).toBe(true);
      expect(
        (await prisma.issue.findUniqueOrThrow({ where: { id: issue.id } }))
          .status,
      ).toBe('OPEN');
      expect(confirmations).toHaveLength(3);
    } finally {
      await client.close();
    }
  });

  it('uses confirm: true when the client does not support elicitation', async () => {
    const { token, projectId } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const pending = await client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Without elicitation' },
      });
      expect(pending.isError).toBe(true);
      expect(
        (pending.content as { type: string; text: string }[])[0].text,
      ).toContain('confirm to true');
      expect(await prisma.issue.count({ where: { projectId } })).toBe(3);

      const created = await client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Without elicitation', confirm: true },
      });
      expect(created.isError).toBeFalsy();
      const body = JSON.parse(
        (created.content as { type: string; text: string }[])[0].text,
      );
      expect(body).toMatchObject({ key: 'MCP-4', title: 'Without elicitation' });
    } finally {
      await client.close();
    }
  });

  it('uses confirm: true with a legacy protocol client', async () => {
    const { token, projectId } = await setup();
    const client = await connectMcpClient(app, { token, era: 'legacy' });
    try {
      const pending = await client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Legacy client' },
      });
      expect(pending.isError).toBe(true);
      expect(await prisma.issue.count({ where: { projectId } })).toBe(3);

      const created = await client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Legacy client', confirm: true },
      });
      expect(created.isError).toBeFalsy();
      const body = JSON.parse(
        (created.content as { type: string; text: string }[])[0].text,
      );
      expect(body).toMatchObject({ key: 'MCP-4', title: 'Legacy client' });
    } finally {
      await client.close();
    }
  });

  it('adds a comment and changes the status after confirmation', async () => {
    const { token, projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
    const { client } = await connectConfirmingClient(token);
    try {
      const commented = await client.callTool({
        name: 'add-comment',
        arguments: { issueId: issue.id, body: 'From MCP' },
      });
      expect(commented.isError).toBeFalsy();
      const commentBody = JSON.parse(
        (commented.content as { type: string; text: string }[])[0].text,
      );
      expect(commentBody).toMatchObject({
        body: 'From MCP',
        author: { email: 'admin@test.com' },
      });

      const changed = await client.callTool({
        name: 'change-issue-status',
        arguments: { issueId: issue.id, status: 'TO_VERIFY' },
      });
      expect(changed.isError).toBeFalsy();
      const changedBody = JSON.parse(
        (changed.content as { type: string; text: string }[])[0].text,
      );
      expect(changedBody).toMatchObject({
        id: issue.id,
        status: 'TO_VERIFY',
      });

      const history = await prisma.issueEvent.findMany({
        where: { issueId: issue.id, type: 'STATUS_CHANGED' },
      });
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        oldValue: 'OPEN',
        newValue: 'TO_VERIFY',
      });
    } finally {
      await client.close();
    }
  });

  it('enforces role and project access before asking for confirmation', async () => {
    const { projectId } = await setup();
    const anaOwnToken = await loginUser('ana@test.com');
    const adminToken = await loginUser('admin@test.com');
    const { tenantId } = (
      await api().get('/api/auth/me').set(bearer(adminToken)).expect(200)
    ).body;
    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminToken))
      .send({ email: 'ana@test.com' })
      .expect(201);
    const anaToken = (
      await api()
        .post('/api/auth/switch-tenant')
        .set(bearer(anaOwnToken))
        .send({ tenantId })
        .expect(200)
    ).body.access_token as string;
    const anaId = (
      await api().get('/api/auth/me').set(bearer(anaToken)).expect(200)
    ).body.sub as string;
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });

    const denied = await connectConfirmingClient(anaToken);
    try {
      const create = await denied.client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Forbidden issue' },
      });
      expect(create.isError).toBe(true);
      const comment = await denied.client.callTool({
        name: 'add-comment',
        arguments: { issueId: issue.id, body: 'Forbidden comment' },
      });
      expect(comment.isError).toBe(true);
      const status = await denied.client.callTool({
        name: 'change-issue-status',
        arguments: { issueId: issue.id, status: 'DONE' },
      });
      expect(status.isError).toBe(true);
      expect(denied.confirmations).toHaveLength(0);
    } finally {
      await denied.client.close();
    }

    await api()
      .put(`/api/tenants/current/members/${anaId}/projects`)
      .set(bearer(adminToken))
      .send({ projectIds: [projectId] })
      .expect(200);

    const allowed = await connectConfirmingClient(anaToken);
    try {
      const created = await allowed.client.callTool({
        name: 'create-issue',
        arguments: { projectId, title: 'Member issue' },
      });
      expect(created.isError).toBeFalsy();
      expect(allowed.confirmations).toHaveLength(1);
    } finally {
      await allowed.client.close();
    }
  });

  it('lists the project resource template and reads a project resource', async () => {
    const { token, projectId } = await setup();
    const client = await connectMcpClient(app, { token });
    try {
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resourceTemplates).toEqual([
        expect.objectContaining({
          name: 'project',
          uriTemplate: 'tickr://projects/{id}',
        }),
      ]);

      const result = await client.readResource({
        uri: `tickr://projects/${projectId}`,
      });
      expect(result.contents).toHaveLength(1);
      expect(result.contents[0].mimeType).toBe('application/json');
      const body = JSON.parse(
        (result.contents[0] as { type: string; text: string }).text,
      );
      expect(body).toMatchObject({
        id: projectId,
        key: 'MCP',
        name: 'MCP Project',
      });

      await expect(
        client.readResource({ uri: 'tickr://projects/not-a-uuid' }),
      ).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  it('lists the draft-issue-reply prompt and builds it from the issue', async () => {
    const { token, projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
    await api()
      .post(`/api/issues/${issue.id}/comments`)
      .set(bearer(token))
      .send({ body: 'First comment' })
      .expect(201);
    const client = await connectMcpClient(app, { token });
    try {
      const { prompts } = await client.listPrompts();
      expect(prompts).toEqual([
        expect.objectContaining({
          name: 'draft-issue-reply',
          arguments: expect.arrayContaining([
            expect.objectContaining({ name: 'issueId', required: true }),
            expect.objectContaining({ name: 'instructions', required: false }),
          ]),
        }),
      ]);

      const result = await client.getPrompt({
        name: 'draft-issue-reply',
        arguments: { issueId: issue.id },
      });
      const text = (result.messages[0].content as { type: string; text: string })
        .text;
      expect(result.messages[0].role).toBe('user');
      expect(text).toContain('Issue: MCP-1 - Open one');
      expect(text).toContain('First comment');
      expect(text).toContain('Draft a reply to this issue as a comment.');
    } finally {
      await client.close();
    }
  });

  it('hides the project resource and prompt from a member without access', async () => {
    const { projectId } = await setup();
    const issue = await prisma.issue.findFirstOrThrow({
      where: { projectId, number: 1 },
    });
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
      await expect(
        client.readResource({ uri: `tickr://projects/${projectId}` }),
      ).rejects.toThrow();
      await expect(
        client.getPrompt({
          name: 'draft-issue-reply',
          arguments: { issueId: issue.id },
        }),
      ).rejects.toThrow();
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
