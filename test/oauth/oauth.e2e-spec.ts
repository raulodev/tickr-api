import { createHash, randomBytes } from 'node:crypto';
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

const { getProvider, isCredentialsValid, lookup } = vi.hoisted(() => {
  const isCredentialsValid = vi.fn();
  const lookup = vi.fn();
  return {
    isCredentialsValid,
    lookup,
    getProvider: vi.fn(() => ({ isCredentialsValid })),
  };
});

vi.mock('../../src/auth/providers/auth-provider.factory.js', () => ({
  AuthProviderFactory: { getProvider },
}));

vi.mock('node:dns/promises', () => ({ lookup }));

const RESOURCE = 'http://localhost:3000/mcp';
const ISSUER = 'http://localhost:3000';
const REDIRECT_URI = 'http://127.0.0.1:5555/callback';

function pkce() {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('OAuth 2.1 authorization server (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const fetchMock = vi.fn();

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
    process.env.MCP_RESOURCE = RESOURCE;
    process.env.OAUTH_ISSUER = ISSUER;
    process.env.APP_URL = ISSUER;
    delete process.env.OAUTH_CONSENT_URL;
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
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    vi.stubGlobal('fetch', fetchMock);
    await prisma.oAuthRefreshToken.deleteMany();
    await prisma.oAuthAuthorizationCode.deleteMany();
    await prisma.oAuthClient.deleteMany();
    await prisma.issue.deleteMany();
    await prisma.project.deleteMany();
    await prisma.membership.deleteMany();
    await prisma.user.deleteMany();
    await prisma.tenant.deleteMany();
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllGlobals();
  });

  const registerClient = async (
    overrides: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> => {
    const response = await api()
      .post('/oauth/register')
      .send({
        client_name: 'Test MCP client',
        redirect_uris: [REDIRECT_URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'mcp',
        ...overrides,
      })
      .expect(201);
    return response.body;
  };

  const authorizeParams = (
    clientId: string,
    challenge: string,
    overrides: Record<string, string> = {},
  ) => ({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: 'mcp',
    resource: RESOURCE,
    ...overrides,
  });

  const authorizeCode = async (
    token: string,
    clientId: string,
    verifier: string,
    challenge: string,
  ) => {
    const body = authorizeParams(clientId, challenge);
    const described = await api()
      .get('/api/oauth/authorize')
      .query(body)
      .set(bearer(token))
      .expect(200);
    expect(described.body).toMatchObject({
      clientId,
      clientName: 'Test MCP client',
      redirectUri: REDIRECT_URI,
      scope: 'mcp',
      scopes: ['mcp'],
      resource: RESOURCE,
    });

    const decision = await api()
      .post('/api/oauth/authorize')
      .set(bearer(token))
      .send({ ...body, decision: 'approve' })
      .expect(200);
    const redirect = new URL(decision.body.redirectTo as string);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
    expect(redirect.searchParams.get('state')).toBe('state-123');
    expect(redirect.searchParams.get('iss')).toBe(ISSUER);
    const code = redirect.searchParams.get('code');
    expect(code).toBeTruthy();
    return { code: code as string, verifier };
  };

  it('publishes the authorization server metadata and protected resource metadata', async () => {
    const metadata = await api()
      .get('/.well-known/oauth-authorization-server')
      .expect(200);
    expect(metadata.body).toMatchObject({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      registration_endpoint: `${ISSUER}/oauth/register`,
      scopes_supported: ['mcp'],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: [
        'none',
        'client_secret_post',
        'client_secret_basic',
      ],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });

    const openid = await api()
      .get('/.well-known/openid-configuration')
      .expect(200);
    expect(openid.body.issuer).toBe(ISSUER);

    const resource = await api()
      .get('/.well-known/oauth-protected-resource/mcp')
      .expect(200);
    expect(resource.body).toMatchObject({
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ['mcp'],
      resource_name: 'Tickr MCP',
    });
  });

  it('registers a client and redirects the browser to the consent page', async () => {
    const client = await registerClient();
    expect(client).toMatchObject({
      client_name: 'Test MCP client',
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
    });
    expect(client.client_id).toBeTruthy();
    expect(client).not.toHaveProperty('client_secret');

    const { challenge } = pkce();
    const response = await api()
      .get('/oauth/authorize')
      .query(authorizeParams(client.client_id as string, challenge))
      .expect(302);
    const location = new URL(response.headers.location as string);
    expect(location.origin + location.pathname).toBe(
      'http://localhost:3000/oauth/consent',
    );
    expect(location.searchParams.get('client_id')).toBe(client.client_id);
    expect(location.searchParams.get('code_challenge')).toBe(challenge);
    expect(location.searchParams.get('resource')).toBe(RESOURCE);
  });

  it('accepts a CIMD client_id without dynamic registration', async () => {
    const clientId = 'https://client.example.com/oauth/client.json';
    const document = {
      client_id: clientId,
      client_name: 'CIMD MCP client',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
    };
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify(document), {
        headers: {
          'content-type': 'application/json',
          'cache-control': 'max-age=300',
        },
      }),
    );

    const token = await loginUser('admin@test.com');
    const { verifier, challenge } = pkce();
    const body = authorizeParams(clientId, challenge);

    const described = await api()
      .get('/api/oauth/authorize')
      .query(body)
      .set(bearer(token))
      .expect(200);
    expect(described.body).toMatchObject({
      clientId,
      clientName: 'CIMD MCP client',
      clientHost: 'client.example.com',
      redirectUri: REDIRECT_URI,
      scope: 'mcp',
      resource: RESOURCE,
    });

    const decision = await api()
      .post('/api/oauth/authorize')
      .set(bearer(token))
      .send({ ...body, decision: 'approve' })
      .expect(200);
    const redirect = new URL(decision.body.redirectTo as string);
    const code = redirect.searchParams.get('code') as string;
    expect(code).toBeTruthy();
    expect(redirect.searchParams.get('iss')).toBe(ISSUER);

    const tokenResponse = await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(200);
    expect(tokenResponse.body.access_token).toBeTruthy();
    expect(tokenResponse.body.refresh_token).toBeTruthy();

    // The metadata document is cached across authorization and token requests.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const stored = await prisma.oAuthClient.findUnique({
      where: { id: clientId },
    });
    expect(stored).toMatchObject({
      name: 'CIMD MCP client',
      tokenEndpointAuthMethod: 'none',
    });
  });

  it('rejects invalid CIMD metadata and secrets from a public CIMD client', async () => {
    const clientId = 'https://client.example.com/oauth/invalid.json';
    const document = {
      client_id: clientId,
      client_name: 'CIMD MCP client',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const { verifier, challenge } = pkce();

    fetchMock.mockResolvedValueOnce(
      json({ ...document, client_id: 'https://client.example.com/other.json' }),
    );
    const mismatch = await api()
      .get('/oauth/authorize')
      .query(authorizeParams(clientId, challenge))
      .expect(400);
    expect(mismatch.body.error).toBe('invalid_client');

    await api()
      .get('/oauth/authorize')
      .query(authorizeParams('http://client.example.com/oauth/client.json', challenge))
      .expect(400);

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await api()
      .get('/oauth/authorize')
      .query(authorizeParams(clientId, challenge))
      .expect(503);

    const token = await loginUser('admin@test.com');
    fetchMock.mockResolvedValueOnce(json(document));
    const body = authorizeParams(clientId, challenge);
    const decision = await api()
      .post('/api/oauth/authorize')
      .set(bearer(token))
      .send({ ...body, decision: 'approve' })
      .expect(200);
    const code = new URL(decision.body.redirectTo as string).searchParams.get(
      'code',
    ) as string;

    await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        client_secret: 'unexpected-secret',
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(401);

    await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(200);
  });

  it('rejects invalid registration metadata', async () => {
    await api()
      .post('/oauth/register')
      .send({ redirect_uris: ['http://example.com/callback'] })
      .expect(400);
    await api()
      .post('/oauth/register')
      .send({ redirect_uris: ['http://127.0.0.1/callback#fragment'] })
      .expect(400);
    await api()
      .post('/oauth/register')
      .send({
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: 'private_key_jwt',
      })
      .expect(400);
    await api()
      .post('/oauth/register')
      .send({ redirect_uris: [REDIRECT_URI], grant_types: ['client_credentials'] })
      .expect(400);
  });

  it('issues tokens with PKCE and accepts them on the MCP endpoint', async () => {
    const token = await loginUser('admin@test.com');
    const me = await api().get('/api/auth/me').set(bearer(token)).expect(200);
    const project = await api()
      .post('/api/projects')
      .set(bearer(token))
      .send({ name: 'OAuth Project', key: 'OAUTH' })
      .expect(201);

    const client = await registerClient();
    const { verifier, challenge } = pkce();
    const { code } = await authorizeCode(
      token,
      client.client_id as string,
      verifier,
      challenge,
    );

    const tokenResponse = await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(200);
    expect(tokenResponse.body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'mcp',
    });
    const accessToken = tokenResponse.body.access_token as string;
    expect(accessToken).toBeTruthy();
    expect(tokenResponse.body.refresh_token).toBeTruthy();

    // The same code cannot be redeemed twice.
    await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(400);

    const mcp = await connectMcpClient(app, { token: accessToken });
    try {
      const result = await mcp.callTool({ name: 'list-projects', arguments: {} });
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(
        (result.content as { type: string; text: string }[])[0].text,
      );
      expect(body.data).toEqual([
        expect.objectContaining({
          id: project.body.id,
          key: 'OAUTH',
          name: 'OAuth Project',
        }),
      ]);
    } finally {
      await mcp.close();
    }
    expect(me.body.tenantId).toBeTruthy();
  });

  it('rejects a wrong verifier, redirect mismatch and wrong resource', async () => {
    const token = await loginUser('admin@test.com');
    const client = await registerClient();
    const { verifier, challenge } = pkce();
    const { code } = await authorizeCode(
      token,
      client.client_id as string,
      verifier,
      challenge,
    );

    const wrongVerifier = randomBytes(48).toString('base64url');
    const base = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: client.client_id,
      resource: RESOURCE,
    };
    const badVerifier = await api()
      .post('/oauth/token')
      .send({ ...base, code_verifier: wrongVerifier })
      .expect(400);
    expect(badVerifier.body.error).toBe('invalid_grant');

    const badRedirect = await api()
      .post('/oauth/token')
      .send({
        ...base,
        code_verifier: verifier,
        redirect_uri: 'http://127.0.0.1:5555/other',
      })
      .expect(400);
    expect(badRedirect.body.error).toBe('invalid_grant');

    const badResource = await api()
      .post('/oauth/token')
      .send({
        ...base,
        code_verifier: verifier,
        resource: 'http://localhost:3000/other',
      })
      .expect(400);
    expect(badResource.body.error).toBe('invalid_grant');

    // The code was not consumed by the failed attempts.
    await api()
      .post('/oauth/token')
      .send({ ...base, code_verifier: verifier })
      .expect(200);
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const token = await loginUser('admin@test.com');
    const client = await registerClient();
    const { verifier, challenge } = pkce();
    const { code } = await authorizeCode(
      token,
      client.client_id as string,
      verifier,
      challenge,
    );
    const first = await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(200);

    const refreshed = await api()
      .post('/oauth/token')
      .send({
        grant_type: 'refresh_token',
        refresh_token: first.body.refresh_token,
        client_id: client.client_id,
        resource: RESOURCE,
      })
      .expect(200);
    expect(refreshed.body.access_token).toBeTruthy();
    expect(refreshed.body.refresh_token).not.toBe(first.body.refresh_token);
    expect(refreshed.body.scope).toBe('mcp');

    // Reusing the consumed refresh token fails and revokes the new token too.
    const reused = await api()
      .post('/oauth/token')
      .send({
        grant_type: 'refresh_token',
        refresh_token: first.body.refresh_token,
        client_id: client.client_id,
        resource: RESOURCE,
      })
      .expect(400);
    expect(reused.body.error).toBe('invalid_grant');

    await api()
      .post('/oauth/token')
      .send({
        grant_type: 'refresh_token',
        refresh_token: refreshed.body.refresh_token,
        client_id: client.client_id,
        resource: RESOURCE,
      })
      .expect(400);
  });

  it('authenticates confidential clients', async () => {
    const token = await loginUser('admin@test.com');
    const client = await registerClient({
      token_endpoint_auth_method: 'client_secret_basic',
    });
    expect(client.client_secret).toBeTruthy();
    const { verifier, challenge } = pkce();
    const { code } = await authorizeCode(
      token,
      client.client_id as string,
      verifier,
      challenge,
    );

    const body = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: RESOURCE,
    };
    await api()
      .post('/oauth/token')
      .set(
        'Authorization',
        `Basic ${Buffer.from(`${client.client_id}:wrong`).toString('base64')}`,
      )
      .send(body)
      .expect(401);

    await api()
      .post('/oauth/token')
      .set(
        'Authorization',
        `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64')}`,
      )
      .send(body)
      .expect(200);
  });

  it('redirects denied and invalid requests back to the client', async () => {
    const token = await loginUser('admin@test.com');
    const client = await registerClient();
    const { challenge } = pkce();
    const body = authorizeParams(client.client_id as string, challenge);

    const denied = await api()
      .post('/api/oauth/authorize')
      .set(bearer(token))
      .send({ ...body, decision: 'deny' })
      .expect(200);
    const deniedUrl = new URL(denied.body.redirectTo as string);
    expect(deniedUrl.searchParams.get('error')).toBe('access_denied');
    expect(deniedUrl.searchParams.get('state')).toBe('state-123');
    expect(deniedUrl.searchParams.get('iss')).toBe(ISSUER);

    const badResource = await api()
      .get('/oauth/authorize')
      .query(authorizeParams(client.client_id as string, challenge, { resource: 'http://example.com/mcp' }))
      .expect(302);
    const badUrl = new URL(badResource.headers.location as string);
    expect(badUrl.origin + badUrl.pathname).toBe(REDIRECT_URI);
    expect(badUrl.searchParams.get('error')).toBe('invalid_target');
    expect(badUrl.searchParams.get('iss')).toBe(ISSUER);

    const badChallenge = await api()
      .get('/oauth/authorize')
      .query(authorizeParams(client.client_id as string, challenge, { code_challenge_method: 'plain' }))
      .expect(302);
    expect(
      new URL(badChallenge.headers.location as string).searchParams.get('error'),
    ).toBe('invalid_request');

    await api()
      .get('/oauth/authorize')
      .query(authorizeParams('unknown-client', challenge))
      .expect(400);
    await api()
      .get('/oauth/authorize')
      .query(
        authorizeParams(client.client_id as string, challenge, {
          redirect_uri: 'http://127.0.0.1:5555/evil',
        }),
      )
      .expect(400);
  });

  it('rejects the OAuth token when the user loses the organization membership', async () => {
    const token = await loginUser('admin@test.com');
    const me = await api().get('/api/auth/me').set(bearer(token)).expect(200);
    const client = await registerClient();
    const { verifier, challenge } = pkce();
    const { code } = await authorizeCode(
      token,
      client.client_id as string,
      verifier,
      challenge,
    );
    const tokenResponse = await api()
      .post('/oauth/token')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: RESOURCE,
      })
      .expect(200);

    await prisma.membership.deleteMany({ where: { userId: me.body.sub } });

    await expect(
      connectMcpClient(app, { token: tokenResponse.body.access_token }),
    ).rejects.toThrow();

    await api()
      .post('/oauth/token')
      .send({
        grant_type: 'refresh_token',
        refresh_token: tokenResponse.body.refresh_token,
        client_id: client.client_id,
        resource: RESOURCE,
      })
      .expect(400);
  });
});
