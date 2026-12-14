import { createHash, randomBytes } from 'node:crypto';

export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const REVOKED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Opaque 256-bit token: it exists only in the client and, as a hash, in the database */
export const generateToken = () => randomBytes(32).toString('base64url');

/** SHA-256 is enough for a random high-entropy token (no slow hash like the one used for passwords) */
export const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');
