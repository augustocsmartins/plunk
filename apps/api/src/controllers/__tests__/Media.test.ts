import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import {Readable} from 'node:stream';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';

const storage = vi.hoisted(() => ({
  enabled: true,
  objects: new Map<string, {size: number; contentType: string | null; head: Buffer}>(),
  deleted: [] as string[],
}));

// Storage is mocked: the tests never reach R2 or S3 (no real keys exist).
vi.mock('../../services/S3Service.js', () => ({
  isS3Enabled: () => storage.enabled,
  objectKey: (workspaceId: string, name: string) => `plunk/${workspaceId}/${name}`,
  publicUrlFor: (key: string) => `https://midia.example.com/${key}`,
  presignUpload: async ({key, contentType, size, expiresIn}: {key: string; contentType: string; size: number; expiresIn: number}) => ({
    url: `https://bucket.r2.example.com/${key}?len=${size}`,
    headers: {'Content-Type': contentType},
    expiresIn,
  }),
  headObject: async (key: string) => storage.objects.get(key) ?? null,
  readObjectHead: async (key: string) => storage.objects.get(key)?.head ?? Buffer.alloc(0),
  deleteObject: async (key: string) => void storage.deleted.push(key),
  readObject: async (key: string) => {
    const stored = storage.objects.get(key);
    return stored ? {body: Readable.from([stored.head]), contentType: stored.contentType, size: stored.head.length} : null;
  },
}));

const {Media} = await import('../Media.js');
const {HttpException} = await import('../../exceptions/index.js');
const {jwt} = await import('../../middleware/auth.js');

class TestServer extends Server {
  constructor() {
    super();
    this.app.use(json());
    this.app.use(cookieParser());
    this.addControllers(new Media());
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const e = error as {code?: number; message?: string};
      res.status(error instanceof HttpException ? (e.code ?? 500) : 500).json({success: false, message: e.message});
    });
  }
}

const app = new TestServer().app;
const prisma = getPrismaClient();

const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(24)]);
const MP4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(20)]);
const MB = 1024 * 1024;

async function setup() {
  const {user, workspace} = await factories.createUserWithWorkspace();
  return {user, workspace, cookie: `next_token=${jwt.sign(user.id)}`};
}

const ask = (workspaceId: string, cookie: string, body: Record<string, unknown>) =>
  request(app).post(`/workspaces/${workspaceId}/media/uploads`).set('Cookie', cookie).send(body);
const complete = (workspaceId: string, cookie: string, token: string) =>
  request(app).post(`/workspaces/${workspaceId}/media/uploads/${token}/complete`).set('Cookie', cookie);

// Adapted from TryPost: MediaUploadControllerTest and UploadHardeningTest (chunked upload -> presigned direct upload).
describe('direct media upload', () => {
  beforeEach(() => {
    storage.enabled = true;
    storage.objects.clear();
    storage.deleted.length = 0;
  });

  it('hands out a presigned URL and records a temporary upload behind a token', async () => {
    const {workspace, cookie} = await setup();
    const res = await ask(workspace.id, cookie, {filename: 'Photo.PNG', contentType: 'image/png', size: 2 * MB, width: 1080, height: 1350});

    expect(res.status).toBe(201);
    const ticket = res.body.data;
    expect(ticket.key).toMatch(new RegExp(`^plunk/${workspace.id}/uploads/[0-9a-f-]{36}\\.png$`));
    expect(ticket).toMatchObject({headers: {'Content-Type': 'image/png'}, expiresIn: 900, maxBytes: 10 * MB});
    expect(ticket.url).toContain(ticket.key);

    const row = await prisma.media.findUniqueOrThrow({where: {uploadToken: ticket.token}});
    expect(row).toMatchObject({workspaceId: workspace.id, postId: null, ideaId: null, type: 'image', mimeType: 'image/png', originalFilename: 'Photo.PNG', size: BigInt(2 * MB), path: ticket.key});
    expect(row.meta).toEqual({width: 1080, height: 1350});
  });

  it('completes the upload once the object is there and is idempotent', async () => {
    const {workspace, cookie} = await setup();
    const {token, key} = (await ask(workspace.id, cookie, {filename: 'a.png', contentType: 'image/png', size: 2 * MB})).body.data;
    storage.objects.set(key, {size: 2 * MB, contentType: 'image/png', head: PNG});

    const first = await complete(workspace.id, cookie, token);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({uploadToken: token, url: `https://midia.example.com/${key}`, type: 'image', mimeType: 'image/png', size: 2 * MB});
    expect(first.body.data.meta.uploadedAt).toEqual(expect.any(String));

    const second = await complete(workspace.id, cookie, token);
    expect(second.status).toBe(200);
    expect(second.body.data.meta.uploadedAt).toBe(first.body.data.meta.uploadedAt);
    expect(storage.deleted).toEqual([]);
  });

  it('accepts a video and a PDF within their caps', async () => {
    const {workspace, cookie} = await setup();
    const video = await ask(workspace.id, cookie, {filename: 'reel.mp4', contentType: 'video/mp4', size: 300 * MB, duration: 12.5});
    expect(video.status).toBe(201);
    expect(video.body.data.maxBytes).toBe(1024 * MB);
    storage.objects.set(video.body.data.key, {size: 300 * MB, contentType: 'video/mp4', head: MP4});
    expect((await complete(workspace.id, cookie, video.body.data.token)).status).toBe(200);
    expect((await ask(workspace.id, cookie, {filename: 'deck.pdf', contentType: 'application/pdf', size: 100 * MB})).status).toBe(201);
  });

  it.each([
    ['an SVG', {filename: 'x.svg', contentType: 'image/svg+xml', size: 100}],
    ['an SVG named jpg', {filename: 'x.jpg', contentType: 'image/svg+xml', size: 100}],
    ['an executable', {filename: 'x.exe', contentType: 'application/x-msdownload', size: 100}],
    ['an extension that does not match the type', {filename: 'x.mp4', contentType: 'image/png', size: 100}],
    ['no extension', {filename: 'photo', contentType: 'image/png', size: 100}],
    ['a zero size', {filename: 'x.png', contentType: 'image/png', size: 0}],
    ['a fractional size', {filename: 'x.png', contentType: 'image/png', size: 10.5}],
    ['unknown fields', {filename: 'x.png', contentType: 'image/png', size: 10, key: 'other/place.png'}],
    ['an empty body', {}],
  ])('refuses %s', async (_name, body) => {
    const {workspace, cookie} = await setup();
    const res = await ask(workspace.id, cookie, body);
    expect(res.status).toBe(400);
    expect(await prisma.media.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it.each([
    ['an image over 10 MB', {filename: 'x.jpg', contentType: 'image/jpeg', size: 10 * MB + 1}],
    ['a video over 1 GB', {filename: 'x.mp4', contentType: 'video/mp4', size: 1024 * MB + 1}],
    ['a document over 100 MB', {filename: 'x.pdf', contentType: 'application/pdf', size: 100 * MB + 1}],
  ])('refuses %s with 413', async (_name, body) => {
    const {workspace, cookie} = await setup();
    expect((await ask(workspace.id, cookie, body)).status).toBe(413);
  });

  it('refuses a user outside the workspace and a request without a session', async () => {
    const {workspace} = await setup();
    const outsider = await setup();
    expect((await ask(workspace.id, outsider.cookie, {filename: 'a.png', contentType: 'image/png', size: 10})).status).toBe(404);
    expect((await request(app).post(`/workspaces/${workspace.id}/media/uploads`).send({})).status).toBeGreaterThanOrEqual(401);
    expect(await prisma.media.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('answers 503 when storage is not configured', async () => {
    storage.enabled = false;
    const {workspace, cookie} = await setup();
    expect((await ask(workspace.id, cookie, {filename: 'a.png', contentType: 'image/png', size: 10})).status).toBe(503);
  });

  it('does not complete a file that was never uploaded', async () => {
    const {workspace, cookie} = await setup();
    const {token} = (await ask(workspace.id, cookie, {filename: 'a.png', contentType: 'image/png', size: 10})).body.data;
    const res = await complete(workspace.id, cookie, token);
    expect(res.status).toBe(409);
    expect(await prisma.media.count({where: {uploadToken: token}})).toBe(1);
  });

  it('refuses and deletes an upload whose size differs from what was declared', async () => {
    const {workspace, cookie} = await setup();
    const {token, key} = (await ask(workspace.id, cookie, {filename: 'a.png', contentType: 'image/png', size: 100})).body.data;
    storage.objects.set(key, {size: 5000, contentType: 'image/png', head: PNG});
    expect((await complete(workspace.id, cookie, token)).status).toBe(400);
    expect(storage.deleted).toEqual([key]);
    expect(await prisma.media.count({where: {uploadToken: token}})).toBe(0);
  });

  it('refuses and deletes an upload stored with another content type', async () => {
    const {workspace, cookie} = await setup();
    const {token, key} = (await ask(workspace.id, cookie, {filename: 'a.png', contentType: 'image/png', size: 100})).body.data;
    storage.objects.set(key, {size: 100, contentType: 'text/html', head: PNG});
    expect((await complete(workspace.id, cookie, token)).status).toBe(400);
    expect(storage.deleted).toEqual([key]);
  });

  it('refuses and deletes a file whose bytes are not those of its declared type', async () => {
    const {workspace, cookie} = await setup();
    const {token, key} = (await ask(workspace.id, cookie, {filename: 'a.jpg', contentType: 'image/jpeg', size: 100})).body.data;
    storage.objects.set(key, {size: 100, contentType: 'image/jpeg', head: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/>')});
    const res = await complete(workspace.id, cookie, token);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/do not match/);
    expect(storage.deleted).toEqual([key]);
    expect(await prisma.media.count({where: {uploadToken: token}})).toBe(0);
  });

  it('never completes another workspace\'s upload', async () => {
    const a = await setup();
    const b = await setup();
    const {token, key} = (await ask(a.workspace.id, a.cookie, {filename: 'a.png', contentType: 'image/png', size: 100})).body.data;
    storage.objects.set(key, {size: 100, contentType: 'image/png', head: PNG});
    expect((await complete(b.workspace.id, b.cookie, token)).status).toBe(404);
    expect((await complete(a.workspace.id, b.cookie, token)).status).toBe(404);
  });
});

// Ported from TryPost: tests/Feature/Media/MediaFileTest.php (the media file is served from the app for the media editor).
describe('media file', () => {
  const file = (workspaceId: string, mediaId: string, cookie?: string) => {
    const req = request(app).get(`/workspaces/${workspaceId}/media/${mediaId}/file`);
    return cookie ? req.set('Cookie', cookie) : req;
  };
  const media = (workspaceId: string, path: string, extra: Record<string, unknown> = {}) =>
    prisma.media.create({data: {workspaceId, type: 'image', path, originalFilename: 'p.png', mimeType: 'image/png', size: BigInt(9), ...extra}});

  beforeEach(() => storage.objects.clear());

  it('is served from the app for the media editor', async () => {
    const {workspace, cookie} = await setup();
    const row = await media(workspace.id, 'plunk/w/photo.png');
    storage.objects.set(row.path, {size: 9, contentType: 'image/png', head: Buffer.from('png-bytes')});
    const res = await file(workspace.id, row.id, cookie).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', c => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect((res.body as Buffer).toString()).toBe('png-bytes');
  });

  it('is not found for a row of another workspace', async () => {
    const {cookie, workspace} = await setup();
    const other = await setup();
    const row = await media(other.workspace.id, 'plunk/o/other.png');
    storage.objects.set(row.path, {size: 9, contentType: 'image/png', head: Buffer.from('png-bytes')});
    expect((await file(workspace.id, row.id, cookie)).status).toBe(404);
    expect((await file(other.workspace.id, row.id, cookie)).status).toBe(404);
  });

  it('cannot be read by a guest', async () => {
    const {workspace} = await setup();
    const row = await media(workspace.id, 'plunk/w/photo.png');
    storage.objects.set(row.path, {size: 9, contentType: 'image/png', head: Buffer.from('png-bytes')});
    expect((await file(workspace.id, row.id)).status).toBeGreaterThanOrEqual(401);
  });

  it('is served too when the file is already owned by a post', async () => {
    const {workspace, cookie} = await setup();
    const post = await prisma.post.create({data: {workspaceId: workspace.id}});
    const row = await media(workspace.id, 'plunk/w/post.png', {postId: post.id});
    storage.objects.set(row.path, {size: 9, contentType: 'image/png', head: Buffer.from('png-bytes')});
    expect((await file(workspace.id, row.id, cookie)).status).toBe(200);
  });

  it('is not found when the file is gone, or the row is not an image', async () => {
    const {workspace, cookie} = await setup();
    const gone = await media(workspace.id, 'plunk/w/missing.png');
    const video = await media(workspace.id, 'plunk/w/v.mp4', {type: 'video', mimeType: 'video/mp4'});
    storage.objects.set(video.path, {size: 1, contentType: 'video/mp4', head: MP4});
    expect((await file(workspace.id, gone.id, cookie)).status).toBe(404);
    expect((await file(workspace.id, video.id, cookie)).status).toBe(404);
  });
});

describe('upload request rate limit', () => {
  it('refuses the 61st request of a minute for the workspace, and an outsider never spends its budget', async () => {
    storage.enabled = true;
    const {workspace, cookie} = await setup();
    const outsider = await setup();
    for (let i = 0; i < 70; i++) {
      expect((await ask(workspace.id, outsider.cookie, {})).status).toBe(404);
    }
    for (let i = 0; i < 60; i++) expect((await ask(workspace.id, cookie, {})).status).toBe(400);
    const refused = await ask(workspace.id, cookie, {filename: 'a.png', contentType: 'image/png', size: 10});
    expect(refused.status).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  }, 60_000);
});

// Adapted from TryPost: HeicUploadTest. The edge (Cloudflare Images) converts HEIC; the server never reads the pixels.
describe('HEIC uploads', () => {
  const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(24)]);
  const HEIF = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmif1'), Buffer.alloc(24)]);
  const SEQUENCE = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmsf1'), Buffer.alloc(24)]);
  const UNAVAILABLE = "HEIC photos can't be converted on this server. Save the photo as JPEG or PNG and upload it again.";
  const UNREADABLE = 'This HEIC file could not be read. It may be damaged or a multi-photo file. Export it as JPEG or PNG and try again.';

  beforeEach(() => {
    storage.enabled = true;
    storage.objects.clear();
    storage.deleted.length = 0;
    vi.stubEnv('MEDIA_TRANSFORM_BASE_URL', 'https://midia.example.com');
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['photo.heic', 'image/heic'],
    ['IMG_0001.HEIC', 'image/heic'],
    ['photo.heif', 'image/heif'],
  ])('accepts %s (%s) and stores the original', async (filename, contentType) => {
    const {workspace, cookie} = await setup();
    const res = await ask(workspace.id, cookie, {filename, contentType, size: 3 * MB});
    expect(res.status).toBe(201);
    expect(res.body.data.key).toMatch(/\.(heic|heif)$/);
    const row = await prisma.media.findUniqueOrThrow({where: {uploadToken: res.body.data.token}});
    expect(row).toMatchObject({type: 'image', mimeType: contentType, originalFilename: filename});
  });

  it('refuses HEIC with a clear message when the Cloudflare transformation is not configured', async () => {
    vi.stubEnv('MEDIA_TRANSFORM_BASE_URL', '');
    const {workspace, cookie} = await setup();
    const res = await ask(workspace.id, cookie, {filename: 'photo.heic', contentType: 'image/heic', size: MB});
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(UNAVAILABLE);
    expect(await prisma.media.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('refuses a sequence type (burst, Live Photo) as unreadable', async () => {
    const {workspace, cookie} = await setup();
    const res = await ask(workspace.id, cookie, {filename: 'burst.heic', contentType: 'image/heic-sequence', size: MB});
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(UNREADABLE);
  });

  it('refuses a HEIC name that does not carry a HEIC extension and keeps the 10 MB image cap', async () => {
    const {workspace, cookie} = await setup();
    expect((await ask(workspace.id, cookie, {filename: 'photo.jpg', contentType: 'image/heic', size: MB})).status).toBe(400);
    expect((await ask(workspace.id, cookie, {filename: 'photo.heic', contentType: 'image/heic', size: 11 * MB})).status).toBe(413);
  });

  it('completes a HEIC upload from its ftyp signature', async () => {
    const {workspace, cookie} = await setup();
    for (const [name, mime, bytes] of [['a.heic', 'image/heic', HEIC], ['b.heif', 'image/heif', HEIF]] as const) {
      const {token, key} = (await ask(workspace.id, cookie, {filename: name, contentType: mime, size: 3 * MB})).body.data;
      storage.objects.set(key, {size: 3 * MB, contentType: mime, head: bytes});
      const done = await complete(workspace.id, cookie, token);
      expect(done.status).toBe(200);
      expect(done.body.data).toMatchObject({type: 'image', mimeType: mime});
    }
  });

  it('discards a stored file that is not a readable HEIC still image', async () => {
    const {workspace, cookie} = await setup();
    for (const bytes of [PNG, SEQUENCE]) {
      const {token, key} = (await ask(workspace.id, cookie, {filename: 'x.heic', contentType: 'image/heic', size: 3 * MB})).body.data;
      storage.objects.set(key, {size: 3 * MB, contentType: 'image/heic', head: bytes});
      const done = await complete(workspace.id, cookie, token);
      expect(done.status).toBe(400);
      expect(storage.deleted).toContain(key);
    }
  });
});
