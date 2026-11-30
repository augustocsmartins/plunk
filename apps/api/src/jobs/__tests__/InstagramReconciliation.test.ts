import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WorkflowVersionService} from '../../services/WorkflowVersionService.js';
import {InstagramAdapter} from '../../services/social/InstagramAdapter.js';
import {InstagramDeliveryService} from '../../services/social/InstagramDeliveryService.js';
import {bindInstagramNextReels} from '../../services/social/InstagramNextReelService.js';
import {enqueueInstagramSend, processInstagramSend} from '../../services/social/InstagramSendService.js';
import {InstagramWebhookService} from '../../services/social/InstagramWebhookService.js';
import {encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {runInstagramReconciliation} from '../instagram-reconciliation.js';

const db = getPrismaClient();
const platformUserId = '17841400001';
const now = new Date(Math.floor(Date.now() / 1000) * 1000);
const earlier = (seconds: number) => new Date(now.getTime() - seconds * 1_000);
const fiveMinutesLater = new Date(now.getTime() + 300_000);

async function setup() {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await db.socialAccount.create({data: {
    workspaceId: workspace.id,
    platform: 'INSTAGRAM',
    platformUserId,
    meta: {appScopedId: '190000001'},
    accessToken: encryptSocialToken('token', 'a'.repeat(64)),
    connectedAt: earlier(3_600),
  }});
  const scope = {platformUserId, workspaceId: workspace.id, socialAccountId: account.id, ownerEpoch: 1};
  await db.instagramAutomationChannel.create({data: {
    platformUserId, workspaceId: workspace.id, socialAccountId: account.id,
    epoch: 1, mode: 'ACTIVE', activatedAt: earlier(1_800),
  }});
  return scope;
}

async function publish(scope: Awaited<ReturnType<typeof setup>>, nextReel = false) {
  const workflow = await WorkflowVersionService.saveInstagramDraft(scope.workspaceId, {
    name: 'Comment LINK',
    triggerConfig: {
      socialAccountId: scope.socialAccountId, sources: ['COMMENT'],
      commentScope: nextReel ? {type: 'NEXT_REEL'} : {type: 'POST', mediaId: '444'},
      match: {mode: 'WHOLE_WORD', keywords: ['preco']},
    },
    steps: [
      {type: 'INSTAGRAM_PUBLIC_REPLY', name: 'Reply', config: {variations: ['Thanks']}},
      {type: 'INSTAGRAM_DM', name: 'DM', config: {text: 'Thanks'}},
    ],
  });
  const version = await WorkflowVersionService.publish(scope.workspaceId, workflow.id);
  await db.workflow.update({where: {id: workflow.id}, data: {enabled: true}});
  return {workflow, version};
}

function comment(id: number, secondsAgo: number, ownerReply = false) {
  return {
    id: String(id), text: 'PRÉÇO 🔥', from: {id: '888'}, timestamp: earlier(secondsAgo).toISOString(),
    ...(ownerReply ? {replies: {data: [{id: '999', from: {id: '190000001'}}]}} : {}),
  };
}

describe('Instagram reconciliation', () => {
  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', 's');
    vi.stubEnv('FACEBOOK_APP_SECRET', 'f');
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'v');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('recovers missing comments once and excludes self, old-epoch and manually answered comments', async () => {
    const scope = await setup();
    await publish(scope);
    vi.spyOn(InstagramAdapter.prototype, 'listComments').mockResolvedValue({nextCursor: null, data: [
      comment(101, 30), comment(102, 40, true), comment(103, 1_801),
      {...comment(104, 50), from: {id: platformUserId}},
    ]});
    await runInstagramReconciliation(scope, now);
    await runInstagramReconciliation(scope, fiveMinutesLater);
    expect(await db.workflowExecution.findMany()).toMatchObject([
      {sourceEventKey: 'comment:101', ownerEpoch: 1, context: {instagram: {matchedKeyword: 'preco'}}},
    ]);
  });

  it('shares entry deduplication with a webhook racing the poll and preserves the private leg', async () => {
    const scope = await setup();
    const {workflow} = await publish(scope);
    vi.spyOn(InstagramAdapter.prototype, 'listComments').mockResolvedValue({nextCursor: null, data: [comment(101, 30)]});
    await InstagramWebhookService.ingest({object: 'instagram', entry: [{id: platformUserId, changes: [{
      field: 'comments', value: {id: '101', text: 'preco', from: {id: '888'}, media: {id: '444'}, timestamp: earlier(30).toISOString()},
    }]}]});
    await InstagramWebhookService.drain();
    await Promise.all([InstagramDeliveryService.drain(), runInstagramReconciliation(scope, now)]);
    expect(await db.workflowExecution.count({where: {sourceEventKey: 'comment:101'}})).toBe(1);
    await db.dmLog.create({data: {
      workflowId: workflow.id, workspaceId: scope.workspaceId, socialAccountId: scope.socialAccountId,
      commentId: '101', commenterId: '888', commentText: 'preco', dmDeliveryUnconfirmed: true, attempts: 1,
    }});
    vi.mocked(InstagramAdapter.prototype.listComments).mockResolvedValue({nextCursor: null, data: [comment(101, 30, true)]});
    await runInstagramReconciliation(scope, fiveMinutesLater);
    expect(await db.dmLog.findFirst()).toMatchObject({
      dmDeliveryUnconfirmed: true, attempts: 1, publicReplySentAt: expect.any(Date),
    });

    const pending = await enqueueInstagramSend({
      ...scope, kind: 'PUBLIC_REPLY', idempotencyKey: 'public-101',
      workflowId: workflow.id, commentId: '101', message: 'Thanks',
    });
    if (pending.status === 'not-owner') throw new Error('Expected a pending public reply');
    const send = vi.spyOn(InstagramAdapter.prototype, 'sendCommentReply');
    expect(await processInstagramSend(pending.operation.id)).toMatchObject({
      status: 'cancelled', reason: 'PUBLIC_REPLY_ALREADY_OBSERVED',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the commentable ad copy and passes its original media to the matcher', async () => {
    const scope = await setup();
    await publish(scope);
    await db.instagramAdMediaMapping.create({data: {
      socialAccountId: scope.socialAccountId, adId: '555', mediaId: '444', commentMediaId: '333',
    }});
    const list = vi.spyOn(InstagramAdapter.prototype, 'listComments').mockImplementation(async (_token, mediaId) => ({
      data: mediaId === '333' ? [comment(101, 30)] : [], nextCursor: null,
    }));
    await runInstagramReconciliation(scope, now);
    expect(list.mock.calls.map(([, id]) => id).sort()).toEqual(['333', '444']);
    expect(await db.workflowExecution.findFirst()).toMatchObject({
      context: {instagram: {mediaId: '333', originalMediaId: '444'}},
    });
  });

  it('resumes a failed page and admits the oldest 30 of 31 across pages', async () => {
    const scope = await setup();
    await publish(scope);
    const list = vi.spyOn(InstagramAdapter.prototype, 'listComments')
      .mockResolvedValueOnce({data: [comment(131, 1)], nextCursor: 'page-2'})
      .mockRejectedValueOnce(new Error('temporary provider failure'))
      .mockResolvedValue({data: Array.from({length: 30}, (_, i) => comment(101 + i, 60 - i)), nextCursor: null});
    await expect(runInstagramReconciliation(scope, now)).rejects.toThrow('temporary provider failure');
    expect(await db.workflowExecution.count()).toBe(0);
    await runInstagramReconciliation(scope, now);
    expect(list.mock.calls[2]?.[2]).toMatchObject({after: 'page-2'});
    expect(await db.workflowExecution.count()).toBe(30);
    expect(await db.workflowExecution.count({where: {sourceEventKey: 'comment:131'}})).toBe(0);
    await runInstagramReconciliation(scope, fiveMinutesLater);
    expect(await db.workflowExecution.count()).toBe(31);
  });

  it('binds the first Reel after arming, breaks timestamp ties by ID, and updates once across workers', async () => {
    const scope = await setup();
    const {version} = await publish(scope, true);
    await db.instagramNextReelBinding.update({where: {workflowVersionId: version.id}, data: {armedAt: earlier(120)}});
    const reel = (id: string, seconds: number) => ({id, media_product_type: 'REELS', timestamp: earlier(seconds).toISOString()});
    vi.spyOn(InstagramAdapter.prototype, 'listMedia').mockImplementation(async (_token, _id, {after} = {}) =>
      after ? {data: [reel('450', 60), reel('449', 120)], nextCursor: null}
        : {data: [reel('460', 30), reel('451', 60)], nextCursor: 'older'});
    const results = await Promise.all([bindInstagramNextReels(scope), bindInstagramNextReels(scope)]);
    expect(results.reduce((total, count) => total + count, 0)).toBe(1);
    expect(await db.instagramNextReelBinding.findUnique({where: {workflowVersionId: version.id}}))
      .toMatchObject({mediaId: '450', boundAt: expect.any(Date)});
  });
});
