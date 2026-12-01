import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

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
