import {InstagramAdapterError} from './InstagramAdapter.js';

const DEFAULT_API = 'https://api.telegram.org';
const DEFAULT_DEEP_LINK = 'https://t.me';
const REQUEST_TIMEOUT_MS = 5_000;

/** A configured host without its trailing slashes, or the default when it is not an http(s) URL. */
function baseUrl(value: string | undefined, fallback: string): string {
  const raw = value?.trim();
  if (!raw) return fallback;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return fallback;
    return url.href.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

/**
 * Builds Telegram Bot API URLs from the configured token and host, so the `bot<token>/<method>` shape
 * and the environment names live in one place. The bot token is part of every URL: never log them.
 */
export const TelegramApi = {
  token: () => process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '',

  /** Endpoint of a Bot API method, e.g. `https://api.telegram.org/bot<token>/getChat`. */
  endpoint: (method: string) => `${baseUrl(process.env.TELEGRAM_API, DEFAULT_API)}/bot${TelegramApi.token()}/${method}`,

  /** Download URL of a file path returned by `getFile`. */
  fileUrl: (path: string) => `${baseUrl(process.env.TELEGRAM_API, DEFAULT_API)}/file/bot${TelegramApi.token()}/${path.replace(/^\/+/, '')}`,

  /** The bot's `t.me` link, or null while no bot username is configured. */
  botUrl: (): string | null => {
    const username = TelegramApi.botUsername();
    return username ? `${baseUrl(process.env.TELEGRAM_DEEP_LINK, DEFAULT_DEEP_LINK)}/${username}` : null;
  },

  botUsername: () => process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '') ?? '',

  /**
   * Confirms the bot can still reach the chat. A 400 or 403 says the chat is gone or the bot was removed from it.
   * A 401 says the bot token shared by every Telegram channel is rejected, which proves nothing about this chat.
   */
  async verifyChat(chatId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
    let response: Response;
    try {
      const url = new URL(TelegramApi.endpoint('getChat'));
      url.searchParams.set('chat_id', chatId);
      response = await fetchImpl(url, {signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
    } catch (error) {
      throw new InstagramAdapterError(error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR');
    }
    const body: unknown = await response.json().catch(() => null);
    if (response.ok && body !== null && typeof body === 'object' && 'ok' in body && body.ok === true) return;
    if (response.status === 400 || response.status === 403) throw new InstagramAdapterError('TOKEN_REJECTED', undefined, undefined, response.status);
    if (response.status === 401) throw new InstagramAdapterError('REQUEST_REJECTED', undefined, undefined, response.status);
    throw new InstagramAdapterError(response.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE', undefined, undefined, response.status);
  },

  /** The chat photo bytes through getChat, getFile and the file download, or null when there is none to read. */
  async fetchChatPhoto(chatId: string, fetchImpl: typeof fetch = fetch): Promise<{bytes: Buffer; contentType: string; extension: string} | null> {
    if (!TelegramApi.token()) return null;
    const call = async (url: URL | string) => fetchImpl(url, {signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
    try {
      const chat = new URL(TelegramApi.endpoint('getChat'));
      chat.searchParams.set('chat_id', chatId);
      const chatBody: {result?: {photo?: {big_file_id?: unknown}}} | null = await (await call(chat)).json().catch(() => null);
      const fileId = chatBody?.result?.photo?.big_file_id;
      if (typeof fileId !== 'string') return null;
      const file = new URL(TelegramApi.endpoint('getFile'));
      file.searchParams.set('file_id', fileId);
      const fileBody: {result?: {file_path?: unknown}} | null = await (await call(file)).json().catch(() => null);
      const path = fileBody?.result?.file_path;
      if (typeof path !== 'string') return null;
      const download = await call(TelegramApi.fileUrl(path));
      if (!download.ok) return null;
      const extension = /\.(png|webp|gif)$/i.exec(path)?.[1]?.toLowerCase() ?? 'jpg';
      return {bytes: Buffer.from(await download.arrayBuffer()), contentType: extension === 'jpg' ? 'image/jpeg' : `image/${extension}`, extension};
    } catch {
      return null;
    }
  },

  /** Registers the bot webhook (URL and secret token) with Telegram. Returns the URL that was registered. */
  async setWebhook(url: string, secret: string, fetchImpl: typeof fetch = fetch): Promise<string> {
    const response = await fetchImpl(TelegramApi.endpoint('setWebhook'), {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({url, secret_token: secret, allowed_updates: ['message', 'channel_post']}),
      signal: AbortSignal.timeout(10_000),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || body === null || typeof body !== 'object' || !('ok' in body) || body.ok !== true) {
      throw new Error(`Telegram rejected the webhook registration (${response.status})`);
    }
    return url;
  },
};
