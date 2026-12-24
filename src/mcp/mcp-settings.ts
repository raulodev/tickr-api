import type { ConfigService } from '@nestjs/config';

const DEFAULT_PORT = '3000';

/** Canonical URL of the MCP endpoint, also the OAuth resource (audience). */
export function resolveMcpResource(config: ConfigService): string {
  return (
    config.get<string>('MCP_RESOURCE')?.trim() ||
    `http://localhost:${config.get<string>('PORT') ?? DEFAULT_PORT}/mcp`
  );
}

/** OAuth authorization server issuer. Defaults to the origin of the MCP resource. */
export function resolveOAuthIssuer(config: ConfigService): string {
  const configured = config.get<string>('OAUTH_ISSUER')?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return new URL(resolveMcpResource(config)).origin;
}

/** Public page where the browser user signs in and consents to an OAuth grant. */
export function resolveOAuthConsentUrl(config: ConfigService): string {
  const configured = config.get<string>('OAUTH_CONSENT_URL')?.trim();
  if (configured) return configured;
  const appUrl =
    config.get<string>('APP_URL')?.trim().replace(/\/+$/, '') ||
    `http://localhost:${DEFAULT_PORT}`;
  return `${appUrl}/oauth/consent`;
}
