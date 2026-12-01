import {createHash, createHmac, timingSafeEqual} from 'node:crypto';

import {Prisma, type SocialAccount} from '@plunk/db';
import {getInstagramMessageTrigger} from '@plunk/shared';
import type {InstagramLoginMethod} from '@plunk/types';

import {prisma} from '../../database/prisma.js';

export const INSTAGRAM_PLATFORM = 'instagram';
export const WEBHOOK_INGRESS_BATCH_SIZE = 200;
export const WEBHOOK_INSERT_BATCH_SIZE = 500;
export const WEBHOOK_CLEANUP_BATCH_SIZE = 1000;
export const WEBHOOK_RETENTION_DAYS = 30;

const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/i;

export interface InstagramIngressEvent {
  /** Meta's entry.id, either the professional account ID or its app-scoped alias. */
  accountId: string;
  /** `comments`, `mentions`, ... for `changes`; `message`, `postback`, `read`, `messaging` otherwise. */
  type: string;
  eventId: string;
  deliveryKey: string;
  event: unknown;
  occurredAt?: string;
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Stable JSON with sorted keys, so the same event hashes the same however it was grouped or spaced. */
function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function str(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function webhookDate(value: unknown): Date | undefined {
  const source = str(value);
  if (!source) return;
  const timestamp = /^\d+$/.test(source) ? Number(source) : NaN;
  const date = new Date(Number.isFinite(timestamp) ? timestamp * (timestamp < 100_000_000_000 ? 1000 : 1) : source);
  if (Number.isFinite(date.getTime())) return date;
}

function hashEvent(value: unknown): string {
  return createHash('sha256').update(canonicalize(value)).digest('hex').slice(0, 40);
}

function build(
  accountId: string,
  type: string,
  stableId: string | null,
  event: unknown,
  occurredAt: Date | undefined,
): InstagramIngressEvent {
  const time = occurredAt?.toISOString();
  const eventId = stableId ?? `h-${hashEvent({accountId, type, event, time})}`;
  return {accountId, type, eventId, deliveryKey: `ig:${accountId}:${type}:${eventId}`, event, occurredAt: time};
}

function postbackKey(item: Record<string, unknown>, postback: Record<string, unknown>, occurredAt: Date | undefined) {
  const id = str(item.event_id) ?? str(postback.event_id) ?? str(postback.id);
  if (id) return `id-${id}`;
  const actor = str(asRecord(item.sender)?.id);
  const payload = str(postback.payload);
  // mid identifies the opening message. The time identifies this tap on it.
  return actor && payload && occurredAt
    ? `tap-${hashEvent({actor, payload, mid: str(postback.mid), occurredAt: occurredAt.toISOString()})}`
    : null;
}

export function instagramAccountAliases(account: Pick<SocialAccount, 'platformUserId' | 'meta'>): string[] {
  const meta = asRecord(account.meta);
  const ids = [account.platformUserId, str(meta?.appScopedId), str(meta?.pageId)];
  return [...new Set(ids.filter((id): id is string => id !== null))];
}

/** One account per Workspace. If alias data is ambiguous, only a canonical match can route. */
export function resolveInstagramAccount<T extends Pick<SocialAccount, 'platformUserId' | 'meta'>>(
  accounts: readonly T[],
  accountId: string,
): T | undefined {
  const canonical = accounts.find(account => account.platformUserId === accountId);
  if (canonical) return canonical;
  const aliases = accounts.filter(account => instagramAccountAliases(account).includes(accountId));
  return aliases.length === 1 ? aliases[0] : undefined;
}

export function groupInstagramAccountsByWorkspace<T extends {workspaceId: string}>(accounts: readonly T[]) {
  const grouped = new Map<string, T[]>();
  for (const account of accounts) {
    const workspaceAccounts = grouped.get(account.workspaceId);
    if (workspaceAccounts) workspaceAccounts.push(account);
    else grouped.set(account.workspaceId, [account]);
  }
  return grouped;
}

export function instagramIdentityFilter(ids: string[]): Prisma.SocialAccountWhereInput {
  return {
    OR: [
      {platformUserId: {in: ids}},
      ...ids.flatMap(id => ['appScopedId', 'pageId'].map(field => ({meta: {path: [field], equals: id}}))),
    ],
  };
}

interface InstagramEventIdentity {
  sourceEventKey: string;
  networkUserId: string;
  networkUsername?: string;
  occurredAt: Date;
}

export type InstagramDeliveryEvent = InstagramEventIdentity & (
  | {source: 'COMMENT'; text: string; mediaId: string; originalMediaId?: string; adId?: string}
  | {source: 'DM' | 'STORY_REPLY'; text: string}
  | {source: 'POSTBACK'; payload: string; messageId?: string}
  | {source: 'SEEN'; messageId?: string; watermark?: string}
);

type InstagramDeliveryParseResult = {event: InstagramDeliveryEvent} | {
  reason: 'INVALID_EVENT' | 'UNSUPPORTED_EVENT' | 'SELF_EVENT' | 'ECHO' | 'DELETED_MESSAGE' | 'NO_TEXT';
};

/** Parses the Stage 2 stored envelope. Older rows may only have the time inside the event. */
export function parseInstagramDelivery(
  payload: unknown,
  receivedAt: Date,
  accountAliases: readonly string[],
): InstagramDeliveryParseResult {
  const envelope = asRecord(payload);
  const raw = asRecord(envelope?.event);
  if (!raw) return {reason: 'INVALID_EVENT'};

  const type = envelope?.type;
  const value = asRecord(raw.value);
  const item = value ?? raw;
  const occurredAt = webhookDate(item.timestamp ?? item.created_time ?? item.time) ?? webhookDate(envelope?.occurredAt);
  const identityTime = occurredAt ?? receivedAt;

  if (type === 'comments') {
    const commentId = str(item.id) ?? str(item.comment_id);
    const media = asRecord(item.media);
    const mediaId = str(media?.id) ?? str(item.media_id);
    const originalMediaId = str(media?.original_media_id) ?? str(item.original_media_id);
    const actor = asRecord(item.from);
    const networkUserId = str(actor?.id);
    if (!commentId || !mediaId || !networkUserId) return {reason: 'INVALID_EVENT'};
    if (accountAliases.includes(networkUserId)) return {reason: 'SELF_EVENT'};

    return {event: {
      source: 'COMMENT', sourceEventKey: `comment:${commentId}`, occurredAt: identityTime,
      networkUserId, networkUsername: str(actor?.username) ?? undefined,
      text: typeof item.text === 'string' ? item.text.trim() : '',
      mediaId,
      originalMediaId: originalMediaId && originalMediaId !== mediaId ? originalMediaId : undefined,
      adId: str(media?.ad_id ?? item.ad_id) ?? undefined,
    }};
  }

  const message = asRecord(item.message);
  const postback = asRecord(item.postback);
  const seen = asRecord(item.read ?? item.seen);
  if (!message && !postback && !seen) return {reason: 'UNSUPPORTED_EVENT'};

  const sender = asRecord(item.sender);
  const networkUserId = str(sender?.id);
  const recipient = str(asRecord(item.recipient)?.id);

  if (message?.is_echo === true) return {reason: 'ECHO'};
  if (message?.is_deleted === true) return {reason: 'DELETED_MESSAGE'};
  if (!networkUserId) return {reason: 'INVALID_EVENT'};
  if (accountAliases.includes(networkUserId)) return {reason: 'SELF_EVENT'};
  if (recipient && !accountAliases.includes(recipient)) return {reason: 'INVALID_EVENT'};

  const identity = {networkUserId, networkUsername: str(sender?.username) ?? undefined, occurredAt: identityTime};
  if (message) {
    if (message.is_unsupported === true) return {reason: 'UNSUPPORTED_EVENT'};
    const mid = str(message.mid);
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    if (!mid) return {reason: 'INVALID_EVENT'};
    if (!text) return {reason: 'NO_TEXT'};
    const story = asRecord(asRecord(message.reply_to)?.story);
    const trigger = getInstagramMessageTrigger({
      mid,
      reply_to: story ? {story: {id: str(story.id) ?? undefined, url: str(story.url) ?? undefined}} : undefined,
    });
    return {event: {...identity, ...trigger, text}};
  }

  if (postback) {
    const payload = str(postback.payload);
    const key = postbackKey(item, postback, occurredAt);
    if (!payload || !key) return {reason: 'INVALID_EVENT'};
    return {event: {
      ...identity, source: 'POSTBACK', sourceEventKey: `postback:${key}`, payload, messageId: str(postback.mid) ?? undefined,
    }};
  }

  const messageId = str(seen?.mid);
  const watermark = str(seen?.watermark);
  if (!messageId && !watermark) return {reason: 'INVALID_EVENT'};
  const key = hashEvent({networkUserId, messageId, watermark});
  return {event: {
    ...identity, source: 'SEEN', sourceEventKey: `seen:${key}`, messageId: messageId ?? undefined,
    watermark: watermark ?? undefined,
  }};
}

export const InstagramWebhookService = {
  /** GET handshake: returns the challenge to echo, or null when it must be refused. */
  verifyChallenge(query: Record<string, unknown>, verifyToken: string): string | null {
    const mode = str(query['hub.mode']);
    const token = str(query['hub.verify_token']);
    const challenge = str(query['hub.challenge']);
    if (mode !== 'subscribe' || !token || challenge === null || !safeEqual(token, verifyToken)) {
      return null;
    }
    return challenge;
  },

  /** HMAC-SHA256 over the exact bytes received; accepts any configured app secret. */
  verifySignature(rawBody: Buffer, header: string | undefined, secrets: string[]): boolean {
    if (!header || !SIGNATURE_PATTERN.test(header)) return false;
    const received = header.toLowerCase();
    let ok = false;
    for (const secret of secrets) {
      if (!secret) continue;
      const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
      if (safeEqual(received, expected)) ok = true;
    }
    return ok;
  },

  /** Splits a Meta payload into one event per change / messaging item. Unknown shapes are dropped. */
  splitPayload(payload: unknown): InstagramIngressEvent[] {
    const root = asRecord(payload);
    if (!root || root.object !== 'instagram' || !Array.isArray(root.entry)) return [];

    const events: InstagramIngressEvent[] = [];
    for (const rawEntry of root.entry) {
      const entry = asRecord(rawEntry);
      const accountId = str(entry?.id);
      if (!entry || !accountId) continue;

      if (Array.isArray(entry.changes)) {
        for (const rawChange of entry.changes) {
          const change = asRecord(rawChange);
          const field = str(change?.field);
          if (!change || !field) continue;
          const value = asRecord(change.value);
          const stableId = field === 'comments' ? (str(value?.id) ?? str(value?.comment_id)) : null;
          events.push(build(
            accountId, field, stableId, change,
            webhookDate(value?.timestamp ?? value?.created_time) ?? webhookDate(entry.time),
          ));
        }
      }

      if (Array.isArray(entry.messaging)) {
        for (const rawItem of entry.messaging) {
          const item = asRecord(rawItem);
          if (!item) continue;
          const message = asRecord(item.message);
          const postback = asRecord(item.postback);
          const occurredAt = webhookDate(item.timestamp) ?? webhookDate(entry.time);
          let type = 'messaging';
          let stableId: string | null = null;
          if (message) {
            type = 'message';
            stableId = str(message.mid);
          } else if (postback) {
            type = 'postback';
            stableId = postbackKey(item, postback, occurredAt);
          } else if (item.read || item.seen) {
            type = 'read';
          }
          events.push(build(accountId, type, stableId, item, occurredAt));
        }
      }
    }
    return events;
  },

  /** Persists INGRESS/PENDING rows in batches; duplicates (provider retries) are ignored. Throws on DB failure. */
  async ingest(payload: unknown, method?: InstagramLoginMethod): Promise<{received: number}> {
    const events = this.splitPayload(payload);
    for (let i = 0; i < events.length; i += WEBHOOK_INSERT_BATCH_SIZE) {
      const batch = events.slice(i, i + WEBHOOK_INSERT_BATCH_SIZE);
      await prisma.webhookEvent.createMany({
        data: batch.map(e => ({
          kind: 'INGRESS' as const,
          deliveryKey: method ? `${e.deliveryKey}:${method}` : e.deliveryKey,
          object: 'instagram',
          payload: {
            accountId: e.accountId, type: e.type, eventId: e.eventId, event: e.event,
            ...(method && {method}),
            ...(e.occurredAt ? {occurredAt: e.occurredAt} : {}),
          } as Prisma.InputJsonValue,
        })),
        skipDuplicates: true,
      });
    }
    return {received: events.length};
  },

  /**
   * Fans one batch of pending INGRESS rows out into one DELIVERY per Workspace with a CONNECTED
   * link that existed at reception. Rows are locked with SKIP LOCKED, so concurrent drains never
   * share work, and everything commits or rolls back together. Returns the rows handled.
   */
  async fanOutBatch(limit = WEBHOOK_INGRESS_BATCH_SIZE): Promise<number> {
    return prisma.$transaction(
      async tx => {
        const locked = await tx.$queryRaw<{id: string}[]>`
          SELECT "id" FROM "webhook_events"
          WHERE "kind" = 'INGRESS' AND "status" = 'PENDING'
          ORDER BY "createdAt", "id"
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        `;
        if (locked.length === 0) return 0;

        const rows = await tx.webhookEvent.findMany({where: {id: {in: locked.map(r => r.id)}}});
        const accountIds = [
          ...new Set(rows.map(r => str(asRecord(r.payload)?.accountId)).filter((v): v is string => v !== null)),
        ];
        const accounts = accountIds.length
          ? await tx.socialAccount.findMany({
              where: {
                platform: {equals: INSTAGRAM_PLATFORM, mode: 'insensitive'},
                status: 'CONNECTED',
                ...instagramIdentityFilter(accountIds),
              },
              select: {id: true, workspaceId: true, platformUserId: true, connectedAt: true, meta: true, metaLogin: true},
            })
          : [];

        const channels = await tx.instagramAutomationChannel.findMany({
          where: {platformUserId: {in: [...new Set(accounts.map(account => account.platformUserId))]}},
          select: {platformUserId: true, epoch: true},
        });
        const epochs = new Map(channels.map(channel => [channel.platformUserId, channel.epoch]));
        const accountsByWorkspace = groupInstagramAccountsByWorkspace(accounts);

        const deliveries: Prisma.WebhookEventCreateManyInput[] = [];
        for (const row of rows) {
          const payload = asRecord(row.payload);
          const accountId = str(payload?.accountId);
          if (!accountId) continue;
          for (const [workspaceId, workspaceAccounts] of accountsByWorkspace) {
            const account = resolveInstagramAccount(
              payload?.method ? workspaceAccounts.filter(candidate => candidate.metaLogin === payload.method) : workspaceAccounts,
              accountId,
            );
            if (!account || account.connectedAt > row.createdAt) continue;
            deliveries.push({
              kind: 'DELIVERY',
              workspaceId,
              deliveryKey: `${row.deliveryKey}:${workspaceId}`,
              object: row.object,
              createdAt: row.createdAt,
              payload: {
                ...payload,
                socialAccountId: account.id,
                ownerEpoch: epochs.get(account.platformUserId) ?? null,
                receivedAt: row.createdAt.toISOString(),
              } as Prisma.InputJsonValue,
            });
          }
        }

        for (let i = 0; i < deliveries.length; i += WEBHOOK_INSERT_BATCH_SIZE) {
          await tx.webhookEvent.createMany({data: deliveries.slice(i, i + WEBHOOK_INSERT_BATCH_SIZE), skipDuplicates: true});
        }

        await tx.webhookEvent.updateMany({
          where: {id: {in: rows.map(r => r.id)}},
          data: {status: 'PROCESSED', processedAt: new Date(), payload: {}},
        });
        return rows.length;
      },
      {timeout: 30_000},
    );
  },

  /** Drains every pending INGRESS row in bounded batches. */
  async drain(batchSize = WEBHOOK_INGRESS_BATCH_SIZE, maxBatches = 500): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
      const handled = await this.fanOutBatch(batchSize);
      total += handled;
      if (handled < batchSize) break;
    }
    return total;
  },

  /** Deletes finished (PROCESSED/FAILED) events older than the retention window, in bounded batches. */
  async cleanup(retentionDays = WEBHOOK_RETENTION_DAYS, now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
    let total = 0;
    for (;;) {
      const deleted = await prisma.$executeRaw`
        DELETE FROM "webhook_events"
        WHERE "id" IN (
          SELECT "id" FROM "webhook_events"
          WHERE "status" IN ('PROCESSED', 'FAILED') AND "createdAt" < ${cutoff}
          LIMIT ${WEBHOOK_CLEANUP_BATCH_SIZE}
        )
      `;
      total += deleted;
      if (deleted < WEBHOOK_CLEANUP_BATCH_SIZE) return total;
    }
  },
};
