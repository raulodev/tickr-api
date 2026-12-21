import { INestApplication } from '@nestjs/common';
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
import { I18nValidationExceptionFilter, I18nValidationPipe } from 'nestjs-i18n';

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

describe('Comments (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => api().get('/api/auth/me').set(bearer(token));
  const unknownId = '00000000-0000-4000-8000-000000000000';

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

  const addComment = (token: string, issueId: string, body: unknown) =>
    api()
      .post(`/api/issues/${issueId}/comments`)
      .set(bearer(token))
      .send({ body });

  /** Org A (admin + Ana as member) with an issue, and org B (admin) */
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

    const projectId = (
      await api()
        .post('/api/projects')
        .set(bearer(adminA))
        .send({ name: 'Tickr', key: 'TKR' })
        .expect(201)
    ).body.id as string;
    // Ana can only access projects assigned to her.
    await api()
      .put(`/api/tenants/current/members/${anaId}/projects`)
      .set(bearer(adminA))
      .send({ projectIds: [projectId] })
      .expect(200);
    const issueId = (
      await api()
        .post('/api/issues')
        .set(bearer(adminA))
        .send({ projectId, title: 'Bug' })
        .expect(201)
    ).body.id as string;

    return { adminA, adminB, memberA, anaId, tenantB, adminBId, issueId };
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
    await prisma.comment.deleteMany();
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
    await api().get(`/api/issues/${unknownId}/comments`).expect(401);
    await api()
      .patch(`/api/comments/${unknownId}`)
      .send({ body: 'x' })
      .expect(401);
  });

  describe('create and list', () => {
    it('a member comments and the comment appears in the list with its author', async () => {
      const { memberA, anaId, issueId } = await setup();

      const created = await addComment(
        memberA,
        issueId,
        'Primer comentario',
      ).expect(201);
      expect(created.body).toMatchObject({
        issueId,
        authorId: anaId,
        body: 'Primer comentario',
        author: { id: anaId, email: 'ana@test.com' },
      });

      const list = await api()
        .get(`/api/issues/${issueId}/comments`)
        .set(bearer(memberA))
        .expect(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.meta).toEqual({ total: 1, page: 1, limit: 20 });
    });

    it('trims the spaces from the text', async () => {
      const { adminA, issueId } = await setup();

      const res = await addComment(adminA, issueId, '   hello   ').expect(201);
      expect(res.body.body).toBe('hello');
    });

    it('rejects empty or too long comments and translates the error', async () => {
      const { adminA, issueId } = await setup();

      await addComment(adminA, issueId, '').expect(400);
      await addComment(adminA, issueId, '    ').expect(400);
      await addComment(adminA, issueId, 'x'.repeat(5001)).expect(400);
      await api()
        .post(`/api/issues/${issueId}/comments`)
        .set(bearer(adminA))
        .send({})
        .expect(400);

      const res = await addComment(adminA, issueId, '')
        .set('Accept-Language', 'es')
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('no puede estar vacío');
    });

    it('lists from newest to oldest and paginates', async () => {
      const { adminA, issueId } = await setup();
      for (const text of ['one', 'two', 'three']) {
        await addComment(adminA, issueId, text).expect(201);
      }

      const first = await api()
        .get(`/api/issues/${issueId}/comments?limit=2`)
        .set(bearer(adminA))
        .expect(200);
      expect(first.body.data.map((c: { body: string }) => c.body)).toEqual([
        'three',
        'two',
      ]);

      const second = await api()
        .get(`/api/issues/${issueId}/comments?page=2&limit=2`)
        .set(bearer(adminA))
        .expect(200);
      expect(second.body.data.map((c: { body: string }) => c.body)).toEqual([
        'one',
      ]);
      expect(second.body.meta).toEqual({ total: 3, page: 2, limit: 2 });
    });

    it('responds 404 when the issue does not exist and 400 when the id is invalid', async () => {
      const { adminA } = await setup();

      await api()
        .get(`/api/issues/${unknownId}/comments`)
        .set(bearer(adminA))
        .expect(404);
      await addComment(adminA, unknownId, 'hello').expect(404);
      await api()
        .get('/api/issues/no-es-uuid/comments')
        .set(bearer(adminA))
        .expect(400);
    });
  });

  describe('edit and delete', () => {
    it('the author edits their comment', async () => {
      const { memberA, issueId } = await setup();
      const { id } = (
        await addComment(memberA, issueId, 'Original').expect(201)
      ).body;

      const res = await api()
        .patch(`/api/comments/${id}`)
        .set(bearer(memberA))
        .send({ body: 'Editado' })
        .expect(200);
      expect(res.body.body).toBe('Editado');
    });

    it('nobody else can edit it, not even an admin', async () => {
      const { adminA, memberA, issueId } = await setup();
      const { id } = (await addComment(memberA, issueId, 'From Ana').expect(201))
        .body;

      await api()
        .patch(`/api/comments/${id}`)
        .set(bearer(adminA))
        .send({ body: 'hack' })
        .expect(403);

      const intact = await prisma.comment.findUniqueOrThrow({ where: { id } });
      expect(intact.body).toBe('From Ana');
    });

    it('the author deletes their own and an admin deletes the one of another user', async () => {
      const { adminA, memberA, issueId } = await setup();
      const own = (await addComment(memberA, issueId, 'Mine').expect(201)).body
        .id as string;
      const other = (
        await addComment(memberA, issueId, 'Moderable').expect(201)
      ).body.id as string;

      await api()
        .delete(`/api/comments/${own}`)
        .set(bearer(memberA))
        .expect(204);
      await api()
        .delete(`/api/comments/${other}`)
        .set(bearer(adminA))
        .expect(204);

      expect(await prisma.comment.count()).toBe(0);
    });

    it('a member cannot delete the comment of another user', async () => {
      const { adminA, memberA, issueId } = await setup();
      const { id } = (
        await addComment(adminA, issueId, 'From the admin').expect(201)
      ).body;

      await api()
        .delete(`/api/comments/${id}`)
        .set(bearer(memberA))
        .expect(403);
      expect(await prisma.comment.count()).toBe(1);
    });

    it('responds 404 when the comment does not exist', async () => {
      const { adminA } = await setup();

      await api()
        .patch(`/api/comments/${unknownId}`)
        .set(bearer(adminA))
        .send({ body: 'x' })
        .expect(404);
      await api()
        .delete(`/api/comments/${unknownId}`)
        .set(bearer(adminA))
        .expect(404);
    });

    it('deleting the issue deletes its comments', async () => {
      const { adminA, issueId } = await setup();
      await addComment(adminA, issueId, 'one').expect(201);
      await addComment(adminA, issueId, 'two').expect(201);

      await api()
        .delete(`/api/issues/${issueId}`)
        .set(bearer(adminA))
        .expect(204);

      expect(await prisma.comment.count()).toBe(0);
    });
  });

  describe('isolation between organizations', () => {
    it('another organization cannot see or create comments on the issue', async () => {
      const { adminA, adminB, issueId } = await setup();
      await addComment(adminA, issueId, 'Privado').expect(201);

      await api()
        .get(`/api/issues/${issueId}/comments`)
        .set(bearer(adminB))
        .expect(404);
      await addComment(adminB, issueId, 'Intrusa').expect(404);
      expect(await prisma.comment.count()).toBe(1);
    });

    it('another organization cannot edit or delete the comment', async () => {
      const { adminA, adminB, issueId } = await setup();
      const { id } = (await addComment(adminA, issueId, 'Privado').expect(201))
        .body;

      await api()
        .patch(`/api/comments/${id}`)
        .set(bearer(adminB))
        .send({ body: 'hack' })
        .expect(404);
      await api().delete(`/api/comments/${id}`).set(bearer(adminB)).expect(404);

      const intact = await prisma.comment.findUniqueOrThrow({ where: { id } });
      expect(intact.body).toBe('Privado');
    });

    it('the database rejects a comment that crosses organizations', async () => {
      const { issueId, tenantB, adminBId } = await setup();

      // Direct write, bypassing the app: the composite key (tenantId, issueId) prevents it
      await expect(
        prisma.comment.create({
          data: {
            tenantId: tenantB,
            issueId,
            authorId: adminBId,
            body: 'Cruzado',
          },
        }),
      ).rejects.toThrow();
    });
  });
});
