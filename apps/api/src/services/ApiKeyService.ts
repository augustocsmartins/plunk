/**
 * Skeleton of the user API keys (stage 6, task A2; the endpoints, the screen and `requireAuth` support are E1). Keys are
 * `ak_` + 32 random bytes in base64url; only the SHA-256 hash is stored, and the plain text is returned once, on creation.
 */
import {createHash, randomBytes} from 'node:crypto';

import type {ApiKey} from '@plunk/db';

import {prisma} from '../database/prisma.js';

export const API_KEY_PREFIX = 'ak_';
const PREFIX_SHOWN = 8;

export const hashApiKey = (plain: string): string => createHash('sha256').update(plain).digest('hex');

export function generateApiKey(): {plain: string; prefix: string; hash: string} {
  const plain = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {plain, prefix: plain.slice(0, PREFIX_SHOWN), hash: hashApiKey(plain)};
}

/** The active (not revoked) key a plain text belongs to. */
export async function findActiveApiKey(plain: string): Promise<ApiKey | null> {
  if (!plain.startsWith(API_KEY_PREFIX)) return null;
  return prisma.apiKey.findFirst({where: {hash: hashApiKey(plain), revokedAt: null}});
}
