import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/setup-app.js';

const { getProvider } = vi.hoisted(() => {
  const isCredentialsValid = vi.fn().mockResolvedValue(false);
  return { getProvider: vi.fn(() => ({ isCredentialsValid })) };
});

vi.mock('../src/auth/providers/auth-provider.factory.js', () => ({
  AuthProviderFactory: { getProvider },
}));

describe('HTTP security (e2e)', () => {
  let app: INestApplication;

  const api = () => request(app.getHttpServer());

  const createApp = async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
  };

  const login = () =>
    api().post('/api/auth/login').send({
      email: 'nobody@test.com',
      provider: 'GITHUB',
      oAuthToken: 'mock-oauth-token',
    });

  afterEach(async () => {
    await app.close();
    delete process.env.CORS_ORIGINS;
    process.env.THROTTLE_DISABLED = 'true';
  });

  describe('security headers', () => {
    it('adds the helmet headers and hides X-Powered-By', async () => {
      await createApp();

      const res = await api().get('/api/auth/me').expect(401);

      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['strict-transport-security']).toBeDefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
    });
  });

  describe('CORS', () => {
    const allowed = 'https://app.example.com';
    const other = 'https://admin.example.com';

    it('without configured origins it sends no CORS headers', async () => {
      await createApp();

      const res = await api()
        .get('/api/auth/me')
        .set('Origin', allowed)
        .expect(401);

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('responds to the preflight of a configured origin', async () => {
      process.env.CORS_ORIGINS = `${allowed}, ${other}`;
      await createApp();

      const res = await api()
        .options('/api/projects')
        .set('Origin', other)
        .set('Access-Control-Request-Method', 'POST')
        .set(
          'Access-Control-Request-Headers',
          'authorization,content-type,accept-language',
        )
        .expect(204);

      expect(res.headers['access-control-allow-origin']).toBe(other);
      expect(res.headers['access-control-allow-methods']).toContain('POST');
      expect(res.headers['access-control-allow-methods']).toContain('PUT');
      expect(res.headers['access-control-allow-headers']).toMatch(
        /authorization/i,
      );
    });

    it('does not authorize origins that are not in the list', async () => {
      process.env.CORS_ORIGINS = allowed;
      await createApp();

      const res = await api()
        .options('/api/projects')
        .set('Origin', 'https://evil.example.com')
        .set('Access-Control-Request-Method', 'POST');

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('a real request from the allowed origin receives the CORS headers', async () => {
      process.env.CORS_ORIGINS = allowed;
      await createApp();

      const res = await api()
        .get('/api/auth/me')
        .set('Origin', allowed)
        .expect(401);

      expect(res.headers['access-control-allow-origin']).toBe(allowed);
      expect(res.headers['access-control-expose-headers']).toContain(
        'Retry-After',
      );
    });
  });

  describe('request limit', () => {
    const exhaustLogin = async () => {
      for (let i = 0; i < 5; i++) await login().expect(403);
    };

    it('blocks login after 5 attempts with 429 and an English message', async () => {
      process.env.THROTTLE_DISABLED = 'false';
      await createApp();
      await exhaustLogin();

      const res = await login().expect(429);

      expect(res.body.message).toBe(
        'Too many requests. Please try again later',
      );
      expect(res.headers['retry-after']).toBeDefined();
    });

    it('translates the message according to Accept-Language', async () => {
      process.env.THROTTLE_DISABLED = 'false';
      await createApp();
      await exhaustLogin();

      const res = await login().set('Accept-Language', 'es').expect(429);

      expect(res.body.message).toBe(
        'Demasiadas peticiones. Inténtalo de nuevo más tarde',
      );
    });

    it('the login limit applies before validating the body', async () => {
      process.env.THROTTLE_DISABLED = 'false';
      await createApp();

      for (let i = 0; i < 5; i++) {
        await api().post('/api/auth/login').send({}).expect(400);
      }
      await api().post('/api/auth/login').send({}).expect(429);
    });

    it('exhausting login does not affect other routes', async () => {
      process.env.THROTTLE_DISABLED = 'false';
      await createApp();
      await exhaustLogin();
      await login().expect(429);

      await api().get('/api/auth/me').expect(401);
    });

    it('with THROTTLE_DISABLED=true it does not limit', async () => {
      await createApp();

      for (let i = 0; i < 8; i++) await login().expect(403);
    });
  });
});
