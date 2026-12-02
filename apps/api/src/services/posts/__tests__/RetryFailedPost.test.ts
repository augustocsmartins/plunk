import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../../middleware/auth.js';
import {contextForRetry, retryFailedPost} from '../RetryFailedPost.js';
import {account, buildApp, codesOf, fieldsOf, prisma, rawPost, resetStorage, setup} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));
const manual = vi.hoisted(() => ({dispatched: [] as string[]}));
vi.mock('../../publishing/PostPublishQueue.js', async importOriginal => ({...(await importOriginal<Record<string, unknown>>()), startManualRetry: async (post: {id: string}) => void manual.dispatched.push(post.id)}));

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const retry = (workspaceId: string, userId: string, postId: string, body: unknown = {}) =>
  request(app).post(`/workspaces/${workspaceId}/posts/${postId}/retry`).set('Cookie', cookie(userId)).send(body as object);
const reload = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});
const COMMENT = 'Instagram didn\'t confirm the comment. Check the post on Instagram before trying again.';

const failedPost = async (workspaceId: string, accountId: string | null, data: Record<string, unknown> = {}) =>
  rawPost(workspaceId, accountId as string, {
    status: 'failed', publishStatus: 'failed', errorMessage: 'Boom', platformPostId: 'stale-id', platformUrl: 'https://stale', publishedAt: new Date(Date.now() - 3_600_000),
    errorContext: {remote_operation_id: 'stale-operation'}, media: [], meta: {}, ...data,
  });

let sent: string[];
beforeEach(() => {
  resetStorage();
  sent = [];
  manual.dispatched = [];
});
const dispatch = async (post: {id: string}) => void sent.push(post.id);

// Ported from TryPost: tests/Feature/Commands/RetryFailedPostTest.php and the manual-retry cases of Services/Social/InstagramPublisherTest.php.
describe('retrying a failed post', () => {
  it('queues a fresh attempt for a failed post and clears its stale result', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const failed = await failedPost(workspace.id, ig.id);
    const result = await retryFailedPost(workspace.id, failed.id, {dispatch});
    expect(await reload(failed.id)).toMatchObject({status: 'publishing', publishStatus: 'pending', platformPostId: null, platformUrl: null, publishedAt: null, errorMessage: null, errorContext: null, retryAt: null});
    expect(sent).toEqual([failed.id]);
    expect(result.resuming).toBe(false);
  });

  it('retries a completely failed post whatever its error, once', async () => {
    const {workspace} = await setup();
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: null});
    await retryFailedPost(workspace.id, failed.id, {dispatch});
    expect(sent).toHaveLength(1);
    await expect(retryFailedPost(workspace.id, failed.id, {dispatch})).rejects.toMatchObject({code: 422});
    expect(sent).toHaveLength(1);
  });

  it('keeps an Instagram workflow checkpoint on retry and drops the counters', async () => {
    const {workspace} = await setup();
    const workflow = {stage: 'final_container', container_id: 'container-123'};
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: {instagram_workflow: workflow, retry_count: 90, max_retries: 90, category: 'timeout'}});
    const result = await retryFailedPost(workspace.id, failed.id, {dispatch});
    expect((await reload(failed.id)).errorContext).toEqual({instagram_workflow: workflow});
    expect(result.resuming).toBe(true);
  });

  it.each(['platform_unavailable', 'timeout', 'token_expired', 'job_failed'])('resumes an Instagram container after a %s failure', category => {
    const workflow = {stage: 'final_container', container_id: 'c-1'};
    expect(contextForRetry({instagram_workflow: workflow, category})).toEqual({instagram_workflow: workflow});
  });

  it.each(['media_format', 'content_policy', 'server_error', 'permission', 'rate_limit', 'unknown', 'refused', null])('starts over when the failure category is not resumable (%s)', category => {
    expect(contextForRetry({instagram_workflow: {container_id: 'dead'}, ...(category ? {category} : {})})).toBeNull();
  });

  it('treats an empty Instagram workflow as a new attempt', () => {
    expect(contextForRetry({instagram_workflow: {}, category: 'timeout'})).toBeNull();
  });

  it('keeps the live segments of a thread whatever the failure category', () => {
    const progress = [{hash: 'root', id: 'published-media'}];
    for (const category of ['media_format', 'rate_limit', 'unknown', null]) {
      expect(contextForRetry({thread_progress: progress, ...(category ? {category} : {})})).toEqual({thread_progress: progress});
    }
  });

  it('rejects posts that are not in a terminal failure state, and a failed post without a channel', async () => {
    const {workspace} = await setup();
    const ig = await account(workspace.id);
    const publishing = await rawPost(workspace.id, ig.id, {status: 'publishing', publishStatus: 'publishing', media: [], meta: {}});
    const orphan = await failedPost(workspace.id, null);
    for (const post of [publishing, orphan]) {
      await expect(retryFailedPost(workspace.id, post.id, {dispatch})).rejects.toMatchObject({code: 422, errors: [{code: 'posts.errors.retry_not_failed', message: 'Only failed posts with a channel can be retried.'}]});
    }
    expect((await reload(orphan.id)).status).toBe('failed');
    expect(sent).toEqual([]);
  });

  it('fails for a post that does not exist or belongs to another workspace', async () => {
    const mine = await setup();
    const other = await setup();
    const failed = await failedPost(other.workspace.id, (await account(other.workspace.id)).id);
    await expect(retryFailedPost(mine.workspace.id, failed.id, {dispatch})).rejects.toMatchObject({code: 404});
    await expect(retryFailedPost(mine.workspace.id, '00000000-0000-4000-8000-000000000000', {dispatch})).rejects.toMatchObject({code: 404});
  });

  it('leaves a newer checkpoint intact when the failure changes after it is loaded', async () => {
    const {workspace} = await setup();
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: {category: 'content_policy'}});
    const newer = {category: 'timeout', instagram_workflow: {stage: 'final_container', container_id: 'new-container'}};
    const afterLoad = () => prisma.post.update({where: {id: failed.id}, data: {errorContext: newer}}).then(() => undefined);
    await expect(retryFailedPost(workspace.id, failed.id, {dispatch, afterLoad})).rejects.toMatchObject({code: 409});
    expect(await reload(failed.id)).toMatchObject({status: 'failed', errorContext: newer});
    expect(sent).toEqual([]);
  });
});

describe('an Instagram first comment that may or may not exist', () => {
  const pending = {instagram_comment_pending: true};
  const root = [{hash: 'root', id: 'published-media'}];

  it('refuses an unconfirmed comment whose post was never checkpointed as published', async () => {
    const {workspace} = await setup();
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: pending, meta: {thread_replies: ['More details in the bio']}});
    await expect(retryFailedPost(workspace.id, failed.id, {dispatch, commentChecked: true})).rejects.toMatchObject({code: 422, errors: [{code: 'posts.errors.instagram.comment_unconfirmed', message: COMMENT}]});
    expect(await reload(failed.id)).toMatchObject({status: 'failed', errorContext: pending});
    expect(sent).toEqual([]);
  });

  it('asks the user to confirm the comment is missing when the media was published, and resumes after they do', async () => {
    const {workspace} = await setup();
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: {thread_progress: root, ...pending}});
    await expect(retryFailedPost(workspace.id, failed.id, {dispatch})).rejects.toMatchObject({code: 422, errors: [{field: 'confirm_comment_checked', message: 'Did you check Instagram and confirm the first comment is missing?'}]});
    expect((await reload(failed.id)).status).toBe('failed');
    const result = await retryFailedPost(workspace.id, failed.id, {dispatch, commentChecked: true});
    // The pending flag is spent: the root stays published and only the comment is attempted again.
    expect((await reload(failed.id)).errorContext).toEqual({thread_progress: root});
    expect(result.resuming).toBe(true);
    expect(sent).toEqual([failed.id]);
  });

  it('needs no confirmation when the comment id was checkpointed', async () => {
    const {workspace} = await setup();
    const progress = [...root, {hash: 'comment', id: 'first-comment'}];
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: {thread_progress: progress, ...pending}});
    await retryFailedPost(workspace.id, failed.id, {dispatch});
    expect((await reload(failed.id)).errorContext).toEqual({thread_progress: progress});
  });
});

describe('POST posts/:id/retry', () => {
  it('queues the retry for a member of the workspace and answers with the post publishing again', async () => {
    const {workspace, user} = await setup();
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id);
    const res = await retry(workspace.id, user.id, failed.id);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({resuming: false, post: {id: failed.id, status: 'publishing'}});
    expect(manual.dispatched).toEqual([failed.id]);
  });

  it('answers 422 with the reason for a post that is not failed, and nothing is queued', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const draft = await rawPost(workspace.id, ig.id, {status: 'draft', media: [], meta: {}});
    const res = await retry(workspace.id, user.id, draft.id);
    expect(res.status).toBe(422);
    expect(codesOf(res.body)).toEqual(['posts.errors.retry_not_failed']);
    expect(manual.dispatched).toEqual([]);
  });

  it('asks for the comment confirmation and takes it as a boolean', async () => {
    const {workspace, user} = await setup();
    const failed = await failedPost(workspace.id, (await account(workspace.id)).id, {errorContext: {thread_progress: [{hash: 'root', id: 'm'}], instagram_comment_pending: true}});
    const asked = await retry(workspace.id, user.id, failed.id);
    expect(asked.status).toBe(422);
    expect(fieldsOf(asked.body)).toEqual(['confirm_comment_checked']);
    expect((await retry(workspace.id, user.id, failed.id, {confirm_comment_checked: 'yes'})).status).toBe(422);
    expect((await retry(workspace.id, user.id, failed.id, {confirm_comment_checked: true})).status).toBe(200);
    expect(manual.dispatched).toEqual([failed.id]);
  });

  it('is not found for a post of another workspace and refused for a stranger', async () => {
    const mine = await setup();
    const other = await setup();
    const failed = await failedPost(other.workspace.id, (await account(other.workspace.id)).id);
    expect((await retry(mine.workspace.id, mine.user.id, failed.id)).status).toBe(404);
    expect((await retry(other.workspace.id, mine.user.id, failed.id)).status).toBeGreaterThanOrEqual(403);
    expect((await request(app).post(`/workspaces/${other.workspace.id}/posts/${failed.id}/retry`)).status).toBe(401);
    expect((await reload(failed.id)).status).toBe('failed');
  });

  it('shows the retry on the card of a failed post, but not when the comment was never published', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const ok = await failedPost(workspace.id, ig.id);
    const stuck = await failedPost(workspace.id, ig.id, {errorContext: {instagram_comment_pending: true}});
    const asks = await failedPost(workspace.id, ig.id, {errorContext: {thread_progress: [{hash: 'r', id: 'm'}], instagram_comment_pending: true}});
    const scheduled = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduledAt: new Date(Date.now() + 3_600_000), media: [], meta: {}});
    const res = await request(app).get(`/workspaces/${workspace.id}/publish/board?group=status`).set('Cookie', cookie(user.id));
    const cards = new Map<string, {canRetry: boolean; retryAsksCommentCheck: boolean}>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (typeof record.id === 'string' && 'canRetry' in record) cards.set(record.id, record as never);
        Object.values(record).forEach(walk);
      }
    };
    walk(res.body);
    expect(cards.get(ok.id)).toMatchObject({canRetry: true, retryAsksCommentCheck: false});
    expect(cards.get(stuck.id)).toMatchObject({canRetry: false, retryAsksCommentCheck: false});
    expect(cards.get(asks.id)).toMatchObject({canRetry: true, retryAsksCommentCheck: true});
    expect(cards.get(scheduled.id)).toMatchObject({canRetry: false});
  });
});
