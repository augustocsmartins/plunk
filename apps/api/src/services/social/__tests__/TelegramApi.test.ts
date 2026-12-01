import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {TelegramApi} from '../TelegramApi.js';

describe('Telegram Bot API URLs', () => {
  beforeEach(() => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TESTTOKEN');
    vi.stubEnv('TELEGRAM_API', '');
    vi.stubEnv('TELEGRAM_DEEP_LINK', '');
    vi.stubEnv('TELEGRAM_BOT_USERNAME', 'PlunkBot');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('builds a method endpoint from the token and host', () => {
    vi.stubEnv('TELEGRAM_API', 'https://telegram.example.test');
    expect(TelegramApi.endpoint('getChat')).toBe('https://telegram.example.test/botTESTTOKEN/getChat');
    expect(TelegramApi.endpoint('setWebhook')).toBe('https://telegram.example.test/botTESTTOKEN/setWebhook');
  });

  it('uses the Telegram host when none is configured, and ignores one that is not an http(s) URL', () => {
    expect(TelegramApi.endpoint('getChat')).toBe('https://api.telegram.org/botTESTTOKEN/getChat');
    vi.stubEnv('TELEGRAM_API', 'javascript:alert(1)');
    expect(TelegramApi.endpoint('getChat')).toBe('https://api.telegram.org/botTESTTOKEN/getChat');
    vi.stubEnv('TELEGRAM_API', 'not a url');
    expect(TelegramApi.endpoint('getChat')).toBe('https://api.telegram.org/botTESTTOKEN/getChat');
  });

  it('builds a file download url', () => {
    expect(TelegramApi.fileUrl('photos/file_1.jpg')).toBe('https://api.telegram.org/file/botTESTTOKEN/photos/file_1.jpg');
    expect(TelegramApi.fileUrl('/photos/file_1.jpg')).toBe('https://api.telegram.org/file/botTESTTOKEN/photos/file_1.jpg');
  });

  it('builds the endpoint from a host configured with a trailing slash', () => {
    vi.stubEnv('TELEGRAM_API', 'https://telegram.example.test/');
    expect(TelegramApi.endpoint('getChat')).toBe('https://telegram.example.test/botTESTTOKEN/getChat');
    expect(TelegramApi.fileUrl('a/b.jpg')).toBe('https://telegram.example.test/file/botTESTTOKEN/a/b.jpg');
  });

  it('links to the bot from the deep link host and the bot username', () => {
    expect(TelegramApi.botUrl()).toBe('https://t.me/PlunkBot');
    vi.stubEnv('TELEGRAM_DEEP_LINK', 'https://tg.example.test/');
    vi.stubEnv('TELEGRAM_BOT_USERNAME', '@PlunkBot');
    expect(TelegramApi.botUrl()).toBe('https://tg.example.test/PlunkBot');
  });

  it('has no bot link while no bot username is configured', () => {
    vi.stubEnv('TELEGRAM_BOT_USERNAME', '');
    expect(TelegramApi.botUrl()).toBeNull();
    expect(TelegramApi.botUsername()).toBe('');
  });
});
