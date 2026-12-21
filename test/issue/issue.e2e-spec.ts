import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { I18nValidationExceptionFilter, I18nValidationPipe } from 'nestjs-i18n';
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

describe('Issues (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => api().get('/api/auth/me').set(bearer(token));

  const loginUser = async (email: string) => {
    const res = await api()
      .post('/api/auth/login')
      .send({
        email,
        provider: 'GITHUB',
        oAuthToken: 'mock-oauth-token',
        name: 'Test User',
      })
      .expect(200);
    return res.body.access_token as string;
  };

  const createProject = (token: string, name: string, key: string) =>
    api().post('/api/projects').set(bearer(token)).send({ name, key });

  const createIssue = (token: string, body: Record<string, unknown>) =>
    api().post('/api/issues').set(bearer(token)).send(body);

  /** Org A (admin + Ana as member) and org B (admin), with a project in each one */
  const setup = async () => {
    const adminA = await loginUser('admin-a@test.com');
    const adminB = await loginUser('admin-b@test.com');
    const anaOwn = await loginUser('ana@test.com');

    const { tenantId: tenantA } = (await me(adminA).expect(200)).body;
    const { tenantId: tenantB, sub: adminBId } = (await me(adminB).expect(200))
      .body;
    const { sub: anaId } = (await me(anaOwn).expect(200)).body;

    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminA))
      .send({ email: 'ana@test.com' })
      .expect(201);
    const memberA = (
      await api()
        .post('/api/auth/switch-tenant')
        .set(bearer(anaOwn))
        .send({ tenantId: tenantA })
        .expect(200)
    ).body.access_token as string;

    const projectA = (await createProject(adminA, 'Tickr', 'TKR').expect(201))
      .body.id as string;
    const projectB = (await createProject(adminB, 'Other', 'OTR').expect(201))
      .body.id as string;

    // Ana can only access projects assigned to her.
    await api()
      .put(`/api/tenants/current/members/${anaId}/projects`)
      .set(bearer(adminA))
      .send({ projectIds: [projectA] })
      .expect(200);

    return {
      adminA,
      adminB,
      memberA,
      anaId,
      adminBId,
      tenantA,
      tenantB,
      projectA,
      projectB,
    };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new I18nValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new I18nValidationExceptionFilter());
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

  it('responds 401 without a token', async () => {
    await api().get('/api/issues').expect(401);
  });

  describe('creation and numbering', () => {
    it('a member creates issues with a sequential key', async () => {
      const { memberA, anaId, projectA } = await setup();

      const first = await createIssue(memberA, {
        projectId: projectA,
        title: 'Primera',
      }).expect(201);
      expect(first.body).toMatchObject({
        key: 'TKR-1',
        number: 1,
        status: 'OPEN',
        priority: 'MEDIUM',
        reporterId: anaId,
        assigneeId: null,
      });

      const second = await createIssue(memberA, {
        projectId: projectA,
        title: 'Segunda',
      }).expect(201);
      expect(second.body).toMatchObject({ key: 'TKR-2', number: 2 });
    });

    it('numbering is independent in each project', async () => {
      const { adminA, projectA } = await setup();
      const web = (await createProject(adminA, 'Web', 'WEB').expect(201)).body
        .id as string;

      await createIssue(adminA, { projectId: projectA, title: 'One' }).expect(
        201,
      );
      const inWeb = await createIssue(adminA, {
        projectId: web,
        title: 'Another',
      }).expect(201);

      expect(inWeb.body.key).toBe('WEB-1');
    });

    it('does not duplicate numbers when several are created at once', async () => {
      const { adminA, projectA } = await setup();

      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          createIssue(adminA, {
            projectId: projectA,
            title: `Incidencia ${i}`,
          }),
        ),
      );

      results.forEach((r) => expect(r.status).toBe(201));
      const numbers = results
        .map((r) => r.body.number as number)
        .sort((a, b) => a - b);
      expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('responds 404 when the project does not exist', async () => {
      const { adminA } = await setup();

      await createIssue(adminA, {
        projectId: '00000000-0000-4000-8000-000000000000',
        title: 'Orphan',
      }).expect(404);
    });

    it('validates the body and translates the errors', async () => {
      const { adminA, projectA } = await setup();

      await createIssue(adminA, { projectId: projectA, title: 'ab' }).expect(
        400,
      );
      await createIssue(adminA, {
        projectId: projectA,
        title: 'Valid',
        priority: 'EXTREME',
      }).expect(400);
      await createIssue(adminA, {
        projectId: 'no-es-uuid',
        title: 'Valid',
      }).expect(400);

      const res = await createIssue(adminA, {
        projectId: projectA,
        title: 'ab',
      })
        .set('Accept-Language', 'es')
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('al menos 3 caracteres');
    });
  });

  describe('assignee', () => {
    it('only accepts members of the organization as assignee', async () => {
      const { adminA, projectA, anaId, adminBId } = await setup();

      await createIssue(adminA, {
        projectId: projectA,
        title: 'Ajena',
        assigneeId: adminBId,
      }).expect(400);

      const ok = await createIssue(adminA, {
        projectId: projectA,
        title: 'Propia',
        assigneeId: anaId,
      }).expect(201);
      expect(ok.body.assigneeId).toBe(anaId);
    });

    it('removing a member unassigns their issues', async () => {
      const { adminA, projectA, anaId } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'With assignee',
          assigneeId: anaId,
        }).expect(201)
      ).body;

      await api()
        .delete(`/api/tenants/current/members/${anaId}`)
        .set(bearer(adminA))
        .expect(204);

      const issue = await api()
        .get(`/api/issues/${id}`)
        .set(bearer(adminA))
        .expect(200);
      expect(issue.body.assigneeId).toBeNull();
    });
  });

  describe('listing', () => {
    it('filters and paginates', async () => {
      const { adminA, projectA, anaId } = await setup();
      const web = (await createProject(adminA, 'Web', 'WEB').expect(201)).body
        .id as string;

      const one = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'One',
          priority: 'LOW',
        }).expect(201)
      ).body;
      await createIssue(adminA, {
        projectId: projectA,
        title: 'Two',
        priority: 'HIGH',
      }).expect(201);
      await createIssue(adminA, {
        projectId: projectA,
        title: 'Three',
        priority: 'HIGH',
        assigneeId: anaId,
      }).expect(201);
      await createIssue(adminA, { projectId: web, title: 'Four' }).expect(
        201,
      );
      await api()
        .patch(`/api/issues/${one.id}`)
        .set(bearer(adminA))
        .send({ status: 'IN_PROGRESS' })
        .expect(200);

      const list = (query: string) =>
        api().get(`/api/issues?${query}`).set(bearer(adminA)).expect(200);

      expect((await list('')).body.meta.total).toBe(4);
      expect((await list(`projectId=${projectA}`)).body.meta.total).toBe(3);
      expect((await list('status=IN_PROGRESS')).body.meta.total).toBe(1);
      expect((await list('priority=HIGH')).body.meta.total).toBe(2);
      expect((await list(`assigneeId=${anaId}`)).body.meta.total).toBe(1);

      const page = await list(`projectId=${projectA}&page=2&limit=2`);
      expect(page.body.data).toHaveLength(1);
      expect(page.body.meta).toEqual({ total: 3, page: 2, limit: 2 });

      await api()
        .get('/api/issues?status=NOPE')
        .set(bearer(adminA))
        .expect(400);
    });
  });

  describe('edit and delete', () => {
    it('a member edits fields; number and key do not change', async () => {
      const { memberA, projectA, anaId } = await setup();
      const { id } = (
        await createIssue(memberA, {
          projectId: projectA,
          title: 'Original',
        }).expect(201)
      ).body;

      const res = await api()
        .patch(`/api/issues/${id}`)
        .set(bearer(memberA))
        .send({
          title: 'New title',
          status: 'DONE',
          priority: 'URGENT',
          assigneeId: anaId,
          number: 99,
          key: 'ZZ-9',
        })
        .expect(200);

      expect(res.body).toMatchObject({
        title: 'New title',
        status: 'DONE',
        priority: 'URGENT',
        assigneeId: anaId,
        number: 1,
        key: 'TKR-1',
      });
    });

    it('assigneeId null removes the assignee', async () => {
      const { adminA, projectA, anaId } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Asignada',
          assigneeId: anaId,
        }).expect(201)
      ).body;

      const res = await api()
        .patch(`/api/issues/${id}`)
        .set(bearer(adminA))
        .send({ assigneeId: null })
        .expect(200);
      expect(res.body.assigneeId).toBeNull();
    });

    it('only an admin can delete', async () => {
      const { adminA, memberA, projectA } = await setup();
      const { id } = (
        await createIssue(memberA, {
          projectId: projectA,
          title: 'Borrable',
        }).expect(201)
      ).body;

      await api().delete(`/api/issues/${id}`).set(bearer(memberA)).expect(403);
      await api().delete(`/api/issues/${id}`).set(bearer(adminA)).expect(204);
      await api().get(`/api/issues/${id}`).set(bearer(adminA)).expect(404);
    });
  });

  describe('isolation between organizations', () => {
    it('another organization cannot see, edit or delete the issue', async () => {
      const { adminA, adminB, projectA } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Privada',
        }).expect(201)
      ).body;

      const list = await api()
        .get('/api/issues')
        .set(bearer(adminB))
        .expect(200);
      expect(list.body.data).toEqual([]);
      const byProject = await api()
        .get(`/api/issues?projectId=${projectA}`)
        .set(bearer(adminB))
        .expect(200);
      expect(byProject.body.data).toEqual([]);

      await api().get(`/api/issues/${id}`).set(bearer(adminB)).expect(404);
      await api()
        .patch(`/api/issues/${id}`)
        .set(bearer(adminB))
        .send({ title: 'hack' })
        .expect(404);
      await api().delete(`/api/issues/${id}`).set(bearer(adminB)).expect(404);

      const intact = await prisma.issue.findUniqueOrThrow({ where: { id } });
      expect(intact.title).toBe('Privada');
    });

    it('issues cannot be created in a project of another organization', async () => {
      const { adminB, projectA } = await setup();

      await createIssue(adminB, {
        projectId: projectA,
        title: 'Intrusa',
      }).expect(404);
      expect(await prisma.issue.count()).toBe(0);
    });

    it('the database rejects an issue that crosses organizations', async () => {
      const { projectA, tenantB, adminBId } = await setup();

      // Direct write, bypassing the app: the composite key (tenantId, projectId) prevents it
      await expect(
        prisma.issue.create({
          data: {
            tenantId: tenantB,
            projectId: projectA,
            number: 1,
            title: 'Cruzada',
            reporterId: adminBId,
          },
        }),
      ).rejects.toThrow();
    });
  });

  describe('text search (?q=)', () => {
    const search = (
      token: string,
      q: string,
      extra: Record<string, string> = {},
    ) =>
      api()
        .get('/api/issues')
        .query({ q, ...extra })
        .set(bearer(token));

    const keysOf = (res: { body: { data: { key: string }[] } }) =>
      res.body.data.map((issue) => issue.key).sort();

    /** TKR-1 to TKR-4 */
    const seed = async (token: string, projectId: string) => {
      await createIssue(token, {
        projectId,
        title: 'Login error on mobile',
        description: 'The login session fails',
      }).expect(201);
      await createIssue(token, {
        projectId,
        title: 'Upload 100% complete',
      }).expect(201);
      await createIssue(token, {
        projectId,
        title: 'Review snake_case in the API',
        description: 'Field names',
      }).expect(201);
      await createIssue(token, {
        projectId,
        title: 'Design the home screen',
        description: 'Includes social LOGIN',
      }).expect(201);
    };

    it('searches in title and description without case distinction', async () => {
      const { adminA, projectA } = await setup();
      await seed(adminA, projectA);

      const res = await search(adminA, 'login').expect(200);

      expect(keysOf(res)).toEqual(['TKR-1', 'TKR-4']);
      expect(res.body.meta.total).toBe(2);
    });

    it('requires all words, each one in the title or in the description', async () => {
      const { adminA, projectA } = await setup();
      await seed(adminA, projectA);

      expect(keysOf(await search(adminA, 'login mobile').expect(200))).toEqual([
        'TKR-1',
      ]);
      expect(keysOf(await search(adminA, 'login session').expect(200))).toEqual([
        'TKR-1',
      ]);
      expect(
        (await search(adminA, 'login missing').expect(200)).body.meta.total,
      ).toBe(0);
    });

    it('finds by the visible key, in any capitalization', async () => {
      const { adminA, projectA } = await setup();
      await seed(adminA, projectA);

      expect(keysOf(await search(adminA, 'tkr-2').expect(200))).toEqual([
        'TKR-2',
      ]);
      expect(keysOf(await search(adminA, 'TKR-3').expect(200))).toEqual([
        'TKR-3',
      ]);
      expect((await search(adminA, 'TKR-99').expect(200)).body.meta.total).toBe(
        0,
      );
    });

    it('treats % and _ as literal text, not as wildcards', async () => {
      const { adminA, projectA } = await setup();
      await seed(adminA, projectA);

      expect(keysOf(await search(adminA, '%').expect(200))).toEqual(['TKR-2']);
      expect(keysOf(await search(adminA, '_').expect(200))).toEqual(['TKR-3']);
      expect(keysOf(await search(adminA, 'snake_').expect(200))).toEqual([
        'TKR-3',
      ]);
      expect((await search(adminA, 'snake%').expect(200)).body.meta.total).toBe(
        0,
      );
    });

    it('combines with other filters and with pagination', async () => {
      const { adminA, projectA } = await setup();
      await seed(adminA, projectA);
      const first = (await search(adminA, 'tkr-1').expect(200)).body.data[0];
      await api()
        .patch(`/api/issues/${first.id}`)
        .set(bearer(adminA))
        .send({ status: 'DONE' })
        .expect(200);

      const closed = await search(adminA, 'login', { status: 'DONE' }).expect(
        200,
      );
      expect(keysOf(closed)).toEqual(['TKR-1']);

      const page = await search(adminA, 'login', {
        limit: '1',
        page: '2',
      }).expect(200);
      expect(page.body.data).toHaveLength(1);
      expect(page.body.meta).toEqual({ total: 2, page: 2, limit: 1 });
    });

    it('an empty q or one with only spaces does not filter', async () => {
      const { adminA, projectA } = await setup();
      await seed(adminA, projectA);

      expect((await search(adminA, '').expect(200)).body.meta.total).toBe(4);
      expect((await search(adminA, '   ').expect(200)).body.meta.total).toBe(4);
    });

    it('validates the search text and translates the error', async () => {
      const { adminA } = await setup();

      await search(adminA, 'x'.repeat(101)).expect(400);
      await api().get('/api/issues?q=a&q=b').set(bearer(adminA)).expect(400);

      const res = await search(adminA, 'x'.repeat(101))
        .set('Accept-Language', 'es')
        .expect(400);
      expect(JSON.stringify(res.body)).toContain(
        'no puede superar los 100 caracteres',
      );
    });

    it('never returns results from another organization', async () => {
      const { adminA, adminB, projectA, projectB } = await setup();
      await seed(adminA, projectA);
      await createIssue(adminB, {
        projectId: projectB,
        title: 'Error de login en OTR',
      }).expect(201);

      expect(keysOf(await search(adminA, 'login').expect(200))).toEqual([
        'TKR-1',
        'TKR-4',
      ]);
      expect(keysOf(await search(adminB, 'login').expect(200))).toEqual([
        'OTR-1',
      ]);
      expect((await search(adminA, 'OTR-1').expect(200)).body.meta.total).toBe(
        0,
      );
    });
  });

  describe('change history (GET /issues/:id/history)', () => {
    const unknownId = '00000000-0000-4000-8000-000000000000';

    const history = (
      token: string,
      id: string,
      query: Record<string, string> = {},
    ) => api().get(`/api/issues/${id}/history`).query(query).set(bearer(token));
    const patch = (token: string, id: string, body: Record<string, unknown>) =>
      api().patch(`/api/issues/${id}`).set(bearer(token)).send(body);
    const typesOf = (res: { body: { data: { type: string }[] } }) =>
      res.body.data.map((event) => event.type);

    it('records the creation with its author and any member can see it', async () => {
      const { memberA, projectA, anaId } = await setup();
      const { id } = (
        await createIssue(memberA, {
          projectId: projectA,
          title: 'Nueva',
        }).expect(201)
      ).body;

      const res = await history(memberA, id).expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject({
        type: 'CREATED',
        oldValue: null,
        newValue: null,
        actor: { id: anaId, email: 'ana@test.com' },
      });
    });

    it('records status, priority and assignee with the old and the new value', async () => {
      const { adminA, projectA, anaId } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Seguimiento',
        }).expect(201)
      ).body;

      await patch(adminA, id, { status: 'IN_PROGRESS' }).expect(200);
      await patch(adminA, id, { priority: 'URGENT' }).expect(200);
      await patch(adminA, id, { assigneeId: anaId }).expect(200);
      await patch(adminA, id, { assigneeId: null }).expect(200);

      const res = await history(adminA, id).expect(200);

      expect(typesOf(res)).toEqual([
        'ASSIGNEE_CHANGED',
        'ASSIGNEE_CHANGED',
        'PRIORITY_CHANGED',
        'STATUS_CHANGED',
        'CREATED',
      ]);
      const [unassigned, assigned, priority, status] = res.body.data;
      expect(unassigned).toMatchObject({ oldValue: anaId, newValue: null });
      expect(assigned).toMatchObject({ oldValue: null, newValue: anaId });
      expect(priority).toMatchObject({
        oldValue: 'MEDIUM',
        newValue: 'URGENT',
      });
      expect(status).toMatchObject({
        oldValue: 'OPEN',
        newValue: 'IN_PROGRESS',
      });
      expect(res.body.meta.total).toBe(5);
    });

    it('a change with several fields creates one event per field, and the author is the editor', async () => {
      const { adminA, memberA, projectA, anaId } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Compartida',
        }).expect(201)
      ).body;

      await patch(memberA, id, {
        status: 'DONE',
        priority: 'LOW',
        title: 'Another title',
      }).expect(200);

      const res = await history(adminA, id).expect(200);
      const edits = res.body.data.filter(
        (e: { type: string }) => e.type !== 'CREATED',
      );
      expect(edits.map((e: { type: string }) => e.type).sort()).toEqual([
        'PRIORITY_CHANGED',
        'STATUS_CHANGED',
      ]);
      edits.forEach((e: { actor: unknown }) =>
        expect(e.actor).toMatchObject({ id: anaId, email: 'ana@test.com' }),
      );
    });

    it('records nothing when only title or description change, or when the value does not change', async () => {
      const { adminA, projectA } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Estable',
        }).expect(201)
      ).body;

      await patch(adminA, id, {
        title: 'Another title',
        description: 'Texto',
      }).expect(200);
      await patch(adminA, id, { status: 'OPEN', priority: 'MEDIUM' }).expect(
        200,
      );

      expect(typesOf(await history(adminA, id).expect(200))).toEqual([
        'CREATED',
      ]);
    });

    it('paginates the history from newest to oldest', async () => {
      const { adminA, projectA } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Larga',
        }).expect(201)
      ).body;
      await patch(adminA, id, { status: 'IN_PROGRESS' }).expect(200);
      await patch(adminA, id, { status: 'DONE' }).expect(200);
      await patch(adminA, id, { priority: 'HIGH' }).expect(200);

      const first = await history(adminA, id, { limit: '2' }).expect(200);
      expect(typesOf(first)).toEqual(['PRIORITY_CHANGED', 'STATUS_CHANGED']);

      const second = await history(adminA, id, {
        limit: '2',
        page: '2',
      }).expect(200);
      expect(typesOf(second)).toEqual(['STATUS_CHANGED', 'CREATED']);
      expect(second.body.meta).toEqual({ total: 4, page: 2, limit: 2 });
    });

    it('removing a member records the unassignment with the admin as author', async () => {
      const { adminA, projectA, anaId } = await setup();
      const adminId = (await me(adminA).expect(200)).body.sub as string;
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Asignada',
          assigneeId: anaId,
        }).expect(201)
      ).body;

      await api()
        .delete(`/api/tenants/current/members/${anaId}`)
        .set(bearer(adminA))
        .expect(204);

      const res = await history(adminA, id).expect(200);
      expect(res.body.data[0]).toMatchObject({
        type: 'ASSIGNEE_CHANGED',
        oldValue: anaId,
        newValue: null,
        actor: { id: adminId },
      });
    });

    it('two concurrent edits leave a consistent chain of old and new values', async () => {
      const { adminA, memberA, projectA } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Disputada',
        }).expect(201)
      ).body;

      await Promise.all([
        patch(adminA, id, { status: 'DONE' }),
        patch(memberA, id, { status: 'IN_PROGRESS' }),
      ]);

      const res = await history(adminA, id).expect(200);
      const [newer, older] = res.body.data.filter(
        (e: { type: string }) => e.type === 'STATUS_CHANGED',
      );
      expect(older.oldValue).toBe('OPEN');
      expect(newer.oldValue).toBe(older.newValue); // the second part of what the first one left
      const issue = await api()
        .get(`/api/issues/${id}`)
        .set(bearer(adminA))
        .expect(200);
      expect(issue.body.status).toBe(newer.newValue);
    });

    it('the history is deleted together with the issue', async () => {
      const { adminA, projectA } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Ephemeral',
        }).expect(201)
      ).body;
      await patch(adminA, id, { status: 'DONE' }).expect(200);

      await api().delete(`/api/issues/${id}`).set(bearer(adminA)).expect(204);

      expect(await prisma.issueEvent.count()).toBe(0);
    });

    it('validates access and identifiers', async () => {
      const { adminA } = await setup();

      await api().get(`/api/issues/${unknownId}/history`).expect(401);
      await history(adminA, unknownId).expect(404);
      await history(adminA, 'no-es-uuid').expect(400);
    });

    it('another organization cannot see the history', async () => {
      const { adminA, adminB, projectA } = await setup();
      const { id } = (
        await createIssue(adminA, {
          projectId: projectA,
          title: 'Privada',
        }).expect(201)
      ).body;

      await history(adminB, id).expect(404);
    });
  });
});
