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

describe('Tenants and memberships (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => api().get('/api/auth/me').set(bearer(token));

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

  /** Admin with an organization + user Ana already added as MEMBER and with a token for that organization */
  const setup = async () => {
    const adminToken = await loginUser('admin@test.com');
    const anaOwnToken = await loginUser('ana@test.com');
    const { tenantId } = (await me(adminToken).expect(200)).body;
    const { sub: anaId } = (await me(anaOwnToken).expect(200)).body;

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

    return { adminToken, anaToken, anaOwnToken, anaId, tenantId };
  };

  it('an admin adds an existing user and that user can switch to the organization', async () => {
    const { anaToken, tenantId } = await setup();

    const res = await me(anaToken).expect(200);
    expect(res.body).toMatchObject({ tenantId, role: 'MEMBER' });

    const login = await api()
      .post('/api/auth/login')
      .send({
        email: 'ana@test.com',
        provider: 'GITHUB',
        oAuthToken: 'mock-oauth-token',
        name: 'Ana',
      })
      .expect(200);
    expect(login.body.organizations).toHaveLength(2);
  });

  it('responds 404 when the email is not registered and 409 when the user is already a member', async () => {
    const { adminToken } = await setup();

    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminToken))
      .send({ email: 'nobody@test.com' })
      .expect(404);
    await api()
      .post('/api/tenants/current/members')
      .set(bearer(adminToken))
      .send({ email: 'ana@test.com' })
      .expect(409);
  });

  it('a member without the admin role cannot add or remove members', async () => {
    const { anaToken, anaId } = await setup();

    await api()
      .post('/api/tenants/current/members')
      .set(bearer(anaToken))
      .send({ email: 'admin@test.com' })
      .expect(403);
    await api()
      .delete(`/api/tenants/current/members/${anaId}`)
      .set(bearer(anaToken))
      .expect(403);
  });

  it('revocation: when a member is removed, their token stops working immediately', async () => {
    const { adminToken, anaToken, anaId } = await setup();
    await me(anaToken).expect(200);

    await api()
      .delete(`/api/tenants/current/members/${anaId}`)
      .set(bearer(adminToken))
      .expect(204);

    await me(anaToken).expect(401);
  });

  it('does not allow removing the last administrator', async () => {
    const { adminToken } = await setup();
    const { sub: adminId } = (await me(adminToken).expect(200)).body;

    await api()
      .delete(`/api/tenants/current/members/${adminId}`)
      .set(bearer(adminToken))
      .expect(409);
  });

  it('an existing user creates another organization and receives a token for it', async () => {
    const token = await loginUser('ana@test.com');
    const { tenantId: firstTenant } = (await me(token).expect(200)).body;

    const res = await api()
      .post('/api/tenants')
      .set(bearer(token))
      .send({ name: 'Segunda Org' })
      .expect(201);

    expect(res.body.organization).toMatchObject({
      name: 'Segunda Org',
      role: 'ADMIN',
    });
    const second = await me(res.body.access_token).expect(200);
    expect(second.body.tenantId).not.toBe(firstTenant);
    expect(second.body.role).toBe('ADMIN');
  });

  describe('PATCH /tenants/current/members/:userId (role change)', () => {
    const changeRole = (token: string, userId: string, role?: unknown) =>
      api()
        .patch(`/api/tenants/current/members/${userId}`)
        .set(bearer(token))
        .send(role === undefined ? {} : { role });

    const addMember = (token: string) =>
      api()
        .post('/api/tenants/current/members')
        .set(bearer(token))
        .send({ email: 'nobody@test.com' });

    const adminIdOf = async (token: string) =>
      (await me(token).expect(200)).body.sub as string;

    it('an admin promotes a member and that member gets permissions immediately', async () => {
      const { adminToken, anaToken, anaId } = await setup();
      await addMember(anaToken).expect(403); // as MEMBER they cannot add members

      const res = await changeRole(adminToken, anaId, 'ADMIN').expect(200);
      expect(res.body).toMatchObject({
        userId: anaId,
        email: 'ana@test.com',
        role: 'ADMIN',
      });

      // The same token now passes the role check: it reaches the service, which does not find the email (404)
      await addMember(anaToken).expect(404);
    });

    it('demoting an admin removes their permissions immediately', async () => {
      const { adminToken, anaToken, anaId } = await setup();
      await changeRole(adminToken, anaId, 'ADMIN').expect(200);
      await addMember(anaToken).expect(404);

      const res = await changeRole(adminToken, anaId, 'MEMBER').expect(200);
      expect(res.body.role).toBe('MEMBER');

      await addMember(anaToken).expect(403);
    });

    it('does not allow demoting the last administrator', async () => {
      const { adminToken, tenantId } = await setup();
      const adminId = await adminIdOf(adminToken);

      await changeRole(adminToken, adminId, 'MEMBER').expect(409);

      const membership = await prisma.membership.findFirstOrThrow({
        where: { userId: adminId, tenantId },
      });
      expect(membership.role).toBe('ADMIN');
    });

    it('is idempotent: requesting the current role responds 200 with no changes', async () => {
      const { adminToken, anaId } = await setup();

      const res = await changeRole(adminToken, anaId, 'MEMBER').expect(200);
      expect(res.body.role).toBe('MEMBER');
    });

    it('a member without the admin role cannot change roles, not even their own', async () => {
      const { anaToken, anaId, tenantId } = await setup();

      await changeRole(anaToken, anaId, 'ADMIN').expect(403);

      const membership = await prisma.membership.findFirstOrThrow({
        where: { userId: anaId, tenantId },
      });
      expect(membership.role).toBe('MEMBER');
    });

    it('responds 404 when the user is not a member of the organization', async () => {
      const { adminToken } = await setup();
      const stranger = await loginUser('other@test.com'); // exists, but in another organization
      const { sub: strangerId } = (await me(stranger).expect(200)).body;

      await changeRole(adminToken, strangerId, 'ADMIN').expect(404);
      await changeRole(
        adminToken,
        '00000000-0000-4000-8000-000000000000',
        'ADMIN',
      ).expect(404);
    });

    it('validates the role and the identifier', async () => {
      const { adminToken, anaId } = await setup();

      await changeRole(adminToken, anaId, 'SUPERADMIN').expect(400);
      await changeRole(adminToken, anaId).expect(400);
      await changeRole(adminToken, 'no-es-uuid', 'ADMIN').expect(400);
    });

    it('another organization cannot change the roles of this one', async () => {
      const { anaId } = await setup();
      const adminB = await loginUser('admin-b@test.com');

      await changeRole(adminB, anaId, 'ADMIN').expect(404);
    });

    it('two admins that demote each other at the same time never leave the organization without an administrator', async () => {
      const { adminToken, anaToken, anaId, tenantId } = await setup();
      const adminId = await adminIdOf(adminToken);
      await changeRole(adminToken, anaId, 'ADMIN').expect(200);

      const results = await Promise.all([
        changeRole(adminToken, anaId, 'MEMBER'),
        changeRole(anaToken, adminId, 'MEMBER'),
      ]);

      // One succeeds; the other receives 409 (last admin) or 403 (it was already demoted)
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      results
        .filter((r) => r.status !== 200)
        .forEach((r) => expect([403, 409]).toContain(r.status));
      expect(
        await prisma.membership.count({ where: { tenantId, role: 'ADMIN' } }),
      ).toBe(1);
    });

    it('two admins that remove each other at the same time never leave the organization without an administrator', async () => {
      const { adminToken, anaToken, anaId, tenantId } = await setup();
      const adminId = await adminIdOf(adminToken);
      await changeRole(adminToken, anaId, 'ADMIN').expect(200);

      const results = await Promise.all([
        api()
          .delete(`/api/tenants/current/members/${anaId}`)
          .set(bearer(adminToken)),
        api()
          .delete(`/api/tenants/current/members/${adminId}`)
          .set(bearer(anaToken)),
      ]);

      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      expect(
        await prisma.membership.count({ where: { tenantId, role: 'ADMIN' } }),
      ).toBe(1);
    });
  });
});
