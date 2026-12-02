import {randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';

import signale from 'signale';

import {isSocialTokenEncryptionKey} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {BadRequest, NotFound} from '../../exceptions/index.js';
import {isS3Enabled, uploadFile} from '../S3Service.js';
import {newChannelDefaults} from './ChannelDefaults.js';
import {TelegramApi} from './TelegramApi.js';
import {decryptSocialToken, encryptSocialToken} from './socialTokenCrypto.js';

const PLATFORM = 'TELEGRAM';
const CODE_TTL_SECONDS = 900;
const LOCK_MS = 30_000;
const NONCE = /^[a-z0-9]{16}$/;
const COMMAND = /^\/connect(?:@\S+)?\s+(\S+)/;
const RELEASE_LOCK = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0";

export const TELEGRAM_WEBHOOK_PATH = '/webhooks/incoming/telegram';

/** What a finished attempt left for the dialog waiting on its nonce. */
export type TelegramConnectResult = {status: 'connected'; accountId: string; created: boolean} | {status: 'failed'; reason: TelegramFailure};
export type TelegramFailure = 'wrong_chat' | 'busy' | 'forbidden' | 'error';

/**
 * Telegram connects through a bot: it needs the bot token (to read the chat), the webhook secret
 * (to trust what Telegram posts) and the install's key (to sign the one-off command).
 */
export function telegramConfig() {
  const {TELEGRAM_ENABLED, TELEGRAM_WEBHOOK_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY, API_URI} = process.env;
  const webhookSecret = TELEGRAM_WEBHOOK_SECRET?.trim() ?? '';
  if (TELEGRAM_ENABLED === 'false' || !TelegramApi.token() || !webhookSecret || !isSocialTokenEncryptionKey(SOCIAL_TOKEN_ENCRYPTION_KEY ?? '')) return null;
  try {
    const api = new URL(API_URI!);
    if (!['http:', 'https:'].includes(api.protocol)) return null;
    return {webhookSecret, tokenEncryptionKey: SOCIAL_TOKEN_ENCRYPTION_KEY!, // Like the Instagram webhook, it keeps whatever path the public API address has.
      webhookUrl: `${api.origin}${api.pathname.replace(/\/+$/, '')}${TELEGRAM_WEBHOOK_PATH}`};
  } catch { return null; }
}
export type TelegramConfig = NonNullable<ReturnType<typeof telegramConfig>>;

type Payload = {workspaceId: string; userId: string; nonce: string; expiresAt: number; reconnectId: string | null};
const isAdmin = (role: string | undefined) => role === 'ADMIN' || role === 'OWNER';
const resultKey = (workspaceId: string, nonce: string) => `social:telegram:result:${workspaceId}:${nonce}`;
const toBase64Url = (value: string) => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64Url = (value: string) => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return base64 + '='.repeat((4 - (base64.length % 4)) % 4);
};

/**
 * A stateless, signed `/connect` code: it carries the workspace, the administrator who asked, a one-off nonce
 * (so the waiting dialog recognises its own connection), the card being reconnected and an expiry.
 * It is encrypted and authenticated with the install's key, so the webhook trusts it without a lookup.
 */
export const TelegramConnectCode = {
  issue(key: string, input: {workspaceId: string; userId: string; expiresAt: Date; reconnectId?: string | null}): string {
    const nonce = randomBytes(8).toString('hex');
    const payload: Payload = {
      workspaceId: input.workspaceId, userId: input.userId, nonce, expiresAt: Math.floor(input.expiresAt.getTime() / 1000), reconnectId: input.reconnectId ?? null,
    };
    return toBase64Url(encryptSocialToken(JSON.stringify(payload), key));
  },

  /** The payload of a code, or null when it is missing, tampered with, malformed or expired. */
  decode(key: string, code: unknown): Payload | null {
    if (typeof code !== 'string' || !code || !/^[A-Za-z0-9_-]+$/.test(code)) return null;
    try {
      const payload: unknown = JSON.parse(decryptSocialToken(fromBase64Url(code), key));
      if (!payload || typeof payload !== 'object') return null;
      const p = payload as Record<string, unknown>;
      if (typeof p.workspaceId !== 'string' || typeof p.userId !== 'string' || typeof p.nonce !== 'string' || !NONCE.test(p.nonce)) return null;
      if (typeof p.expiresAt !== 'number' || Date.now() / 1000 > p.expiresAt) return null;
      return {workspaceId: p.workspaceId, userId: p.userId, nonce: p.nonce, expiresAt: p.expiresAt, reconnectId: typeof p.reconnectId === 'string' ? p.reconnectId : null};
    } catch { return null; }
  },
};

async function record(workspaceId: string, nonce: string, result: TelegramConnectResult) {
  await redis.set(resultKey(workspaceId, nonce), JSON.stringify(result), 'EX', CODE_TTL_SECONDS);
}

/** Stores the chat photo with the install's storage. The bot-token URL never leaves this function. */
async function storeAvatar(workspaceId: string, chatId: string): Promise<string | null> {
  if (!isS3Enabled()) return null;
  const photo = await TelegramApi.fetchChatPhoto(chatId);
  if (!photo) return null;
  try {
    return (await uploadFile({file: photo.bytes, filename: `telegram-${chatId}.${photo.extension}`, contentType: photo.contentType, workspaceId})).url;
  } catch { return null; }
}

function stringId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return typeof value === 'string' && /^-?\d+$/.test(value) ? value : null;
}

export const TelegramConnection = {
  /** Issues the command the administrator posts in the channel or group, and the nonce to wait on. */
  async start(config: TelegramConfig, input: {userId: string; workspaceId: string; accountId?: string | null}) {
    const reconnect = input.accountId
      ? await prisma.socialAccount.findFirst({where: {id: input.accountId, workspaceId: input.workspaceId, platform: PLATFORM}, select: {id: true}})
      : null;
    const expiresAt = new Date(Date.now() + CODE_TTL_SECONDS * 1000);
    const code = TelegramConnectCode.issue(config.tokenEncryptionKey, {workspaceId: input.workspaceId, userId: input.userId, expiresAt, reconnectId: reconnect?.id});
    return {
      code, nonce: TelegramConnectCode.decode(config.tokenEncryptionKey, code)!.nonce,
      botUsername: TelegramApi.botUsername() || null, botUrl: TelegramApi.botUrl(), expiresAt: expiresAt.toISOString(),
    };
  },

  /** Where an attempt stands for the dialog polling its nonce: still waiting, connected or failed. */
  async status(workspaceId: string, nonce: string): Promise<TelegramConnectResult | {status: 'waiting'}> {
    if (!NONCE.test(nonce)) throw new NotFound('Telegram connection');
    const raw = await redis.get(resultKey(workspaceId, nonce));
    return raw ? JSON.parse(raw) as TelegramConnectResult : {status: 'waiting'};
  },

  /** True when the header is the secret Telegram was told to echo. */
  secretMatches(config: Pick<TelegramConfig, 'webhookSecret'> | null, header: unknown): boolean {
    const expected = Buffer.from(config?.webhookSecret ?? process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? '');
    if (typeof header !== 'string' || expected.length === 0) return false;
    const given = Buffer.from(header);
    return given.length === expected.length && timingSafeEqual(given, expected);
  },

  /**
   * Acts on one Bot API update. The only one that matters is a `/connect <code>` post: the code carries the workspace,
   * so the originating chat is linked to it. Everything else is ignored.
   */
  async handleUpdate(config: TelegramConfig, update: unknown): Promise<void> {
    const u = update && typeof update === 'object' ? update as Record<string, {chat?: unknown; text?: unknown} | undefined> : {};
    const post = u.message ?? u.channel_post;
    const text = post?.text;
    const chat = post?.chat;
    const match = typeof text === 'string' ? COMMAND.exec(text) : null;
    if (!chat || typeof chat !== 'object' || !match) return;
    const payload = TelegramConnectCode.decode(config.tokenEncryptionKey, match[1]);
    if (!payload) return;
    await TelegramConnection.connectChat(config, payload, chat as Record<string, unknown>);
  },

  /** Links a Telegram chat to the workspace for a one-off nonce. Returns the account, or null when nothing was linked. */
  async connectChat(config: TelegramConfig, payload: Payload, chat: Record<string, unknown>) {
    const {workspaceId, nonce} = payload;
    const fail = async (reason: TelegramFailure) => { await record(workspaceId, nonce, {status: 'failed', reason}); return null; };
    const chatId = stringId(chat.id);
    if (!chatId) return null;
    const username = typeof chat.username === 'string' && chat.username ? chat.username : null;
    const title = typeof chat.title === 'string' && chat.title ? chat.title : null;

    // The administrator who asked must still manage the workspace's channels when the chat answers.
    const membership = await prisma.membership.findUnique({where: {userId_workspaceId: {userId: payload.userId, workspaceId}}});
    if (!isAdmin(membership?.role)) return fail('forbidden');

    const reconnect = payload.reconnectId
      ? await prisma.socialAccount.findFirst({where: {id: payload.reconnectId, workspaceId, platform: PLATFORM}})
      : null;
    // Refuse before spending the code, so the user can retry in the right chat with the code they already have.
    if (reconnect && reconnect.platformUserId !== chatId) return fail('wrong_chat');

    // A concurrent connect of the same workspace holds the lock: say so, and keep the code usable for another try.
    const lock = `social_connect:${workspaceId}:telegram`;
    const owner = randomUUID();
    if ((await redis.set(lock, owner, 'PX', LOCK_MS, 'NX')) !== 'OK') return fail('busy');
    try {
      // The code works once, so a leaked one cannot be replayed to link another chat.
      if ((await redis.set(`telegram:connect:${nonce}`, '1', 'EX', CODE_TTL_SECONDS, 'NX')) !== 'OK') return null;
      const avatarUrl = await storeAvatar(workspaceId, chatId);
      const saved = await prisma.$transaction(async tx => {
        const where = {workspaceId_platform_platformUserId: {workspaceId, platform: PLATFORM, platformUserId: chatId}};
        const old = await tx.socialAccount.findUnique({where});
        const now = new Date();
        const data = {
          username, displayName: title ?? username ?? `Telegram ${chatId}`, ...(avatarUrl ? {avatarUrl} : {}),
          accessToken: null, refreshToken: null, tokenExpiresAt: null, scopes: [],
          meta: {chatId, username, type: typeof chat.type === 'string' ? chat.type : null, connectNonce: nonce},
          status: 'CONNECTED' as const, errorMessage: null, disconnectedAt: null, lastVerifiedAt: now,
        };
        const fresh = old ? {} : await newChannelDefaults(tx, workspaceId, PLATFORM);
        const account = await tx.socialAccount.upsert({
          where,
          create: {...data, ...fresh, avatarUrl, workspaceId, platform: PLATFORM, platformUserId: chatId, connectedAt: now},
          update: {...data, ...(old?.status === 'CONNECTED' ? {} : {connectedAt: now})},
        });
        return {account, created: !old && !reconnect};
      });
      await record(workspaceId, nonce, {status: 'connected', accountId: saved.account.id, created: saved.created});
      return saved.account;
    } catch (error) {
      signale.warn('Telegram connect failed', error instanceof Error ? error.name : 'unknown');
      return fail('error');
    } finally {
      await redis.eval(RELEASE_LOCK, 1, lock, owner);
    }
  },

  /** Registers the bot webhook with Telegram: the URL, and the secret it echoes on every call. */
  async registerWebhook(config: TelegramConfig | null): Promise<string> {
    if (!config) throw new BadRequest('TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY and API_URI must all be set.');
    return TelegramApi.setWebhook(config.webhookUrl, config.webhookSecret);
  },
};
