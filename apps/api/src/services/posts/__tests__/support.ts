import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import {json, type NextFunction, type Request, type Response} from 'express';
import {randomUUID} from 'node:crypto';

import {vi} from 'vitest';

import {emptySchedule, nextSlots, type PostingSchedule, scheduleWithTime} from '@plunk/shared';

import {factories, getPrismaClient} from '../../../../../../test/helpers';

/** Shared state of the mocked storage and file queue; the test files wire it with `vi.mock` (see each file). */
export const storage = {copies: [] as Array<[string, string]>, deleted: [] as string[], queued: [] as string[][], failCopy: false, base: 'https://midia.example.com'};

export const s3Mock = {
  isS3Enabled: () => true,
  objectKey: (workspaceId: string, name: string) => `plunk/${workspaceId}/${name}`,
  publicUrlFor: (key: string) => `${storage.base}/${key}`,
  copyObject: async (source: string, target: string) => {
    if (storage.failCopy) return false;
    storage.copies.push([source, target]);
    return true;
  },
  deleteObject: async (key: string) => void storage.deleted.push(key),
};

export const mediaQueueMock = async (importOriginal: () => Promise<Record<string, unknown>>) => ({
  ...(await importOriginal()),
  enqueueMediaFileDeletion: async (paths: string[]) => void storage.queued.push(paths),
});

export const resetStorage = (): void => {
  storage.copies.length = 0;
  storage.deleted.length = 0;
  storage.queued.length = 0;
  storage.failCopy = false;
  storage.base = 'https://midia.example.com';
};

export const prisma = getPrismaClient();

/** A schedule that posts every day of the week at the given UTC times. */
export function dailySchedule(times: string[] = ['09:00', '15:00']): PostingSchedule {
  let schedule = emptySchedule();
  for (let day = 0; day < 7; day++) for (const time of times) schedule = scheduleWithTime(schedule, day, time);
  return schedule;
}

export const slotsFrom = (schedule: PostingSchedule, count: number, timezone = 'UTC', after = new Date(Date.now() + 60_000)): Date[] => nextSlots(schedule, after, timezone, count);

export async function account(workspaceId: string, overrides: Record<string, unknown> = {}) {
  return prisma.socialAccount.create({
    data: {
      workspaceId,
      platform: 'INSTAGRAM',
      platformUserId: `ig-${randomUUID()}`,
      username: 'loja',
      displayName: 'Loja',
      accessToken: 'enc',
      timezone: 'UTC',
      postingSchedule: dailySchedule() as never,
      ...overrides,
    },
  });
}

let counter = 0;
/** A finished direct upload (a row with an upload token, confirmed): the item the composer sends for it. */
export async function upload(workspaceId: string, overrides: {mimeType?: string; type?: 'image' | 'video'; ext?: string; uploaded?: boolean; meta?: Record<string, unknown>} = {}) {
  const type = overrides.type ?? 'image';
  const ext = overrides.ext ?? (type === 'image' ? 'jpg' : 'mp4');
  const token = randomUUID();
  const row = await prisma.media.create({
    data: {
      workspaceId,
      uploadToken: token,
      type,
      path: `plunk/${workspaceId}/uploads/${++counter}-${randomUUID()}.${ext}`,
      originalFilename: `file.${ext}`,
      mimeType: overrides.mimeType ?? (type === 'image' ? 'image/jpeg' : 'video/mp4'),
      size: BigInt(1000),
      meta: {...(overrides.uploaded === false ? {} : {uploadedAt: new Date().toISOString()}), width: 1080, height: 1350, ...(type === 'video' ? {duration: 20} : {}), ...overrides.meta} as never,
    },
  });
  return {row, token, item: itemFor(row, token)};
}

export const itemFor = (row: {id: string; path: string; type: string; mimeType: string; originalFilename: string; size: bigint}, token?: string) => ({
  id: row.id,
  path: row.path,
  url: `${storage.base}/${row.path}`,
  type: row.type,
  mime_type: row.mimeType,
  original_filename: row.originalFilename,
  size: Number(row.size),
  ...(token ? {upload_token: token} : {}),
});

export async function setup(role: 'OWNER' | 'ADMIN' | 'MEMBER' = 'MEMBER') {
  const {user, workspace} = await factories.createUserWithWorkspace();
  await prisma.membership.updateMany({where: {userId: user.id}, data: {role}});
  return {user, workspace};
}

export async function buildApp() {
  const {HttpException, ValidationError} = await import('../../../exceptions/index.js');
  const {Posts} = await import('../../../controllers/Posts.js');
  const {PostsSchedule} = await import('../../../controllers/PostsSchedule.js');
  const {PostsCalendar} = await import('../../../controllers/PostsCalendar.js');
  const {PostsBoard} = await import('../../../controllers/PostsBoard.js');
  const {PostsPublishPage} = await import('../../../controllers/PostsPublishPage.js');
  const {ComposerData} = await import('../../../controllers/ComposerData.js');
  const {InstagramAudio} = await import('../../../controllers/InstagramAudio.js');
  const {WorkspaceLabels} = await import('../../../controllers/WorkspaceLabels.js');
  const {WorkspaceSignatures} = await import('../../../controllers/WorkspaceSignatures.js');
  const {PostTemplates} = await import('../../../controllers/PostTemplates.js');
  const {Ideas} = await import('../../../controllers/Ideas.js');
  const {NotificationPreferences} = await import('../../../controllers/NotificationPreferences.js');
  const {PostApprovals} = await import('../../../controllers/PostApprovals.js');
  const {PostNotes} = await import('../../../controllers/PostNotes.js');
  class TestServer extends Server {
    constructor() {
      super();
      this.app.use(json());
      this.app.use(cookieParser());
      this.addControllers([new Posts(), new PostsSchedule(), new PostsCalendar(), new PostsBoard(), new PostsPublishPage(), new ComposerData(), new InstagramAudio(), new WorkspaceLabels(), new WorkspaceSignatures(), new PostTemplates(), new Ideas(), new NotificationPreferences(), new PostApprovals(), new PostNotes()]);
      this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        const errors = error instanceof ValidationError ? error.errors : undefined;
        res.status(error instanceof HttpException ? error.code : 500).json({success: false, message: (error as Error).message, errors});
      });
    }
  }
  return new TestServer().app;
}

export const fieldsOf = (body: {errors?: Array<{field: string; code?: string}>}): string[] => (body.errors ?? []).map(error => error.field);
export const codesOf = (body: {errors?: Array<{field: string; code?: string}>}): string[] => (body.errors ?? []).map(error => error.code ?? '');

/** The frozen "now" of the queue tests: a Sunday at noon UTC, well before any DST change of 2030. */
export const NOW = new Date('2030-03-10T12:00:00Z');
export const freeze = (at: Date = NOW): void => {
  vi.useFakeTimers({toFake: ['Date']});
  vi.setSystemTime(at);
};
export const unfreeze = (): void => void vi.useRealTimers();

type Json = Record<string, unknown>;

/** Creates one post through the real service (media included, since Instagram needs it to be scheduled). */
export async function schedulePost(workspaceId: string, userId: string, accountId: string, extra: Json = {}) {
  const {createPosts} = await import('../CreatePosts.js');
  const {item} = await upload(workspaceId);
  const [post] = await createPosts(workspaceId, userId, {status: 'scheduled', content: 'x', media: [item], destinations: [{social_account_id: accountId, content_type: 'instagram_feed'}], ...extra});
  return post!;
}

export const queuePost = (workspaceId: string, userId: string, accountId: string, position: 'next' | 'top' = 'next') => schedulePost(workspaceId, userId, accountId, {queue: position});

/** A post row written straight to the database in the given state (no rules applied). */
export const rawPost = (workspaceId: string, accountId: string, data: Json = {}) =>
  prisma.post.create({data: {workspaceId, socialAccountId: accountId, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: 'x', ...data} as never});

export const timesOf = async (accountId: string, where: Json = {}): Promise<Array<[string, string | null]>> =>
  (await prisma.post.findMany({where: {socialAccountId: accountId, ...where}, orderBy: [{scheduledAt: 'asc'}, {id: 'asc'}], select: {id: true, scheduledAt: true}})).map(post => [post.id, post.scheduledAt?.toISOString() ?? null]);

/** A workspace label and, optionally, the posts it is attached to. */
export async function label(workspaceId: string, name = 'Label', postIds: string[] = [], color = '#112233') {
  const row = await prisma.workspaceLabel.create({data: {workspaceId, name, color}});
  for (const postId of postIds) await prisma.postLabel.create({data: {postId, labelId: row.id}});
  return row;
}
