import {createHmac} from 'node:crypto';

import {Server} from '@overnightjs/core';
import cookieParser from 'cookie-parser';
import type {NextFunction, Request, Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {mountMetaWebhookParser, registerSocialPublishHooks, socialControllers} from '../../app/socialRouting.js';
import {HttpException} from '../../exceptions/index.js';
import {createInstagramReconciliationQueue} from '../../jobs/instagram-reconciliation.js';
import {createInstagramSendQueue, createInstagramSendWorker, INSTAGRAM_SEND_SWEEP_JOB} from '../../jobs/instagram-send-processor.js';
import {INSTAGRAM_WORKFLOW_SWEEP_JOB, processSocialWebhookJob} from '../../jobs/social-webhook-processor.js';
import {createWorkflowWorker} from '../../jobs/workflow-processor-queue.js';
import {QueueService} from '../../services/QueueService.js';
import {WorkflowService} from '../../services/WorkflowService.js';
import {WorkflowVersionService} from '../../services/WorkflowVersionService.js';
import {InstagramAdapter} from '../../services/social/InstagramAdapter.js';
import {enqueueInstagramSend, instagramPrivateReplyKey} from '../../services/social/InstagramSendService.js';
import {encryptSocialToken} from '../../services/social/socialTokenCrypto.js';
import {createSocialMaintenanceQueue, createSocialWebhookQueue, syncSocialSchedulers} from '../../services/social/SocialQueues.js';

class SocialServer extends Server {
  constructor() {
    super();
    this.app.use(cookieParser());
    mountMetaWebhookParser(this.app);
    this.addControllers(socialControllers());
    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      res.sendStatus(error instanceof HttpException ? error.code : 500);
    });
  }

  get handler() {
    return this.app;
  }
}

describe('Instagram stage 3 wiring', () => {
  it('mounts the tracked redirect and three session-protected inbox routes', async () => {
    const app = new SocialServer().handler;
    const inbox = '/workspaces/studio/social-channels/account/inbox';
    const results = await Promise.all([
      request(app).get('/r/unknown-slug'),
      request(app).get(inbox),
      request(app).get(`${inbox}/conversation`),
      request(app).post(`${inbox}/conversation/messages`),
    ]);
    expect(results[0]?.status).toBe(404);
    expect(results[0]?.headers['cache-control']).toBe('no-store');
    for (const result of results.slice(1)) expect(result.status).toBe(401);
  });

  it('converges two scheduler registrations and removes them when disabled', async () => {
    const webhook = createSocialWebhookQueue();
    const maintenance = createSocialMaintenanceQueue();
    const send = createInstagramSendQueue();
    const reconciliation = createInstagramReconciliationQueue();
    const sync = (enabled: boolean) => syncSocialSchedulers(enabled, webhook, maintenance, send, reconciliation);
    try {
      await Promise.all([sync(true), sync(true)]);
      expect(await send.getJobSchedulers()).toMatchObject([{key: 'instagram-send-sweep', every: 30_000}]);
      expect(await reconciliation.getJobSchedulers()).toMatchObject([{key: 'instagram-reconciliation-sweep', every: 300_000}]);
      expect((await webhook.getJobSchedulers()).map(job => job.key)).toContain('instagram-workflow-sweep');
      await sync(false);
      expect(await send.getJobSchedulers()).toHaveLength(0);
      expect(await reconciliation.getJobSchedulers()).toHaveLength(0);
      expect(await webhook.getJobSchedulers()).toHaveLength(0);
    } finally {
      await sync(false);
      await Promise.all([webhook.close(), maintenance.close(), send.close(), reconciliation.close()]);
    }
  });
});

const prisma = getPrismaClient();
const providerId = '17841400718';
const recipient = '98131';
const encryptionKey = 'a'.repeat(64);
const signingSecret = 'stage3-webhook-secret';

async function createOwner() {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {
    workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: providerId,
    accessToken: encryptSocialToken('test-token', encryptionKey),
  }});
  await prisma.instagramAutomationChannel.create({data: {
    platformUserId: providerId, workspaceId: workspace.id, socialAccountId: account.id,
    mode: 'ACTIVE', epoch: 1, activatedAt: new Date(Date.now() - 60_000),
  }});
  return {workspaceId: workspace.id, socialAccountId: account.id, ownerEpoch: 1};
}

describe('Instagram stage 3 processing', () => {
  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', 'instagram-test-secret');
    vi.stubEnv('FACEBOOK_APP_SECRET', signingSecret);
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', 'stage3-verify-token');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', encryptionKey);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('runs a signed comment through the published workflow, sends the link after a tap and follows up', async () => {
    const scope = await createOwner();
    registerSocialPublishHooks();
    const workflow = await WorkflowVersionService.saveInstagramDraft(scope.workspaceId, {
      name: 'Comment LINK',
      triggerConfig: {
        socialAccountId: scope.socialAccountId, sources: ['COMMENT'], commentScope: {type: 'ANY'},
        match: {mode: 'WHOLE_WORD', keywords: ['link']},
      },
      steps: [
        {type: 'INSTAGRAM_DM', name: 'Open', config: {text: 'Hi {username}', button: {label: 'Get link'}}},
        {type: 'WAIT_FOR_EVENT', name: 'Wait', config: {scope: 'instagram', eventName: 'instagram.postback'}},
        {type: 'INSTAGRAM_DM', name: 'Link', config: {text: 'Here is your link', links: [{label: 'Visit', url: 'https://example.com/product'}]}},
        {type: 'DELAY', name: 'Delay', config: {mode: 'duration', amount: 0, unit: 'minutes'}},
        {type: 'INSTAGRAM_DM', name: 'Follow-up', config: {text: 'Did it help?'}},
      ],
    });
    const version = await WorkflowVersionService.publish(scope.workspaceId, workflow.id);
    await prisma.workflow.update({where: {id: workflow.id}, data: {enabled: true}});
    const app = new SocialServer().handler;
    const submit = async (entry: object) => {
      const body = JSON.stringify({object: 'instagram', entry: [{id: providerId, time: Math.floor(Date.now() / 1_000), ...entry}]});
      const signature = createHmac('sha256', signingSecret).update(body).digest('hex');
      await request(app).post('/webhooks/incoming/meta').set('Content-Type', 'application/json')
        .set('X-Hub-Signature-256', 'sha256=' + signature).send(body).expect(200);
      await processSocialWebhookJob({name: 'drain'});
      await processSocialWebhookJob({name: INSTAGRAM_WORKFLOW_SWEEP_JOB});
    };
    const opening = vi.spyOn(InstagramAdapter.prototype, 'sendPrivateReply')
      .mockResolvedValue({recipient_id: recipient, message_id: 'opening-mid'});
    const direct = vi.spyOn(InstagramAdapter.prototype, 'sendDirectMessage')
      .mockRejectedValue(new Error('Unexpected direct message'))
      .mockResolvedValueOnce({recipient_id: recipient, message_id: 'content-mid'})
      .mockResolvedValueOnce({recipient_id: recipient, message_id: 'followup-mid'});
    const queueDelay = vi.spyOn(QueueService, 'queueWorkflowDelayEnd').mockResolvedValueOnce({} as never);
    const worker = createWorkflowWorker();
    try {
      const comment = {changes: [{field: 'comments', value: {id: '191', text: 'LINK', from: {id: recipient, username: 'viewer'}, media: {id: '444'}}}]};
      await submit(comment);
      await vi.waitFor(async () => {
        const execution = await prisma.workflowExecution.findFirst({where: {workflowId: workflow.id}});
        expect(execution).toMatchObject({status: 'WAITING', workflowVersionId: version.id, contactId: null, networkUserId: recipient});
      }, {timeout: 5_000});
      await WorkflowVersionService.publish(scope.workspaceId, workflow.id);
      const content = opening.mock.calls[0]?.[3];
      expect(content?.text).toBe('Hi viewer');
      expect(content?.button?.payload).toBeTruthy();

      const tap = {messaging: [{
        sender: {id: recipient}, recipient: {id: providerId}, timestamp: Date.now(),
        postback: {mid: 'opening-mid', payload: content?.button?.payload},
      }]};
      await submit(tap);
      expect(queueDelay).toHaveBeenCalledTimes(1);
      expect(direct).toHaveBeenCalledTimes(1);
      await processSocialWebhookJob({name: INSTAGRAM_WORKFLOW_SWEEP_JOB});
      const run = await vi.waitFor(async () => {
        const execution = await prisma.workflowExecution.findFirstOrThrow({where: {workflowId: workflow.id}});
        expect(execution.status).toBe('COMPLETED');
        return execution;
      }, {timeout: 5_000});
      expect(await WorkflowService.getExecution(scope.workspaceId, workflow.id, run.id)).toMatchObject({
        contact: null, version: {number: 1}, workflowVersionId: version.id,
      });
      await submit(comment);
      await submit(tap);
      expect(opening).toHaveBeenCalledTimes(1);
      expect(direct).toHaveBeenCalledTimes(2);
      expect(direct.mock.calls[1]?.[3].text).toBe('Did it help?');

      const url = new URL(direct.mock.calls[0]![3].links![0]!.url);
      await request(app).get(url.pathname + url.search).expect(302).expect('Location', 'https://example.com/product');
      const link = await prisma.trackedLink.findFirstOrThrow({where: {workflowVersionId: version.id}});
      expect(await prisma.linkClick.count({where: {trackedLinkId: link.id}})).toBe(1);
    } finally {
      await worker.close();
    }
  });

  it('recovers a send without a Redis job with two workers and closes both cleanly', async () => {
    const scope = await createOwner();
    const provider = vi.spyOn(InstagramAdapter.prototype, 'sendPrivateReply')
      .mockResolvedValue({recipient_id: recipient, message_id: 'recovered'});
    const queued = await enqueueInstagramSend({
      ...scope, kind: 'PRIVATE_REPLY', idempotencyKey: instagramPrivateReplyKey(providerId, '192'),
      recipientId: recipient, commentId: '192', commentAt: new Date(), content: {text: 'Recovered'},
    });
    if (queued.status !== 'created') throw new Error('Expected a pending Instagram send');

    const queue = createInstagramSendQueue();
    const workers = [createInstagramSendWorker(queue), createInstagramSendWorker(queue)];
    try {
      await Promise.all(workers.map(worker => worker.waitUntilReady()));
      await Promise.all([queue.add(INSTAGRAM_SEND_SWEEP_JOB, {}), queue.add(INSTAGRAM_SEND_SWEEP_JOB, {})]);
      await vi.waitFor(async () => {
        expect(await prisma.instagramSendOperation.findUnique({where: {id: queued.operation.id}}))
          .toMatchObject({status: 'SENT', attempts: 1, providerMessageId: 'recovered'});
      }, {timeout: 5_000});
      expect(provider).toHaveBeenCalledTimes(1);
    } finally {
      await Promise.all(workers.map(worker => worker.close()));
      await queue.close();
    }
  });
});
