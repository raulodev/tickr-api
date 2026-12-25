import { HttpException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CimdService } from '../../src/oauth/cimd.service.js';

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));

vi.mock('node:dns/promises', () => ({ lookup }));

const CLIENT_ID = 'https://client.example.com/oauth/client.json';
const REDIRECT_URI = 'http://127.0.0.1:5555/callback';

function configWith(issuer: string): ConfigService {
  return {
    get: (key: string) => (key === 'OAUTH_ISSUER' ? issuer : undefined),
  } as unknown as ConfigService;
}

function jsonResponse(
  body: unknown,
  headers: Record<string, string> = {},
  status = 200,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function document(overrides: Record<string, unknown> = {}) {
  return {
    client_id: CLIENT_ID,
    client_name: 'Example MCP client',
    redirect_uris: [REDIRECT_URI],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: 'mcp',
    ...overrides,
  };
}

describe('CimdService', () => {
  const fetchMock = vi.fn();
  let service: CimdService;

  beforeEach(() => {
    vi.resetAllMocks();
    lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    vi.stubGlobal('fetch', fetchMock);
    service = new CimdService(configWith('https://auth.example.com'));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns null for a registered client identifier', async () => {
    await expect(service.resolve('6f1c2c1e-0000-4000-8000-000000000000')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetches and validates a metadata document with cache headers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(document(), { 'cache-control': 'max-age=300' }));

    const metadata = await service.resolve(CLIENT_ID);

    expect(fetchMock).toHaveBeenCalledWith(
      CLIENT_ID,
      expect.objectContaining({
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'application/json' },
      }),
    );
    expect(metadata).toEqual({
      clientId: CLIENT_ID,
      clientName: 'Example MCP client',
      redirectUris: [REDIRECT_URI],
      grantTypes: ['authorization_code', 'refresh_token'],
      responseTypes: ['code'],
      tokenEndpointAuthMethod: 'none',
      scopes: ['mcp'],
    });

    // Cached: a second request does not fetch again.
    await service.resolve(CLIENT_ID);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache a document with no-store', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(document(), { 'cache-control': 'no-store' })),
    );

    await service.resolve(CLIENT_ID);
    await service.resolve(CLIENT_ID);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('filters grant types, response types and scopes to supported values', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        document({
          grant_types: ['authorization_code', 'client_credentials'],
          response_types: ['code', 'token'],
          scope: 'mcp openid',
          token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
        }),
      ),
    );

    const metadata = await service.resolve(CLIENT_ID);

    expect(metadata).toMatchObject({
      grantTypes: ['authorization_code'],
      responseTypes: ['code'],
      scopes: ['mcp'],
      tokenEndpointAuthMethod: 'none',
    });
  });

  it('rejects client_id URLs that are not valid CIMD URLs', async () => {
    const invalid = [
      'http://client.example.com/oauth/client.json',
      'https://client.example.com',
      'https://client.example.com/',
      'https://user:pass@client.example.com/client.json',
      'https://client.example.com/client.json#fragment',
      'https://client.example.com/oauth/../client.json',
      'https://client.example.com/oauth/%2e%2e/client.json',
    ];
    for (const clientId of invalid) {
      await expect(service.resolve(clientId)).rejects.toMatchObject({
        status: 400,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('rejects metadata URLs on special-use addresses and unresolvable hosts', async () => {
    lookup.mockResolvedValueOnce([{ address: '169.254.169.254', family: 4 }]);
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });

    lookup.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });

    await expect(
      service.resolve('https://10.0.0.5/client.json'),
    ).rejects.toMatchObject({ status: 400 });

    lookup.mockRejectedValueOnce(new Error('ENOTFOUND'));
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows loopback only when the issuer itself is on loopback', async () => {
    lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    fetchMock.mockResolvedValue(jsonResponse(document()));

    await expect(
      service.resolve('https://127.0.0.1/client.json'),
    ).rejects.toMatchObject({ status: 400 });

    const devService = new CimdService(configWith('http://localhost:3000'));
    fetchMock.mockResolvedValue(
      jsonResponse(document({ client_id: 'https://127.0.0.1/client.json' })),
    );
    const metadata = await devService.resolve('https://127.0.0.1/client.json');
    expect(metadata?.clientId).toBe('https://127.0.0.1/client.json');
  });

  it('rejects non-200 responses, redirects and errors, and does not cache them', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302 }));
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 503 });

    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 503 });

    // Failed responses were not cached: a new fetch is attempted.
    fetchMock.mockResolvedValueOnce(jsonResponse(document()));
    await expect(service.resolve(CLIENT_ID)).resolves.toMatchObject({
      clientId: CLIENT_ID,
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('rejects wrong content types, malformed JSON and oversized documents', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(document()), {
        headers: { 'content-type': 'text/html' },
      }),
    );
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });

    fetchMock.mockResolvedValueOnce(
      new Response('{not json', { headers: { 'content-type': 'application/json' } }),
    );
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });

    fetchMock.mockResolvedValueOnce(
      jsonResponse(document({ padding: 'x'.repeat(6000) })),
    );
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject({ status: 400 });
  });

  it('rejects documents with mismatched client_id or forbidden fields', async () => {
    const invalidDocuments = [
      document({ client_id: 'https://client.example.com/other.json' }),
      document({ client_secret: 'secret' }),
      document({ client_secret_expires_at: 0 }),
      document({ client_name: '' }),
      document({ redirect_uris: [] }),
      document({ redirect_uris: ['http://example.com/callback'] }),
      document({ redirect_uris: [`${REDIRECT_URI}#frag`] }),
      document({ redirect_uris: ['javascript:alert(1)'] }),
      document({ grant_types: ['client_credentials'] }),
      document({ response_types: ['token'] }),
      document({ token_endpoint_auth_method: 'client_secret_basic' }),
      document({
        token_endpoint_auth_method: 'client_secret_post',
        token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
      }),
      document({ token_endpoint_auth_methods_supported: ['private_key_jwt'] }),
      document({
        token_endpoint_auth_method: 'none',
        token_endpoint_auth_methods_supported: ['private_key_jwt'],
      }),
      document({ scope: 'other' }),
      document({ jwks: {}, jwks_uri: 'https://client.example.com/jwks.json' }),
    ];
    for (const doc of invalidDocuments) {
      fetchMock.mockResolvedValueOnce(jsonResponse(doc));
      const error = await service.resolve(CLIENT_ID).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(400);
    }
  });
});
