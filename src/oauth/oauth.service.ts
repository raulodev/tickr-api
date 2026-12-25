import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { type AuthUser } from '../auth/auth-user.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  resolveMcpResource,
  resolveOAuthConsentUrl,
  resolveOAuthIssuer,
} from '../mcp/mcp-settings.js';
import { CimdService } from './cimd.service.js';
import {
  OAUTH_SCOPE,
  SUPPORTED_CLIENT_AUTH_METHODS,
  SUPPORTED_GRANT_TYPES,
  SUPPORTED_RESPONSE_TYPES,
  SUPPORTED_SCOPES,
  isAllowedRedirectUri,
} from './oauth-utils.js';

export { OAUTH_SCOPE };
const CODE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REFRESH_TTL_DAYS = 30;
const DEFAULT_ACCESS_TTL_SECONDS = 3600;
const PKCE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43,128}$/;

interface AuthorizationRequest {
  responseType: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state?: string;
  scope: string;
  resource: string;
}

interface OAuthClientRecord {
  id: string;
  name: string;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: string;
  scopes: string[];
  clientSecretHash: string | null;
}

type ParsedAuthorization =
  | { params: AuthorizationRequest }
  | { error: string; errorDescription: string; state?: string };

@Injectable()
export class OAuthService {
  readonly issuer: string;
  private readonly mcpResource: string;
  private readonly consentUrl: string;
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly cimd: CimdService,
    config: ConfigService,
  ) {
    this.issuer = resolveOAuthIssuer(config);
    this.mcpResource = resolveMcpResource(config);
    this.consentUrl = resolveOAuthConsentUrl(config);

    const configuredAccessTtl = Number(
      config.get<string>('OAUTH_ACCESS_TOKEN_TTL_SECONDS') ??
        DEFAULT_ACCESS_TTL_SECONDS,
    );
    this.accessTtlSeconds =
      Number.isInteger(configuredAccessTtl) && configuredAccessTtl > 0
        ? configuredAccessTtl
        : DEFAULT_ACCESS_TTL_SECONDS;

    const configuredRefreshDays = Number(
      config.get<string>('OAUTH_REFRESH_TOKEN_TTL_DAYS') ??
        DEFAULT_REFRESH_TTL_DAYS,
    );
    const refreshDays =
      Number.isFinite(configuredRefreshDays) && configuredRefreshDays > 0
        ? configuredRefreshDays
        : DEFAULT_REFRESH_TTL_DAYS;
    this.refreshTtlMs = refreshDays * 24 * 60 * 60 * 1000;
  }

  metadata() {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      registration_endpoint: `${this.issuer}/oauth/register`,
      scopes_supported: SUPPORTED_SCOPES,
      response_types_supported: SUPPORTED_RESPONSE_TYPES,
      response_modes_supported: ['query'],
      grant_types_supported: SUPPORTED_GRANT_TYPES,
      token_endpoint_auth_methods_supported: SUPPORTED_CLIENT_AUTH_METHODS,
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    };
  }

  /** Public GET /oauth/authorize: validates the request and sends the browser to the consent page. */
  async authorizeRedirect(raw: Record<string, unknown>): Promise<string> {
    const { client, redirectUri } = await this.loadClientAndRedirect(raw);
    const parsed = this.parseAuthorization(raw, client);
    if ('error' in parsed) {
      return this.errorRedirect(
        redirectUri,
        parsed.error,
        parsed.errorDescription,
        parsed.state,
      );
    }

    const url = new URL(this.consentUrl);
    const { params } = parsed;
    url.searchParams.set('response_type', params.responseType);
    url.searchParams.set('client_id', params.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', params.codeChallengeMethod);
    url.searchParams.set('scope', params.scope);
    url.searchParams.set('resource', params.resource);
    if (params.state) url.searchParams.set('state', params.state);
    return url.toString();
  }

  /** Authenticated GET /api/oauth/authorize: data for the consent screen. */
  async describeAuthorization(raw: Record<string, unknown>) {
    const { client, redirectUri } = await this.loadClientAndRedirect(raw);
    const parsed = this.parseAuthorization(raw, client);
    if ('error' in parsed) {
      throw new HttpException(
        { error: parsed.error, error_description: parsed.errorDescription },
        400,
      );
    }
    return {
      clientId: client.id,
      clientName: client.name,
      clientHost: this.clientHost(client.id),
      redirectUri,
      scope: parsed.params.scope,
      scopes: parsed.params.scope.split(' '),
      resource: parsed.params.resource,
    };
  }

  /** Authenticated POST /api/oauth/authorize: approves or denies and returns the client redirect URL. */
  async decideAuthorization(
    user: AuthUser,
    raw: Record<string, unknown>,
  ): Promise<{ redirectTo: string }> {
    const decision = this.getString(raw.decision);
    if (decision !== 'approve' && decision !== 'deny') {
      throw this.oauthError(
        400,
        'invalid_request',
        'decision must be approve or deny',
      );
    }
    const { client, redirectUri } = await this.loadClientAndRedirect(raw);
    const parsed = this.parseAuthorization(raw, client);
    if ('error' in parsed) {
      return {
        redirectTo: this.errorRedirect(
          redirectUri,
          parsed.error,
          parsed.errorDescription,
          parsed.state,
        ),
      };
    }
    const { params } = parsed;
    if (decision === 'deny') {
      return {
        redirectTo: this.errorRedirect(
          redirectUri,
          'access_denied',
          'The user denied the authorization request',
          params.state,
        ),
      };
    }

    const code = randomBytes(32).toString('base64url');
    await this.prisma.oAuthAuthorizationCode.create({
      data: {
        codeHash: this.hash(code),
        clientId: client.id,
        userId: user.sub,
        tenantId: user.tenantId,
        redirectUri: params.redirectUri,
        scope: params.scope,
        resource: params.resource,
        codeChallenge: params.codeChallenge,
        codeChallengeMethod: params.codeChallengeMethod,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    return {
      redirectTo: this.successRedirect(
        params.redirectUri,
        code,
        params.state,
      ),
    };
  }

  /** Public POST /oauth/register: RFC 7591 dynamic client registration. */
  async registerClient(raw: unknown) {
    if (!this.isObject(raw)) {
      throw this.oauthError(
        400,
        'invalid_client_metadata',
        'The client metadata must be a JSON object',
      );
    }

    const redirectUris = raw.redirect_uris;
    if (
      !Array.isArray(redirectUris) ||
      redirectUris.length === 0 ||
      redirectUris.length > 10 ||
      !redirectUris.every((uri) => typeof uri === 'string')
    ) {
      throw this.oauthError(
        400,
        'invalid_redirect_uri',
        'redirect_uris must be a non-empty array of up to 10 URLs',
      );
    }
    for (const uri of redirectUris) {
      if (!isAllowedRedirectUri(uri)) {
        throw this.oauthError(
          400,
          'invalid_redirect_uri',
          `The redirect URI is not allowed: ${uri}`,
        );
      }
    }

    const clientName = this.getString(raw.client_name)?.trim();
    if (clientName && clientName.length > 200) {
      throw this.oauthError(
        400,
        'invalid_client_metadata',
        'client_name must be 200 characters or fewer',
      );
    }

    const grantTypes = this.parseStringArray(
      raw.grant_types,
      ['authorization_code'],
      'grant_types',
    );
    if (grantTypes.some((type) => !SUPPORTED_GRANT_TYPES.includes(type))) {
      throw this.oauthError(
        400,
        'invalid_client_metadata',
        'Unsupported grant_types',
      );
    }

    const responseTypes = this.parseStringArray(
      raw.response_types,
      ['code'],
      'response_types',
    );
    if (
      responseTypes.some((type) => !SUPPORTED_RESPONSE_TYPES.includes(type))
    ) {
      throw this.oauthError(
        400,
        'invalid_client_metadata',
        'Unsupported response_types',
      );
    }

    const authMethod = this.getString(raw.token_endpoint_auth_method) ?? 'none';
    if (!SUPPORTED_CLIENT_AUTH_METHODS.includes(authMethod)) {
      throw this.oauthError(
        400,
        'invalid_client_metadata',
        'Unsupported token_endpoint_auth_method',
      );
    }

    let scopes = [...SUPPORTED_SCOPES];
    const requestedScope = this.getString(raw.scope);
    if (requestedScope) {
      const requested = requestedScope.split(/\s+/).filter(Boolean);
      if (
        requested.length === 0 ||
        requested.some((scope) => !SUPPORTED_SCOPES.includes(scope))
      ) {
        throw this.oauthError(
          400,
          'invalid_client_metadata',
          'Unsupported scope',
        );
      }
      scopes = [...new Set(requested)];
    }

    const clientId = randomUUID();
    const secret =
      authMethod === 'none' ? null : randomBytes(32).toString('base64url');
    await this.prisma.oAuthClient.create({
      data: {
        id: clientId,
        name: clientName || 'MCP client',
        redirectUris,
        grantTypes,
        responseTypes,
        tokenEndpointAuthMethod: authMethod,
        scopes,
        clientSecretHash: secret ? this.hash(secret) : null,
      },
    });

    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret && { client_secret: secret }),
      client_name: clientName || 'MCP client',
      redirect_uris: redirectUris,
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: authMethod,
      scope: scopes.join(' '),
    };
  }

  /** Public POST /oauth/token: authorization code and refresh token grants. */
  async token(raw: unknown, authorizationHeader?: string) {
    if (!this.isObject(raw)) {
      throw this.oauthError(
        400,
        'invalid_request',
        'The token request must be an object',
      );
    }
    const grantType = this.getString(raw.grant_type);
    if (!grantType) {
      throw this.oauthError(400, 'invalid_request', 'grant_type is required');
    }

    const { client, secret } = await this.authenticateClient(
      raw,
      authorizationHeader,
    );

    if (grantType === 'authorization_code') {
      return this.exchangeCode(client, secret, raw);
    }
    if (grantType === 'refresh_token') {
      return this.exchangeRefreshToken(client, secret, raw);
    }
    throw this.oauthError(
      400,
      'unsupported_grant_type',
      `Unsupported grant_type: ${grantType}`,
    );
  }

  private async exchangeCode(
    client: OAuthClientRecord,
    secret: string | undefined,
    raw: Record<string, unknown>,
  ) {
    this.assertClientAuthenticated(client, secret);

    const code = this.getString(raw.code);
    const redirectUri = this.getString(raw.redirect_uri);
    const codeVerifier = this.getString(raw.code_verifier);
    const resource = this.getString(raw.resource);
    if (!code || !redirectUri || !codeVerifier || !resource) {
      throw this.oauthError(
        400,
        'invalid_request',
        'code, redirect_uri, code_verifier and resource are required',
      );
    }

    const stored = await this.prisma.oAuthAuthorizationCode.findUnique({
      where: { codeHash: this.hash(code) },
    });
    if (!stored || stored.clientId !== client.id) {
      throw this.oauthError(400, 'invalid_grant', 'Invalid authorization code');
    }
    if (stored.usedAt) {
      await this.revokeFamily(stored.id);
      throw this.oauthError(400, 'invalid_grant', 'Invalid authorization code');
    }
    if (stored.expiresAt <= new Date()) {
      throw this.oauthError(400, 'invalid_grant', 'The authorization code expired');
    }
    if (stored.redirectUri !== redirectUri) {
      throw this.oauthError(400, 'invalid_grant', 'redirect_uri does not match');
    }
    if (stored.resource !== resource) {
      throw this.oauthError(400, 'invalid_grant', 'resource does not match');
    }
    if (stored.codeChallengeMethod !== 'S256') {
      throw this.oauthError(400, 'invalid_grant', 'Unsupported PKCE method');
    }
    if (!this.verifyPkce(codeVerifier, stored.codeChallenge)) {
      throw this.oauthError(400, 'invalid_grant', 'Invalid code_verifier');
    }

    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_tenantId: {
          userId: stored.userId,
          tenantId: stored.tenantId,
        },
      },
      select: { role: true },
    });
    if (!membership) {
      throw this.oauthError(400, 'invalid_grant', 'The user is no longer a member');
    }

    // Only one request can consume the code; a replay revokes its refresh tokens.
    const { count } = await this.prisma.oAuthAuthorizationCode.updateMany({
      where: { id: stored.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (count === 0) {
      await this.revokeFamily(stored.id);
      throw this.oauthError(400, 'invalid_grant', 'Invalid authorization code');
    }

    return this.issueTokenPair(
      stored.userId,
      stored.tenantId,
      client.id,
      stored.scope,
      stored.resource,
      stored.id,
    );
  }

  private async exchangeRefreshToken(
    client: OAuthClientRecord,
    secret: string | undefined,
    raw: Record<string, unknown>,
  ) {
    this.assertClientAuthenticated(client, secret);

    const refreshToken = this.getString(raw.refresh_token);
    const resource = this.getString(raw.resource);
    if (!refreshToken || !resource) {
      throw this.oauthError(
        400,
        'invalid_request',
        'refresh_token and resource are required',
      );
    }

    const stored = await this.prisma.oAuthRefreshToken.findUnique({
      where: { tokenHash: this.hash(refreshToken) },
    });
    if (!stored || stored.clientId !== client.id) {
      throw this.oauthError(400, 'invalid_grant', 'Invalid refresh token');
    }
    if (stored.revokedAt) {
      await this.revokeFamily(stored.familyId);
      throw this.oauthError(400, 'invalid_grant', 'Invalid refresh token');
    }
    if (stored.expiresAt <= new Date()) {
      throw this.oauthError(400, 'invalid_grant', 'The refresh token expired');
    }
    if (stored.resource !== resource) {
      throw this.oauthError(400, 'invalid_grant', 'resource does not match');
    }

    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_tenantId: {
          userId: stored.userId,
          tenantId: stored.tenantId,
        },
      },
      select: { role: true },
    });
    if (!membership) {
      throw this.oauthError(400, 'invalid_grant', 'The user is no longer a member');
    }

    const rotated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.oAuthRefreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) return null;
      const nextToken = randomBytes(32).toString('base64url');
      await tx.oAuthRefreshToken.create({
        data: {
          tokenHash: this.hash(nextToken),
          familyId: stored.familyId,
          clientId: stored.clientId,
          userId: stored.userId,
          tenantId: stored.tenantId,
          scope: stored.scope,
          resource: stored.resource,
          expiresAt: new Date(Date.now() + this.refreshTtlMs),
        },
      });
      return nextToken;
    });
    if (!rotated) {
      await this.revokeFamily(stored.familyId);
      throw this.oauthError(400, 'invalid_grant', 'Invalid refresh token');
    }

    const accessToken = await this.signAccessToken(
      stored.userId,
      stored.tenantId,
      client.id,
      stored.scope,
      stored.resource,
    );
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: this.accessTtlSeconds,
      refresh_token: rotated,
      scope: stored.scope,
    };
  }

  private async issueTokenPair(
    userId: string,
    tenantId: string,
    clientId: string,
    scope: string,
    resource: string,
    familyId: string,
  ) {
    const refreshToken = randomBytes(32).toString('base64url');
    await this.prisma.oAuthRefreshToken.create({
      data: {
        tokenHash: this.hash(refreshToken),
        familyId,
        clientId,
        userId,
        tenantId,
        scope,
        resource,
        expiresAt: new Date(Date.now() + this.refreshTtlMs),
      },
    });
    const accessToken = await this.signAccessToken(
      userId,
      tenantId,
      clientId,
      scope,
      resource,
    );
    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: this.accessTtlSeconds,
      refresh_token: refreshToken,
      scope,
    };
  }

  private signAccessToken(
    userId: string,
    tenantId: string,
    clientId: string,
    scope: string,
    resource: string,
  ) {
    return this.jwt.signAsync(
      {
        sub: userId,
        tenantId,
        client_id: clientId,
        scope,
        token_use: 'oauth',
      },
      {
        expiresIn: this.accessTtlSeconds,
        audience: resource,
        issuer: this.issuer,
      },
    );
  }

  private async loadClientAndRedirect(raw: Record<string, unknown>) {
    const clientId = this.getString(raw.client_id);
    const redirectUri = this.getString(raw.redirect_uri);
    if (!clientId || !redirectUri) {
      throw this.oauthError(
        400,
        'invalid_request',
        'client_id and redirect_uri are required',
      );
    }
    const client = await this.resolveClient(clientId);
    if (!client) {
      throw this.oauthError(400, 'invalid_request', 'Unknown client_id');
    }
    if (!client.redirectUris.includes(redirectUri)) {
      throw this.oauthError(400, 'invalid_request', 'Invalid redirect_uri');
    }
    return { client, redirectUri };
  }

  private parseAuthorization(
    raw: Record<string, unknown>,
    client: OAuthClientRecord,
  ): ParsedAuthorization {
    const state = this.getString(raw.state);
    if (raw.state !== undefined && (state === undefined || state.length > 1024)) {
      return {
        error: 'invalid_request',
        errorDescription: 'state must be a string of 1024 characters or fewer',
      };
    }

    const responseType = this.getString(raw.response_type);
    if (responseType !== 'code') {
      return {
        error: 'unsupported_response_type',
        errorDescription: 'response_type must be code',
        state,
      };
    }

    const codeChallenge = this.getString(raw.code_challenge);
    if (!codeChallenge || !PKCE_CHALLENGE.test(codeChallenge)) {
      return {
        error: 'invalid_request',
        errorDescription: 'code_challenge is required',
        state,
      };
    }
    const codeChallengeMethod = this.getString(raw.code_challenge_method);
    if (codeChallengeMethod !== 'S256') {
      return {
        error: 'invalid_request',
        errorDescription: 'code_challenge_method must be S256',
        state,
      };
    }

    const resource = this.getString(raw.resource);
    if (!resource || resource !== this.mcpResource) {
      return {
        error: 'invalid_target',
        errorDescription: 'resource must be the MCP server URL',
        state,
      };
    }

    const scope = (this.getString(raw.scope) || OAUTH_SCOPE)
      .split(/\s+/)
      .filter(Boolean);
    const allowed = client.scopes.length > 0 ? client.scopes : SUPPORTED_SCOPES;
    if (
      scope.length === 0 ||
      scope.some(
        (item) => !SUPPORTED_SCOPES.includes(item) || !allowed.includes(item),
      )
    ) {
      return {
        error: 'invalid_scope',
        errorDescription: 'Unsupported scope',
        state,
      };
    }

    return {
      params: {
        responseType,
        clientId: client.id,
        redirectUri: this.getString(raw.redirect_uri)!,
        codeChallenge,
        codeChallengeMethod,
        state,
        scope: [...new Set(scope)].join(' '),
        resource,
      },
    };
  }

  private successRedirect(
    redirectUri: string,
    code: string,
    state?: string,
  ): string {
    const url = new URL(redirectUri);
    url.searchParams.set('code', code);
    url.searchParams.set('iss', this.issuer);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  }

  private errorRedirect(
    redirectUri: string,
    error: string,
    errorDescription: string,
    state?: string,
  ): string {
    const url = new URL(redirectUri);
    url.searchParams.set('error', error);
    url.searchParams.set('error_description', errorDescription);
    url.searchParams.set('iss', this.issuer);
    if (state) url.searchParams.set('state', state);
    return url.toString();
  }

  private async authenticateClient(
    raw: Record<string, unknown>,
    authorizationHeader?: string,
  ): Promise<{ client: OAuthClientRecord; secret?: string }> {
    let clientId = this.getString(raw.client_id);
    let secret = this.getString(raw.client_secret);

    if (authorizationHeader?.startsWith('Basic ')) {
      const decoded = Buffer.from(
        authorizationHeader.slice(6).trim(),
        'base64',
      ).toString('utf8');
      const separator = decoded.indexOf(':');
      if (separator >= 0) {
        const basicId = this.decodeBasicPart(decoded.slice(0, separator));
        const basicSecret = this.decodeBasicPart(decoded.slice(separator + 1));
        if (clientId && clientId !== basicId) {
          throw this.oauthError(
            400,
            'invalid_request',
            'client_id does not match the Authorization header',
          );
        }
        clientId = basicId;
        secret = basicSecret;
      }
    }

    if (!clientId) {
      throw this.oauthError(400, 'invalid_request', 'client_id is required');
    }
    const client = await this.resolveClient(clientId);
    if (!client) {
      throw this.oauthError(401, 'invalid_client', 'Unknown client');
    }
    return { client, secret };
  }

  /**
   * Finds a registered client, or fetches and stores the metadata document of
   * a URL client_id (CIMD).
   */
  private async resolveClient(
    clientId: string,
  ): Promise<OAuthClientRecord | null> {
    const metadata = await this.cimd.resolve(clientId);
    if (!metadata) {
      return this.prisma.oAuthClient.findUnique({ where: { id: clientId } });
    }
    const data = {
      name: metadata.clientName,
      redirectUris: metadata.redirectUris,
      grantTypes: metadata.grantTypes,
      responseTypes: metadata.responseTypes,
      tokenEndpointAuthMethod: metadata.tokenEndpointAuthMethod,
      scopes: metadata.scopes,
      clientSecretHash: null,
    };
    return this.prisma.oAuthClient.upsert({
      where: { id: metadata.clientId },
      create: { id: metadata.clientId, ...data },
      update: data,
    });
  }

  private clientHost(clientId: string): string | null {
    if (!this.cimd.isUrlClientId(clientId)) return null;
    try {
      return new URL(clientId).host;
    } catch {
      return null;
    }
  }

  private assertClientAuthenticated(
    client: OAuthClientRecord,
    secret: string | undefined,
  ) {
    if (client.tokenEndpointAuthMethod === 'none') {
      // Public clients, including CIMD clients, must not send a secret.
      if (secret !== undefined) {
        throw this.oauthError(401, 'invalid_client', 'Client authentication failed');
      }
      return;
    }
    if (
      !secret ||
      !client.clientSecretHash ||
      !this.safeEqual(this.hash(secret), client.clientSecretHash)
    ) {
      throw this.oauthError(401, 'invalid_client', 'Client authentication failed');
    }
  }

  private verifyPkce(verifier: string, challenge: string): boolean {
    if (!PKCE_VERIFIER.test(verifier)) return false;
    const computed = createHash('sha256')
      .update(verifier)
      .digest('base64url');
    return this.safeEqual(computed, challenge);
  }

  private safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  }

  private decodeBasicPart(value: string): string {
    try {
      return decodeURIComponent(value.replace(/\+/g, ' '));
    } catch {
      return value;
    }
  }

  private parseStringArray(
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
      throw this.oauthError(
        400,
        'invalid_client_metadata',
        `${field} must be a non-empty array of strings`,
      );
    }
    return [...new Set(value)];
  }

  private revokeFamily(familyId: string) {
    return this.prisma.oAuthRefreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private getString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
  }

  private isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private oauthError(status: number, error: string, description: string) {
    return new HttpException(
      { error, error_description: description },
      status,
    );
  }
}
