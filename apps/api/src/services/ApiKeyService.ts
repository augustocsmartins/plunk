/**
 * User API keys (stage 6, task E1; TryPost `ApiKeyController`, `CreateApiKey`, Passport personal access tokens). A key is
 * `ak_` + 32 random bytes in base64url; only its SHA-256 hash is stored, and the plain text is returned once, on create and
 * regenerate. A key belongs to one user and one workspace and acts as that user, with the user's role: there are no scopes
 * per key (decision D11, TryPost parity). The `sk_` and `pk_` keys of the workspace are a separate thing and keep working.
 */
import {createHash, randomBytes} from 'node:crypto';

import type {ApiKey} from '@plunk/db';
import type {AuthResponse} from '@plunk/types';

import {ErrorCode, HttpException, NotFound, ValidationError} from '../exceptions/index.js';
import {prisma} from '../database/prisma.js';
import {MembershipService} from './MembershipService.js';
import {SecurityService} from './SecurityService.js';

export const API_KEY_PREFIX = 'ak_';
const PREFIX_SHOWN = 8;
export const API_KEY_NAME_MAX = 255;
/** The key is "expiring soon" in its last week. */
export const EXPIRING_SOON_DAYS = 7;
const LAST_USED_RESOLUTION_MS = 60_000;

export const hashApiKey = (plain: string): string => createHash('sha256').update(plain).digest('hex');

export function generateApiKey(): {plain: string; prefix: string; hash: string} {
  const plain = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {plain, prefix: plain.slice(0, PREFIX_SHOWN), hash: hashApiKey(plain)};
}

/** The key a plain text belongs to when it is not revoked and has not expired. */
export async function findActiveApiKey(plain: string, now = new Date()): Promise<ApiKey | null> {
  if (!plain.startsWith(API_KEY_PREFIX)) return null;
  return prisma.apiKey.findFirst({where: {hash: hashApiKey(plain), revokedAt: null, OR: [{expiresAt: null}, {expiresAt: {gt: now}}]}});
}

export type ApiKeyStatus = 'active' | 'expiring_soon' | 'expired';

export const statusOf = (key: Pick<ApiKey, 'expiresAt'>, now = new Date()): ApiKeyStatus => {
  if (!key.expiresAt) return 'active';
  if (key.expiresAt <= now) return 'expired';
  return key.expiresAt.getTime() - now.getTime() <= EXPIRING_SOON_DAYS * 86_400_000 ? 'expiring_soon' : 'active';
};

export interface ApiKeyDto {
  id: string;
  name: string;
  prefix: string;
  status: ApiKeyStatus;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export const toApiKeyDto = (key: ApiKey, now = new Date()): ApiKeyDto => ({
  id: key.id,
  name: key.name,
  prefix: key.prefix,
  status: statusOf(key, now),
  last_used_at: key.lastUsedAt?.toISOString() ?? null,
  expires_at: key.expiresAt?.toISOString() ?? null,
  created_at: key.createdAt.toISOString(),
});

const today = (now: Date): string => now.toISOString().slice(0, 10);

/** `ApiKeyRequestRules::store`: a name up to 255 characters, and an optional expiration day that is today or later; it ends with that day. */
export function validateApiKeyInput(body: unknown, now = new Date()): {name: string; expiresAt: Date | null} {
  const input = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const errors: Array<{field: string; message: string; code: string}> = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (input.name === undefined || name === '') errors.push({field: 'name', message: 'The name field is required.', code: 'validation.required'});
  else if (typeof input.name !== 'string' || name.length > API_KEY_NAME_MAX) errors.push({field: 'name', message: `The name must be at most ${API_KEY_NAME_MAX} characters.`, code: 'validation.max'});
  let expiresAt: Date | null = null;
  if (input.expires_at !== undefined && input.expires_at !== null && input.expires_at !== '') {
    const day = typeof input.expires_at === 'string' ? input.expires_at.slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) errors.push({field: 'expires_at', message: 'The expiration must be a valid date.', code: 'validation.date'});
    else if (day < today(now)) errors.push({field: 'expires_at', message: 'The expiration must be today or later.', code: 'validation.after_or_equal'});
    else expiresAt = new Date(`${day}T23:59:59.999Z`);
  }
  if (errors.length > 0) throw new ValidationError(errors, errors[0]!.message);
  return {name, expiresAt};
}

export async function createApiKey(workspaceId: string, userId: string, body: unknown): Promise<{key: ApiKey; plain: string}> {
  const {name, expiresAt} = validateApiKeyInput(body);
  const made = generateApiKey();
  const key = await prisma.apiKey.create({data: {workspaceId, userId, name, prefix: made.prefix, hash: made.hash, expiresAt}});
  return {key, plain: made.plain};
}

/** Active and expired keys of the workspace, newest first (revoked ones are gone from the list). */
export async function listApiKeys(workspaceId: string, query: {cursor?: string; limit?: unknown} = {}) {
  const size = Number.isInteger(Number(query.limit)) && Number(query.limit) > 0 ? Math.min(Number(query.limit), 100) : 25;
  const cursor = query.cursor ? Buffer.from(query.cursor, 'base64url').toString().split('|') : null;
  const at = cursor && !Number.isNaN(Date.parse(cursor[0] ?? '')) && cursor[1] ? {createdAt: new Date(cursor[0]!), id: cursor[1]} : null;
  const rows = await prisma.apiKey.findMany({
    where: {workspaceId, revokedAt: null, ...(at ? {OR: [{createdAt: {lt: at.createdAt}}, {createdAt: at.createdAt, id: {lt: at.id}}]} : {})},
    orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
    take: size + 1,
  });
  const items = rows.slice(0, size);
  const last = items.at(-1);
  return {items, nextCursor: rows.length > size && last ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString('base64url') : null};
}

async function ownKey(workspaceId: string, keyId: string): Promise<ApiKey> {
  const key = await prisma.apiKey.findFirst({where: {id: keyId, workspaceId, revokedAt: null}});
  if (!key) throw new NotFound('API key');
  return key;
}

export async function revokeApiKey(workspaceId: string, keyId: string): Promise<void> {
  const key = await ownKey(workspaceId, keyId);
  await prisma.apiKey.update({where: {id: key.id}, data: {revokedAt: new Date()}});
}

/** The same name and expiry in a new key, the old one revoked; an expired key comes back without an expiry. */
export async function regenerateApiKey(workspaceId: string, userId: string, keyId: string, now = new Date()): Promise<{key: ApiKey; plain: string}> {
  const old = await ownKey(workspaceId, keyId);
  const made = generateApiKey();
  const expiresAt = old.expiresAt && old.expiresAt > now ? old.expiresAt : null;
  const key = await prisma.$transaction(async tx => {
    await tx.apiKey.update({where: {id: old.id}, data: {revokedAt: now}});
    return tx.apiKey.create({data: {workspaceId, userId, name: old.name, prefix: made.prefix, hash: made.hash, expiresAt}});
  });
  return {key, plain: made.plain};
}

/**
 * The request context of a user API key. The key acts as its owner: the role is read from the owner's membership, so a
 * key of someone who left the workspace, or of a member, never reaches what the role does not allow.
 */
export async function authenticateUserApiKey(plain: string, method: string, now = new Date()): Promise<AuthResponse> {
  const key = await findActiveApiKey(plain, now);
  if (!key) throw new HttpException(401, 'Invalid or expired API key.', ErrorCode.INVALID_API_KEY);
  const membership = await MembershipService.getMembership(key.userId, key.workspaceId);
  if (!membership) throw new HttpException(401, 'The owner of this API key no longer belongs to the workspace.', ErrorCode.INVALID_API_KEY);
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase()) && (await SecurityService.isWorkspaceDisabled(key.workspaceId))) {
    throw new HttpException(403, 'This workspace has been disabled. Please contact support for assistance.', ErrorCode.WORKSPACE_DISABLED);
  }
  // One write a minute at most per key: the column answers "when was it last used", not "how often".
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS) {
    void prisma.apiKey.updateMany({where: {id: key.id}, data: {lastUsedAt: now}}).catch(() => undefined);
  }
  return {type: 'jwt', userId: key.userId, workspaceId: key.workspaceId, apiKeyId: key.id};
}
