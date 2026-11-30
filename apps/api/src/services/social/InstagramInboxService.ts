import {createHash} from 'node:crypto';

import type {InstagramSendOperation} from '@plunk/db';
import type {InstagramInboxPage, InstagramInboxSend, InstagramInboxThread} from '@plunk/types';

import {loadInstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {redis, wrapRedis} from '../../database/redis.js';
import {ConflictError, ErrorCode, HttpException, NotFound, RateLimitError} from '../../exceptions/index.js';

import {instagramAdapterForAccount, InstagramAdapterError, type InstagramConversation} from './InstagramAdapter.js';
import {getInstagramAutomationOwner} from './InstagramAutomationOwnership.js';
import {isMessagingWindowOpen} from './InstagramSendPolicy.js';
import {enqueueInstagramSend, getInstagramSendOperation, processInstagramSend} from './InstagramSendService.js';
import {instagramAccountAliases} from './InstagramWebhookService.js';
import {decryptSocialToken} from './socialTokenCrypto.js';

const CACHE_SECONDS = 12;
const CONVERSATION_PAGE_SIZE = 25;
const MESSAGE_LIMIT = 20;
const PROVIDER_READS_PER_MINUTE = 30;
const READ_LIMIT_SCRIPT = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
  return count
`;

type InboxScope = {workspaceId: string; socialAccountId: string};
type Owner = NonNullable<Awaited<ReturnType<typeof getInstagramAutomationOwner>>>;
type ReviewOperation = Pick<InstagramSendOperation, 'id' | 'status' | 'reason' | 'providerMessageId' | 'createdAt'>;
const sendSelect = {id: true, status: true, reason: true, providerMessageId: true, createdAt: true} as const;

function hash(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function unavailable() {
  return inboxError(409, 'OWNERSHIP_UNAVAILABLE');
}

function inboxError(status: number, reason: string) {
  const code = status === 409 ? ErrorCode.CONFLICT : status === 404 ? ErrorCode.RESOURCE_NOT_FOUND : ErrorCode.EXTERNAL_SERVICE_ERROR;
  return new HttpException(status, 'Instagram inbox request could not be completed', code, {reason});
}

async function requireOwner(scope: InboxScope, ownerEpoch?: number): Promise<Owner> {
  const account = await prisma.socialAccount.findFirst({
    where: {id: scope.socialAccountId, workspaceId: scope.workspaceId, platform: 'INSTAGRAM'},
    select: {platformUserId: true},
  });
  if (!account) throw new NotFound('Social channel');
  const owner = await prisma.$transaction(tx =>
    getInstagramAutomationOwner(tx, {...scope, platformUserId: account.platformUserId, ownerEpoch}, 'inbox'),
  );
  if (!owner) throw unavailable();
  return owner;
}

function metaConnection(owner: Owner) {
  const config = loadInstagramConfig();
  if (!config || !owner.account.accessToken) throw unavailable();
  const adapter = instagramAdapterForAccount(config, owner.account, {
    fetch: async (url, options) => {
      const count = await redis.eval(READ_LIMIT_SCRIPT, 1, `instagram:inbox:read-limit:${owner.account.platformUserId}`);
      if (Number(count) > PROVIDER_READS_PER_MINUTE) throw new InstagramAdapterError('RATE_LIMITED');
      return globalThis.fetch(url, options);
    },
  });
  if (!adapter) throw unavailable();
  return {adapter, token: decryptSocialToken(owner.account.accessToken, config.tokenEncryptionKey)};
}

function cacheKey(owner: Owner, type: 'list' | 'thread', id: string): string {
  return `instagram:inbox:${owner.account.id}:${owner.channel.epoch}:${type}:${hash(id)}`;
}

async function metaRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof HttpException) throw error;
    if (error instanceof InstagramAdapterError && error.code === 'RATE_LIMITED') throw new RateLimitError(undefined, 60);
    if (error instanceof InstagramAdapterError && error.code === 'TOKEN_REJECTED') throw unavailable();
    if (error instanceof InstagramAdapterError && error.code === 'REQUEST_REJECTED' && error.metaCode === 100) {
      throw inboxError(404, 'CONVERSATION_UNAVAILABLE');
    }
    throw inboxError(502, 'META_UNAVAILABLE');
  }
}

function threadContact(raw: InstagramConversation, aliases: string[]) {
  if (!raw.participants?.data.length || raw.detailsUnavailable) throw inboxError(409, 'CONVERSATION_DETAILS_UNAVAILABLE');
  const ownParticipant = raw.participants.data.some(person => aliases.includes(person.id));
  const others = raw.participants.data.filter(person => !aliases.includes(person.id));
  if (!ownParticipant) throw inboxError(404, 'CONVERSATION_UNAVAILABLE');
  if (others.length !== 1) throw inboxError(409, 'CONVERSATION_DETAILS_UNAVAILABLE');
  const [contact] = others;
  return {id: contact!.id, username: contact!.username ?? null};
}

async function loadThread(owner: Owner, id: string, fresh = false) {
  const aliases = instagramAccountAliases(owner.account);
  const read = async () => {
    const {adapter, token} = metaConnection(owner);
    const raw = await adapter.getConversation(token, id).catch((error: unknown) => {
      if (error instanceof InstagramAdapterError && error.metaCode === 1) {
        throw inboxError(409, 'CONVERSATION_DETAILS_UNAVAILABLE');
      }
      throw error;
    });
    if (raw.id !== id) throw inboxError(404, 'CONVERSATION_UNAVAILABLE');
    const contact = threadContact(raw, aliases);
    const time = (value?: string | null) => {
      const parsed = Date.parse(value ?? '');
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const messages = [...raw.messages?.data ?? []]
      .sort((a, b) => time(a.created_time) - time(b.created_time) || a.id.localeCompare(b.id))
      .slice(-MESSAGE_LIMIT)
      .map(message => ({
        id: message.id,
        text: message.message ?? '',
        fromMe: !!message.from && aliases.includes(message.from.id),
        fromUsername: message.from?.username ?? null,
        createdTime: message.created_time ?? null,
      }));
    const latestInbound = (raw.messages?.data ?? []).reduce((latest, message) => {
      const received = time(message.created_time);
      return message.from?.id === contact.id && received <= Date.now() ? Math.max(latest, received) : latest;
    }, 0);
    return {contact, messages, latestInbound};
  };
  return metaRead(() => fresh ? read() : wrapRedis(cacheKey(owner, 'thread', id), read, CACHE_SECONDS));
}

function sendDto(row: ReviewOperation): InstagramInboxSend {
  return {
    id: row.id, status: row.status, reason: row.reason,
    providerMessageId: row.providerMessageId, createdAt: row.createdAt.toISOString(),
  };
}

function checkIdempotency(op: InstagramSendOperation, scope: InboxScope, conversationId: string, text: string) {
  const payload = op.payload as {content?: {text?: string}} | null;
  if (op.socialAccountId !== scope.socialAccountId || op.workspaceId !== scope.workspaceId ||
      op.kind !== 'DM' || op.conversationId !== conversationId || payload?.content?.text !== text) {
    throw new ConflictError('Idempotency-Key was used for a different Instagram message', undefined, ErrorCode.IDEMPOTENCY_KEY_REUSED);
  }
}

export const InstagramInboxService = {
  async list(scope: InboxScope, after?: string): Promise<InstagramInboxPage> {
    const owner = await requireOwner(scope);
    const aliases = instagramAccountAliases(owner.account);
    const page = await metaRead(() => wrapRedis(cacheKey(owner, 'list', after ?? ''), async () => {
      const {adapter, token} = metaConnection(owner);
      const result = await adapter.listConversations(token, owner.account.platformUserId, {
        after, limit: CONVERSATION_PAGE_SIZE,
      });
      return {
        account: {id: owner.account.id, username: owner.account.username, instagramId: owner.account.platformUserId},
        nextCursor: result.nextCursor,
        conversations: result.data.map(raw => {
          const participants = raw.participants?.data ?? [];
          const others = participants.filter(person => !aliases.includes(person.id));
          const contact = participants.some(person => aliases.includes(person.id)) && others.length === 1
            ? {id: others[0]!.id, username: others[0]!.username ?? null}
            : null;
          const detailsUnavailable = raw.detailsUnavailable === true || !contact;
          const last = detailsUnavailable ? null : raw.messages?.data[0];
          return {
            id: raw.id, detailsUnavailable, contact,
            updatedTime: raw.updated_time ?? null,
            lastMessage: last ? {
              text: last.message ?? '',
              fromMe: !!last.from && aliases.includes(last.from.id),
              createdTime: last.created_time ?? null,
            } : null,
          };
        }),
      };
    }, CACHE_SECONDS));
    await requireOwner(scope, owner.channel.epoch);
    return page;
  },

  async detail(scope: InboxScope, conversationId: string): Promise<InstagramInboxThread> {
    const owner = await requireOwner(scope);
    const {contact, messages, latestInbound} = await loadThread(owner, conversationId);
    const [sendsToReview, interaction] = await Promise.all([
      prisma.instagramSendOperation.findMany({
        where: {...scope, conversationId, kind: 'DM', status: {in: ['SCHEDULED', 'RESERVED', 'UNCERTAIN']}},
        orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
        take: MESSAGE_LIMIT,
        select: sendSelect,
      }),
      prisma.instagramLastInteraction.findUnique({
        where: {socialAccountId_networkUserId: {socialAccountId: scope.socialAccountId, networkUserId: contact.id}},
        select: {kind: true, lastEventAt: true},
      }),
    ]);
    await requireOwner(scope, owner.channel.epoch);
    const now = new Date();
    return {
      id: conversationId, contact, messages, sendsToReview: sendsToReview.map(sendDto),
      windowOpen: isMessagingWindowOpen(interaction, now) || isMessagingWindowOpen({kind: 'DM', lastEventAt: new Date(latestInbound)}, now),
    };
  },

  async send(scope: InboxScope, conversationId: string, key: string, text: string): Promise<InstagramInboxSend> {
    const owner = await requireOwner(scope);
    const idempotencyKey = `inbox:${hash(scope.socialAccountId, key)}`;
    let op = await prisma.instagramSendOperation.findUnique({where: {idempotencyKey}});
    if (!op) {
      const {contact, latestInbound} = await loadThread(owner, conversationId, true);
      const result = await prisma.$transaction(async tx => {
        const current = await getInstagramAutomationOwner(tx, {
          ...scope, platformUserId: owner.account.platformUserId, ownerEpoch: owner.channel.epoch,
        }, 'inbox');
        if (!current) throw unavailable();
        if (latestInbound) {
          const identity = {socialAccountId: scope.socialAccountId, networkUserId: contact.id};
          const lastEventAt = new Date(latestInbound);
          const {count} = await tx.instagramLastInteraction.createMany({
            data: {...identity, kind: 'DM', lastEventAt}, skipDuplicates: true,
          });
          if (!count) await tx.instagramLastInteraction.updateMany({
            where: {...identity, lastEventAt: {lt: lastEventAt}}, data: {kind: 'DM', lastEventAt},
          });
        }
        return enqueueInstagramSend({
          ...scope, kind: 'DM', idempotencyKey, ownerEpoch: owner.channel.epoch,
          conversationId, recipientId: contact.id, content: {text},
        }, {db: tx});
      });
      if (result.status === 'not-owner') throw unavailable();
      op = result.operation;
    }
    checkIdempotency(op, scope, conversationId, text);
    if (op.status === 'SCHEDULED' && op.ownerEpoch === owner.channel.epoch) {
      const operationId = op.id;
      // The send sweep settles an interrupted reservation. Report its durable state to the caller.
      const result = await processInstagramSend(operationId).catch(async (error: unknown) => {
        const persisted = await getInstagramSendOperation(operationId);
        if (!persisted) throw error;
        return {status: 'persisted' as const, operation: persisted};
      });
      op = result.status === 'skipped' ? await getInstagramSendOperation(operationId) ?? op : result.operation;
      if (op.status === 'SENT') await redis.del(cacheKey(owner, 'thread', conversationId)).catch(() => undefined);
    }
    await requireOwner(scope, owner.channel.epoch);
    if (op.status === 'FAILED') {
      const reason = op.reason ?? 'SEND_FAILED';
      throw inboxError(['WINDOW_CLOSED', 'WINDOW_EXPIRED', 'THREAD_REFUSED', 'HOLD_EXPIRED'].includes(reason) ? 409 : 502, reason);
    }
    if (op.status === 'CANCELLED' || (op.status === 'SCHEDULED' && op.ownerEpoch !== owner.channel.epoch)) {
      throw inboxError(409, op.reason ?? 'OWNERSHIP_LOST');
    }
    return sendDto(op);
  },
};
