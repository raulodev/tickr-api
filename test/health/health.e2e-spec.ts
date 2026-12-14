import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { setupApp } from '../../src/setup-app.js';

describe('Health (e2e)', () => {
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

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    delete process.env.THROTTLE_LIMIT;
    process.env.THROTTLE_DISABLED = 'true';
  });

  it('GET /health/live responds 200 without authentication', async () => {
    await createApp();

    const res = await api().get('/api/health/live').expect(200);

    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /health/ready responds 200 with the database available', async () => {
    await createApp();

    const res = await api().get('/api/health/ready').expect(200);

    expect(res.body).toEqual({ status: 'ok', checks: { database: 'up' } });
  });

  it('GET /health/ready responds 503 when the database fails and does not leak the error', async () => {
    await createApp();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(app.get(PrismaService), '$queryRaw').mockRejectedValue(
      new Error('password authentication failed for user "raul"'),
    );

    const res = await api().get('/api/health/ready').expect(503);

    expect(res.body).toMatchObject({
      status: 'error',
      checks: { database: 'down' },
    });
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('is not subject to the request limit', async () => {
    process.env.THROTTLE_DISABLED = 'false';
    process.env.THROTTLE_LIMIT = '3';
    await createApp();

    for (let i = 0; i < 6; i++) {
      await api().get('/api/health/live').expect(200);
    }
    // Check that the limit is active on other routes
    for (let i = 0; i < 3; i++) await api().get('/api/auth/me').expect(401);
    await api().get('/api/auth/me').expect(429);
  });
});
