export const OAUTH_SCOPE = 'mcp';
export const SUPPORTED_SCOPES = [OAUTH_SCOPE];
export const SUPPORTED_GRANT_TYPES = ['authorization_code', 'refresh_token'];
export const SUPPORTED_RESPONSE_TYPES = ['code'];
export const SUPPORTED_CLIENT_AUTH_METHODS = [
  'none',
  'client_secret_post',
  'client_secret_basic',
];

/** Accepts HTTPS, HTTP on loopback hosts, and private-use schemes without fragments. */
export function isAllowedRedirectUri(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') {
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  }
  // Private-use schemes of desktop and CLI clients (RFC 8252).
  return !['javascript:', 'data:', 'file:', 'blob:', 'about:', 'vbscript:'].includes(
    url.protocol,
  );
}
