import {createHash, createHmac, timingSafeEqual} from 'node:crypto';

import {Prisma} from '@plunk/db';

import {prisma} from '../../database/prisma.js';

export const INSTAGRAM_PLATFORM = 'instagram';
export const WEBHOOK_INGRESS_BATCH_SIZE = 200;
export const WEBHOOK_INSERT_BATCH_SIZE = 500;
export const WEBHOOK_CLEANUP_BATCH_SIZE = 1000;
export const WEBHOOK_RETENTION_DAYS = 30;

const SIGNATURE_PATTERN = /^sha256=[0-9a-f]{64}$/i;

export interface InstagramIngressEvent {
  /** Professional account id (`entry.id`), the `platformUserId` of the SocialAccount. */
  accountId: string;
  /** `comments`, `mentions`, ... for `changes`; `message`, `postback`, `read`, `messaging` otherwise. */
  type: string;
  eventId: string;
  deliveryKey: string;
  event: unknown;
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
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function build(accountId: string, type: string, stableId: string | null, event: unknown, time: unknown) {
  const eventId =
    stableId ??
    `h-${createHash('sha256')
      .update(canonicalize({accountId, type, event, time: str(time)}))
      .digest('hex')
      .slice(0, 40)}`;
  return {accountId, type, eventId, deliveryKey: `ig:${accountId}:${type}:${eventId}`, event};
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
          events.push(build(accountId, field, stableId, change, entry.time));
        }
      }

      if (Array.isArray(entry.messaging)) {
        for (const rawItem of entry.messaging) {
          const item = asRecord(rawItem);
          if (!item) continue;
          const message = asRecord(item.message);
          const postback = asRecord(item.postback);
          let type = 'messaging';
          let stableId: string | null = null;
          if (message) {
            type = 'message';
            stableId = str(message.mid);
          } else if (postback) {
            type = 'postback';
            stableId = str(postback.mid);
          } else if (item.read) {
            type = 'read';
          }
          events.push(build(accountId, type, stableId, item, item.timestamp ?? entry.time));
        }
      }
    }
    return events;
  },

  /** Persists INGRESS/PENDING rows in batches; duplicates (provider retries) are ignored. Throws on DB failure. */
  async ingest(payload: unknown): Promise<{received: number}> {
    const events = this.splitPayload(payload);
    for (let i = 0; i < events.length; i += WEBHOOK_INSERT_BATCH_SIZE) {
      const batch = events.slice(i, i + WEBHOOK_INSERT_BATCH_SIZE);
      await prisma.webhookEvent.createMany({
        data: batch.map(e => ({
          kind: 'INGRESS' as const,
          deliveryKey: e.deliveryKey,
          object: 'instagram',
          payload: {accountId: e.accountId, type: e.type, eventId: e.eventId, event: e.event} as Prisma.InputJsonValue,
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
              where: {platform: INSTAGRAM_PLATFORM, platformUserId: {in: accountIds}, status: 'CONNECTED'},
              select: {workspaceId: true, platformUserId: true, connectedAt: true},
            })
          : [];

        const deliveries: Prisma.WebhookEventCreateManyInput[] = [];
        for (const row of rows) {
          const accountId = str(asRecord(row.payload)?.accountId);
          for (const account of accounts) {
            if (account.platformUserId !== accountId || account.connectedAt > row.createdAt) continue;
            deliveries.push({
              kind: 'DELIVERY',
              workspaceId: account.workspaceId,
              deliveryKey: `${row.deliveryKey}:${account.workspaceId}`,
              object: row.object,
              payload: row.payload as Prisma.InputJsonValue,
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
