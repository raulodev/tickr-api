import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { resolveOAuthIssuer } from '../mcp/mcp-settings.js';
import {
  SUPPORTED_GRANT_TYPES,
  SUPPORTED_RESPONSE_TYPES,
  SUPPORTED_SCOPES,
  isAllowedRedirectUri,
} from './oauth-utils.js';

const MAX_CLIENT_ID_LENGTH = 2048;
const MAX_DOCUMENT_BYTES = 5120;
const MAX_REDIRECT_URIS = 10;
const FETCH_TIMEOUT_MS = 5000;
const MIN_CACHE_MS = 60_000;
const MAX_CACHE_MS = 60 * 60_000;
const DEFAULT_CACHE_MS = 5 * 60_000;
const SHARED_SECRET_AUTH_METHOD = /^client_secret/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const JSON_CONTENT_TYPE = /^application\/([a-z0-9.+-]+\+)?json\b/i;

export interface CimdClientMetadata {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: 'none';
  scopes: string[];
}

/**
 * Resolves OAuth clients that use a Client ID Metadata Document
 * (draft-ietf-oauth-client-id-metadata-document) instead of dynamic registration.
 */
@Injectable()
export class CimdService {
  private readonly cache = new Map<
    string,
    { metadata: CimdClientMetadata; expiresAt: number }
  >();
  private readonly allowLoopback: boolean;

  constructor(config: ConfigService) {
    // Development exception of the draft: loopback metadata is allowed only
    // when the authorization server itself runs on a loopback address.
    this.allowLoopback = LOOPBACK_HOSTS.has(
      new URL(resolveOAuthIssuer(config)).hostname.replace(/^\[|\]$/g, ''),
    );
  }

  /** Returns true when client_id is a URL instead of a registered client identifier. */
  isUrlClientId(clientId: string): boolean {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(clientId);
  }

  /**
   * Fetches and validates the metadata document of a URL client_id.
   * Returns null for registered (non-URL) client identifiers.
   */
  async resolve(clientId: string): Promise<CimdClientMetadata | null> {
    if (!this.isUrlClientId(clientId)) return null;

    const cached = this.cache.get(clientId);
    if (cached) {
      if (cached.expiresAt > Date.now()) return cached.metadata;
      this.cache.delete(clientId);
    }

    const { metadata, ttlMs } = await this.fetchClientMetadata(clientId);
    if (ttlMs > 0) {
      this.cache.set(clientId, { metadata, expiresAt: Date.now() + ttlMs });
    }
    return metadata;
  }

  private async fetchClientMetadata(
    clientId: string,
  ): Promise<{ metadata: CimdClientMetadata; ttlMs: number }> {
    const url = this.validateClientIdUrl(clientId);
    await this.assertAllowedHost(url.hostname);

    let response: Response;
    try {
      response = await fetch(clientId, {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw this.transientError('Could not fetch the client metadata document');
    }

    if (response.status !== 200) {
      if (response.status >= 500) {
        throw this.transientError('Could not fetch the client metadata document');
      }
      throw this.invalidClient(
        'The client metadata document must be served with HTTP 200',
      );
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!JSON_CONTENT_TYPE.test(contentType.trim())) {
      throw this.invalidClient(
        'The client metadata document must be served as JSON',
      );
    }

    const raw = await this.readLimitedBody(response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw this.invalidClient('The client metadata document is not valid JSON');
    }

    const metadata = this.validateDocument(clientId, parsed);
    const ttlMs = this.cacheTtl(response.headers.get('cache-control'));
    return { metadata, ttlMs };
  }

  private validateClientIdUrl(clientId: string): URL {
    if (clientId.length > MAX_CLIENT_ID_LENGTH) {
      throw this.invalidClient('The client_id URL is too long');
    }
    if (!/^https:\/\//i.test(clientId)) {
      throw this.invalidClient('The client_id URL must use HTTPS');
    }
    let url: URL;
    try {
      url = new URL(clientId);
    } catch {
      throw this.invalidClient('The client_id URL is not valid');
    }
    if (url.protocol !== 'https:' || !url.hostname) {
      throw this.invalidClient('The client_id URL must use HTTPS');
    }
    if (url.username || url.password) {
      throw this.invalidClient('The client_id URL must not contain userinfo');
    }
    if (url.hash) {
      throw this.invalidClient('The client_id URL must not contain a fragment');
    }

    const schemeEnd = clientId.indexOf('://') + 3;
    const authorityEnd = clientId.slice(schemeEnd).search(/[/?#]/);
    const rawPath =
      authorityEnd < 0
        ? ''
        : clientId.slice(schemeEnd + authorityEnd).split(/[?#]/)[0];
    if (!rawPath.startsWith('/') || rawPath === '/') {
      throw this.invalidClient(
        'The client_id URL must contain a path other than /',
      );
    }
    const segments = rawPath.split('/');
    if (
      segments.some(
        (segment) =>
          segment === '.' ||
          segment === '..' ||
          /^(\.|%2e){1,2}$/i.test(segment),
      )
    ) {
      throw this.invalidClient(
        'The client_id URL must not contain dot path segments',
      );
    }
    return url;
  }

  private validateDocument(
    clientId: string,
    raw: unknown,
  ): CimdClientMetadata {
    if (!this.isObject(raw)) {
      throw this.invalidClient('The client metadata document must be an object');
    }
    if (raw.client_id !== clientId) {
      throw this.invalidClient(
        'The document client_id must match the client_id URL',
      );
    }
    if ('client_secret' in raw || 'client_secret_expires_at' in raw) {
      throw this.invalidClient(
        'The client metadata document must not contain a client secret',
      );
    }
    if ('jwks' in raw && 'jwks_uri' in raw) {
      throw this.invalidClient(
        'The client metadata document must not contain both jwks and jwks_uri',
      );
    }

    const clientName =
      typeof raw.client_name === 'string' ? raw.client_name.trim() : '';
    if (!clientName || clientName.length > 200) {
      throw this.invalidClient(
        'client_name must be a non-empty string of 200 characters or fewer',
      );
    }

    const redirectUris = raw.redirect_uris;
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      redirectUris.length > MAX_REDIRECT_URIS ||
      !redirectUris.every(
        (uri) => typeof uri === 'string' && isAllowedRedirectUri(uri),
      )
    ) {
      throw this.invalidClient(
        'redirect_uris must be a non-empty array of up to 10 allowed URLs',
      );
    }

    const grantTypes = this.intersect(
      this.readStringArray(raw.grant_types, ['authorization_code'], 'grant_types'),
      SUPPORTED_GRANT_TYPES,
    );
    if (grantTypes.length === 0) {
      throw this.invalidClient('The client does not support a supported grant_type');
    }

    const responseTypes = this.intersect(
      this.readStringArray(raw.response_types, ['code'], 'response_types'),
      SUPPORTED_RESPONSE_TYPES,
    );
    if (responseTypes.length === 0) {
      throw this.invalidClient(
        'The client does not support a supported response_type',
      );
    }

    this.validateAuthMethods(raw);

    let scopes = [...SUPPORTED_SCOPES];
    if (raw.scope !== undefined) {
      if (typeof raw.scope !== 'string') {
        throw this.invalidClient('scope must be a string');
      }
      const requested = raw.scope.split(/\s+/).filter(Boolean);
      const supported = this.intersect(requested, SUPPORTED_SCOPES);
      if (supported.length === 0) {
        throw this.invalidClient('The client does not request a supported scope');
      }
      scopes = supported;
    }

    return {
      clientId,
      clientName,
      redirectUris: [...new Set(redirectUris as string[])],
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod: 'none',
      scopes,
    };
  }

  private validateAuthMethods(raw: Record<string, unknown>): void {
    const plural = raw.token_endpoint_auth_methods_supported;
    const singular = raw.token_endpoint_auth_method;

    if (singular !== undefined && typeof singular !== 'string') {
      throw this.invalidClient('token_endpoint_auth_method must be a string');
    }

    if (plural !== undefined) {
      if (
        !Array.isArray(plural) ||
        plural.length === 0 ||
        !plural.every((method) => typeof method === 'string')
      ) {
        throw this.invalidClient(
          'token_endpoint_auth_methods_supported must be a non-empty array of strings',
        );
      }
      if (plural.some((method) => SHARED_SECRET_AUTH_METHOD.test(method))) {
        throw this.invalidClient(
          'Shared-secret client authentication is not allowed in a metadata document',
        );
      }
      if (
        typeof singular === 'string' &&
        singular &&
        !plural.includes(singular)
      ) {
        throw this.invalidClient(
          'token_endpoint_auth_method must be included in token_endpoint_auth_methods_supported',
        );
      }
      if (!plural.includes('none')) {
        throw this.invalidClient(
          'The client does not support the none token endpoint authentication method',
        );
      }
      return;
    }

    if (singular === undefined || singular === 'none') return;
    if (SHARED_SECRET_AUTH_METHOD.test(singular)) {
      throw this.invalidClient(
        'Shared-secret client authentication is not allowed in a metadata document',
      );
    }
    throw this.invalidClient(
      'The client does not support the none token endpoint authentication method',
    );
  }

  private async assertAllowedHost(hostname: string): Promise<void> {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
    let addresses: string[];
    if (isIP(host)) {
      addresses = [host];
    } else {
      try {
        const resolved = await lookup(host, { all: true, verbatim: true });
        addresses = resolved.map((entry) => entry.address);
      } catch {
        throw this.invalidClient('Could not resolve the client_id URL host');
      }
    }
    if (addresses.length === 0) {
      throw this.invalidClient('Could not resolve the client_id URL host');
    }
    for (const address of addresses) {
      if (isLoopbackAddress(address)) {
        if (this.allowLoopback) continue;
        throw this.invalidClient(
          'The client_id URL must not resolve to a loopback address',
        );
      }
      if (isSpecialUseAddress(address)) {
        throw this.invalidClient(
          'The client_id URL must not resolve to a special-use IP address',
        );
      }
    }
  }

  private async readLimitedBody(response: Response): Promise<string> {
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_DOCUMENT_BYTES) {
      throw this.invalidClient('The client metadata document is too large');
    }
    if (!response.body) {
      throw this.invalidClient('The client metadata document is empty');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_DOCUMENT_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw this.invalidClient('The client metadata document is too large');
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw this.transientError('Could not read the client metadata document');
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
      'utf8',
    );
  }

  private cacheTtl(cacheControl: string | null): number {
    if (!cacheControl) return DEFAULT_CACHE_MS;
    const directives = cacheControl.toLowerCase();
    if (/(^|,)\s*no-store\b/.test(directives)) return 0;
    if (/(^|,)\s*no-cache\b/.test(directives)) return 0;
    const match = directives.match(/(^|,)\s*max-age\s*=\s*(\d+)/);
    if (!match) return DEFAULT_CACHE_MS;
    const seconds = Number(match[2]);
    if (!Number.isFinite(seconds)) return DEFAULT_CACHE_MS;
    return Math.min(Math.max(seconds * 1000, MIN_CACHE_MS), MAX_CACHE_MS);
  }

  private readStringArray(
    value: unknown,
    fallback: string[],
    field: string,
  ): string[] {
    if (value === undefined) return [...fallback];
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every((item) => typeof item === 'string' && item.length > 0)
    ) {
      throw this.invalidClient(`${field} must be a non-empty array of strings`);
    }
    return [...new Set(value)];
  }

  private intersect(values: string[], allowed: string[]): string[] {
    return [...new Set(values.filter((value) => allowed.includes(value)))];
  }

  private invalidClient(description: string) {
    return new HttpException(
      { error: 'invalid_client', error_description: description },
      400,
    );
  }

  private transientError(description: string) {
    return new HttpException(
      { error: 'temporarily_unavailable', error_description: description },
      503,
    );
  }

  private isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

function isLoopbackAddress(address: string): boolean {
  const value = address.toLowerCase();
  if (value === '::1') return true;
  if (value.startsWith('::ffff:')) {
    return isLoopbackAddress(value.slice('::ffff:'.length));
  }
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value);
}

function isSpecialUseAddress(address: string): boolean {
  const value = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (value.includes('.')) {
    const mapped = value.startsWith('::ffff:')
      ? value.slice('::ffff:'.length)
      : value;
    if (isIP(mapped) === 4) return isSpecialUseIpv4(mapped);
  }
  if (isIP(value) === 4) return isSpecialUseIpv4(value);
  if (isIP(value) !== 6) return true;

  const first = parseInt(value.split(':')[0] || '0', 16);
  if (value === '::' || value === '0:0:0:0:0:0:0:0') return true;
  // fc00::/7 (unique local), fe80::/10 (link local), ff00::/8 (multicast).
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 documentation prefix.
  if (first === 0x2001 && value.startsWith('2001:db8:')) return true;
  return false;
}

function isSpecialUseIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}
