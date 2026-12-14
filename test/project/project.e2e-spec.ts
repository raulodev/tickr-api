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

describe('Projects (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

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

  const createProject = (token: string, name = 'Tickr', key = 'TKR') =>
    api().post('/api/projects').set(bearer(token)).send({ name, key });

  /** Two organizations, and a member without the admin role in A */
  const setup = async () => {
    const adminA = await loginUser('admin-a@test.com');
    const adminB = await loginUser('admin-b@test.com');
    const anaOwn = await loginUser('ana@test.com');

    const { tenantId } = (
      await api().get('/api/auth/me').set(bearer(adminA)).expect(200)
    ).body;
    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminA))
      .send({ email: 'ana@test.com' })
      .expect(201);
    const memberA = (
      await api()
        .post('/api/auth/switch-tenant')
        .set(bearer(anaOwn))
        .send({ tenantId })
        .expect(200)
    ).body.access_token as string;

    return { adminA, adminB, memberA };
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
    await prisma.project.deleteMany();
    await prisma.membership.deleteMany();
    await prisma.user.deleteMany();
    await prisma.tenant.deleteMany();
  });

  afterAll(async () => {
    await app.close();
  });

  it('responds 401 without a token', async () => {
    await api().get('/api/projects').expect(401);
  });

  it('an admin creates a project and the key is normalized to uppercase', async () => {
    const { adminA } = await setup();

    const res = await createProject(adminA, 'Tickr', 'tkr').expect(201);
    expect(res.body).toMatchObject({ name: 'Tickr', key: 'TKR' });

    const list = await api()
      .get('/api/projects')
      .set(bearer(adminA))
      .expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.meta).toEqual({ total: 1, page: 1, limit: 20 });
  });

  it('rejects duplicate keys in the same organization, but not in another', async () => {
    const { adminA, adminB } = await setup();

    await createProject(adminA).expect(201);
    await createProject(adminA, 'Other', 'TKR').expect(409);
    await createProject(adminB).expect(201);
  });

  it('validates the body and translates the errors', async () => {
    const { adminA } = await setup();

    const res = await createProject(adminA, 'Tickr', 'a b')
      .set('Accept-Language', 'es')
      .expect(400);
    expect(JSON.stringify(res.body)).toContain('letras mayúsculas');
  });

  it('a member can see projects, but cannot create, edit or delete', async () => {
    const { adminA, memberA } = await setup();
    const { id } = (await createProject(adminA).expect(201)).body;

    await api().get('/api/projects').set(bearer(memberA)).expect(200);
    await api().get(`/api/projects/${id}`).set(bearer(memberA)).expect(200);
    await createProject(memberA, 'X', 'XX').expect(403);
    await api()
      .patch(`/api/projects/${id}`)
      .set(bearer(memberA))
      .send({ name: 'Nuevo' })
      .expect(403);
    await api().delete(`/api/projects/${id}`).set(bearer(memberA)).expect(403);
  });

  it('updates the name but never the key', async () => {
    const { adminA } = await setup();
    const { id } = (await createProject(adminA).expect(201)).body;

    const res = await api()
      .patch(`/api/projects/${id}`)
      .set(bearer(adminA))
      .send({ name: 'Renombrado', key: 'ZZ' })
      .expect(200);

    expect(res.body).toMatchObject({ name: 'Renombrado', key: 'TKR' });
  });

  it('deletes a project', async () => {
    const { adminA } = await setup();
    const { id } = (await createProject(adminA).expect(201)).body;

    await api().delete(`/api/projects/${id}`).set(bearer(adminA)).expect(204);
    await api().get(`/api/projects/${id}`).set(bearer(adminA)).expect(404);
  });

  it('paginates the results', async () => {
    const { adminA } = await setup();
    for (const key of ['AA', 'BB', 'CC']) {
      await createProject(adminA, `Proyecto ${key}`, key).expect(201);
    }

    const res = await api()
      .get('/api/projects?page=2&limit=2')
      .set(bearer(adminA))
      .expect(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.meta).toEqual({ total: 3, page: 2, limit: 2 });

    await api().get('/api/projects?limit=1000').set(bearer(adminA)).expect(400);
  });

  describe('isolation between organizations', () => {
    it('another organization cannot see, edit or delete the project', async () => {
      const { adminA, adminB } = await setup();
      const { id } = (await createProject(adminA).expect(201)).body;

      const list = await api()
        .get('/api/projects')
        .set(bearer(adminB))
        .expect(200);
      expect(list.body.data).toEqual([]);

      await api().get(`/api/projects/${id}`).set(bearer(adminB)).expect(404);
      await api()
        .patch(`/api/projects/${id}`)
        .set(bearer(adminB))
        .send({ name: 'hack' })
        .expect(404);
      await api().delete(`/api/projects/${id}`).set(bearer(adminB)).expect(404);

      const intact = await prisma.project.findUniqueOrThrow({ where: { id } });
      expect(intact.name).toBe('Tickr');
    });

    it('a foreign id responds the same as a missing one (it does not reveal that it exists)', async () => {
      const { adminA, adminB } = await setup();
      const { id } = (await createProject(adminA).expect(201)).body;

      const foreign = await api()
        .get(`/api/projects/${id}`)
        .set(bearer(adminB))
        .expect(404);
      const missing = await api()
        .get('/api/projects/00000000-0000-4000-8000-000000000000')
        .set(bearer(adminB))
        .expect(404);
      expect(foreign.body).toEqual(missing.body);
    });
  });
});
