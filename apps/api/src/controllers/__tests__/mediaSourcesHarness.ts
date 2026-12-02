import {Readable} from 'node:stream';

import {vi} from 'vitest';

/** Shared scaffolding of the media sources tests (block F): the provider env, a stubbed `fetch`, storage and queue doubles. No real keys or hosts are ever used. */
export const SOURCE_ENV: Record<string, string> = {
  API_URI: 'http://localhost:8080',
  GIPHY_API_KEY: 'giphy-test-key',
  GIPHY_ENABLED: 'true',
  UNSPLASH_ACCESS_KEY: 'unsplash-test-key',
  UNSPLASH_API_URL: 'https://api.unsplash.test',
  UNSPLASH_WEBSITE_URL: 'https://unsplash.test',
  UNSPLASH_DOWNLOAD_HOSTS: 'images.unsplash.test',
  GOOGLE_MEDIA_CLIENT_ID: 'google-client',
  GOOGLE_MEDIA_CLIENT_SECRET: 'google-secret',
  GOOGLE_MEDIA_CLIENT_REDIRECT: 'http://localhost:8080/media-sources/google/callback',
  GOOGLE_MEDIA_API_KEY: 'google-api-key',
  GOOGLE_MEDIA_APP_ID: 'google-app-id',
  GOOGLE_MEDIA_AUTHORIZE_URL: 'https://accounts.google.test/authorize',
  GOOGLE_MEDIA_OAUTH_API: 'https://oauth.google.test',
  GOOGLE_DRIVE_ENABLED: 'true',
  GOOGLE_DRIVE_API_URL: 'https://drive.google.test/drive/v3',
  GOOGLE_DRIVE_DOWNLOAD_HOSTS: 'drive.google.test,*.googleusercontent.test',
  GOOGLE_PHOTOS_ENABLED: 'true',
  GOOGLE_PHOTOS_PICKER_API_URL: 'https://photos.google.test',
  GOOGLE_PHOTOS_DOWNLOAD_HOSTS: 'lh3.googleusercontent.test,video-downloads.googleusercontent.test',
  CANVA_ENABLED: 'true',
  CANVA_CLIENT_ID: 'canva-client',
  CANVA_CLIENT_SECRET: 'canva-secret',
  CANVA_API_URL: 'https://api.canva.test/rest/v1',
  CANVA_AUTHORIZE_URL: 'https://canva.test/oauth/authorize',
  CANVA_DOWNLOAD_HOSTS: '*.canva.test',
  CANVA_EDITOR_HOSTS: '*.canva.test',
  CANVA_EXPORT_TIMEOUT_SECONDS: '10',
  CANVA_EXPORT_POLL_SECONDS: '1',
};

const SOURCE_KEYS = [...Object.keys(SOURCE_ENV), 'GOOGLE_PICKER_SDK_URL', 'GOOGLE_PHOTOS_MAX_ITEMS', 'MEDIA_IMPORT_TIMEOUT_SECONDS'];
const original: Record<string, string | undefined> = Object.fromEntries(SOURCE_KEYS.map(key => [key, process.env[key]]));

/** Sets the provider env for one test (an override of `undefined` removes the variable). */
export function applyEnv(overrides: Record<string, string | undefined> = {}): void {
  for (const key of SOURCE_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries({...SOURCE_ENV, ...overrides})) if (value !== undefined) process.env[key] = value;
}
export function restoreEnv(): void {
  for (const key of SOURCE_KEYS) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
}

export const jsonResponse = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json', ...headers}});
export const bytesResponse = (bytes: Buffer, status = 200, headers: Record<string, string> = {}) => new Response(bytes, {status, headers});

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}
export const calls: FetchCall[] = [];
type Handler = (url: URL, call: FetchCall) => Response | Promise<Response> | undefined;

/** Replaces `fetch`: every request is recorded; a handler answers it, anything else is a failure (no request ever leaves the process). */
export function stubFetch(handler: Handler): void {
  calls.length = 0;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([name, value]) => [name.toLowerCase(), value]));
    const call: FetchCall = {url: url.toString(), method: init.method ?? 'GET', headers, body: init.body === undefined || init.body === null ? null : String(init.body)};
    calls.push(call);
    const answer = await handler(url, call);
    if (!answer) throw new TypeError(`Unexpected request to ${url.toString()}`);
    return answer;
  });
}

// --- storage ---
export const storage = {enabled: true, puts: new Map<string, {size: number; contentType: string}>(), deleted: [] as string[], failPut: false};
export const s3Module = () => ({
  isS3Enabled: () => storage.enabled,
  objectKey: (workspaceId: string, name: string) => `plunk/${workspaceId}/${name}`,
  publicUrlFor: (key: string) => `https://midia.example.com/${key}`,
  putObject: async (key: string, body: Buffer | Readable, contentType: string, size?: number) => {
    if (storage.failPut) throw new Error('storage down');
    let bytes = 0;
    if (Buffer.isBuffer(body)) bytes = body.length;
    else for await (const chunk of body) bytes += (chunk as Buffer).length;
    storage.puts.set(key, {size: size ?? bytes, contentType});
  },
  deleteObject: async (key: string) => void storage.deleted.push(key),
  readObjectHead: async () => Buffer.alloc(0),
  headObject: async () => null,
});

// --- queue ---
export const queued: Array<{name: string; sealed: string; importId: string}> = [];
export const queueModule = async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  enqueueMediaImport: async (name: string, sealed: string, importId: string) => void queued.push({name, sealed, importId}),
});

// --- dns ---
export const dnsTable: Record<string, string> = {};
export const dnsModule = () => {
  const lookup = async (host: string) => ({address: dnsTable[host] ?? '93.184.216.34', family: 4});
  return {default: {lookup}, lookup};
};

export const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(24)]);
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(28)]);
export const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(26)]);
export const MP4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(20)]);
export const HEIC = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(20)]);
export const TEXT = Buffer.from('<html>not an image</html>'.padEnd(40, ' '));

export function resetHarness(): void {
  storage.enabled = true;
  storage.failPut = false;
  storage.puts.clear();
  storage.deleted.length = 0;
  queued.length = 0;
  calls.length = 0;
  for (const key of Object.keys(dnsTable)) delete dnsTable[key];
}

// --- app ---
export async function buildApp(...controllers: object[]) {
  const [{Server}, cookieParser, {json}, {HttpException}] = await Promise.all([import('@overnightjs/core'), import('cookie-parser'), import('express'), import('../../exceptions/index.js')]);
  class TestServer extends Server {
    constructor() {
      super();
      this.app.use(json());
      this.app.use(cookieParser.default());
      this.addControllers(controllers as never);
      this.app.use((error: unknown, _req: unknown, res: {status: (code: number) => {json: (body: unknown) => void}}, _next: unknown) => {
        const e = error as {code?: number; message?: string};
        res.status(error instanceof HttpException ? (e.code ?? 500) : 500).json({success: false, message: e.message});
      });
    }
  }
  return new TestServer().app;
}

export async function sessionFor(userId: string): Promise<string> {
  const {jwt} = await import('../../middleware/auth.js');
  return `next_token=${jwt.sign(userId)}`;
}

export async function flushRedis(): Promise<void> {
  const {redis} = await import('../../database/redis.js');
  await redis.flushdb();
}
