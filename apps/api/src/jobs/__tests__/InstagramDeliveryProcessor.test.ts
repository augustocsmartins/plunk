import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {WorkflowVersionService} from '../../services/WorkflowVersionService';
import {InstagramDeliveryService} from '../../services/social/InstagramDeliveryService';
import {InstagramWebhookService} from '../../services/social/InstagramWebhookService';
import {processSocialWebhookJob} from '../social-webhook-processor';

const prisma = getPrismaClient();
const platformUserId = '17841400001';
const alias = '190000001';
const user = '1000999';

const envelope = (id: string, time: number, event: {changes?: unknown[]; messaging?: unknown[]}) => ({
  object: 'instagram',
  entry: [{id, time: Math.floor(time / 1000), ...event}],
});
const comment = (time: number, id: string, accountId = platformUserId, actor = user) =>
  envelope(accountId, time, {
    changes: [{field: 'comments', value: {
      id, text: 'PrEÇo 🔥', from: {id: actor, username: 'viewer'}, media: {id: '333', original_media_id: '444', ad_id: '555'},
    }}],
  });
const messaging = (time: number, item: object, accountId = alias) =>
  envelope(accountId, time, {messaging: [{sender: {id: user}, recipient: {id: alias}, timestamp: time, ...item}]});

async function setup(mode: 'ACTIVE' | 'SHADOW' = 'ACTIVE') {
  const first = await factories.createUserWithWorkspace();
  const second = await factories.createUserWithWorkspace();
  const now = Math.floor(Date.now() / 1000) * 1000;
  const [owner, other] = await Promise.all([first, second].map(({workspace}) =>
    prisma.socialAccount.create({data: {
      workspaceId: workspace.id,
      platform: 'INSTAGRAM',
      platformUserId,
      meta: {appScopedId: alias},
      accessToken: 'encrypted',
      connectedAt: new Date(now - 60_000),
    }}),
  ));
  const channel = await prisma.instagramAutomationChannel.create({data: {
    platformUserId, workspaceId: owner.workspaceId, socialAccountId: owner.id,
    mode, epoch: 4, activatedAt: new Date(now - 10_000),
  }});
  return {owner, other, channel, now};
}

async function publish(account: {id: string; workspaceId: string}, publicReply = false) {
  const workflow = await prisma.workflow.create({data: {
    workspaceId: account.workspaceId,
    name: 'Comment LINK',
    triggerType: 'INSTAGRAM',
    enabled: true,
    triggerConfig: {
      socialAccountId: account.id,
      sources: ['COMMENT', 'DM', 'STORY_REPLY'],
      commentScope: {type: 'POST', mediaId: '444'},
      match: {mode: 'WHOLE_WORD', keywords: ['preco']},
    },
  }});
  const trigger = await prisma.workflowStep.create({data: {
    workflowId: workflow.id, type: 'TRIGGER', name: 'Trigger', position: {}, config: {},
  }});
  const dm = await prisma.workflowStep.create({data: {
    workflowId: workflow.id, type: 'INSTAGRAM_DM', name: 'DM', position: {}, config: {text: 'Thanks'},
  }});
  if (publicReply) {
    const reply = await prisma.workflowStep.create({data: {
      workflowId: workflow.id, type: 'INSTAGRAM_PUBLIC_REPLY', name: 'Reply', position: {}, config: {variations: ['Thanks']},
    }});
    await prisma.workflowTransition.createMany({data: [
      {fromStepId: trigger.id, toStepId: reply.id},
      {fromStepId: reply.id, toStepId: dm.id},
    ]});
  } else {
    await prisma.workflowTransition.create({data: {fromStepId: trigger.id, toStepId: dm.id}});
  }
  return {workflow, version: await WorkflowVersionService.publish(account.workspaceId, workflow.id)};
}

const executions = () => prisma.workflowExecution.findMany();
const deliveries = () => prisma.webhookEvent.findMany({where: {kind: 'DELIVERY'}});

describe('Instagram delivery processing', () => {
  it('fans out canonical and app-scoped IDs, enters only the owner, and keeps public matches', async () => {
    const {owner, other, now} = await setup();
    const oldest = await publish(owner);
    const publicOnly = await publish(owner, true);
    await publish(owner);
    await publish(other);
    await prisma.workflowVersion.update({where: {id: oldest.version.id}, data: {publishedAt: new Date(now - 30_000)}});
    await prisma.workflow.update({where: {id: oldest.workflow.id}, data: {triggerConfig: {draftOnly: true}}});
    await InstagramWebhookService.ingest(comment(now, 'c1'));
    await InstagramWebhookService.ingest(comment(now, 'c1', alias));

    await processSocialWebhookJob({name: 'drain'});

    expect(await deliveries()).toHaveLength(4);
    expect((await deliveries()).filter(d => d.errorMessage === 'NOT_CURRENT_OWNER')).toHaveLength(2);
    const runs = await executions();
    expect(runs).toHaveLength(2);
    expect(runs.find(r => r.workflowId === oldest.workflow.id)).toMatchObject({
      contactId: null, ownerEpoch: 4, networkUserId: user, sourceEventKey: 'comment:c1',
      workflowVersionId: oldest.version.id,
      context: {instagram: {allowAutomatedDm: true, matchedKeyword: 'preco'}},
    });
    expect(runs.find(r => r.workflowId === publicOnly.workflow.id)?.context)
      .toMatchObject({instagram: {allowAutomatedDm: false}});
    expect(await prisma.instagramAdMediaMapping.findFirst()).toMatchObject({adId: '555', mediaId: '444'});
    expect(await prisma.instagramSendOperation.count()).toBe(0);
  });

  it('consumes a Stage 2 envelope and preserves the time from the original ingress row', async () => {
    const {owner, now} = await setup();
    await publish(owner);
    const deliveryKey = `ig:${platformUserId}:message:stage2`;
    const receivedAt = new Date(now - 2_000);
    await prisma.webhookEvent.create({
      data: {kind: 'INGRESS', object: 'instagram', deliveryKey, createdAt: receivedAt, status: 'PROCESSED', payload: {}},
    });
    await prisma.webhookEvent.create({data: {
      kind: 'DELIVERY',
      workspaceId: owner.workspaceId,
      object: 'instagram',
      deliveryKey: `${deliveryKey}:${owner.workspaceId}`,
      payload: {
        accountId: platformUserId, type: 'message', eventId: 'stage2',
        event: {sender: {id: user}, timestamp: now - 3_000, message: {mid: 'stage2', text: 'preco'}},
      },
    }});

    expect(await InstagramDeliveryService.drain()).toBe(1);
    expect(await executions()).toMatchObject([{sourceEventKey: 'message:stage2', ownerEpoch: 4}]);
    expect(await deliveries()).toMatchObject([{
      status: 'PROCESSED',
      payload: {receivedAt: receivedAt.toISOString(), occurredAt: new Date(now - 3_000).toISOString()},
    }]);
  });

  it('rejects events from before activation, account echoes, own comments and deleted DMs', async () => {
    const {owner, now} = await setup();
    await publish(owner);
    const payloads = [
      comment(now - 15_000, 'old'),
      comment(now, 'self', platformUserId, alias),
      messaging(now, {message: {mid: 'echo', text: 'preco', is_echo: true}}),
      messaging(now, {message: {mid: 'deleted', text: 'preco', is_deleted: true}}),
    ];
    for (const payload of payloads) await InstagramWebhookService.ingest(payload);
    await processSocialWebhookJob({name: 'drain'});

    expect(await executions()).toHaveLength(0);
    expect((await deliveries()).filter(d => d.workspaceId === owner.workspaceId).map(d => d.errorMessage).sort())
      .toEqual(['DELETED_MESSAGE', 'ECHO', 'NOT_CURRENT_OWNER', 'SELF_EVENT']);
  });

  it('records Story metadata and keeps a single entry per mid even with a late envelope', async () => {
    const {owner, now} = await setup();
    await publish(owner);
    await InstagramWebhookService.ingest(messaging(now, {
      message: {mid: 'story', text: 'preco', reply_to: {story: {id: '777'}}},
    }));
    await processSocialWebhookJob({name: 'drain'});
    await InstagramWebhookService.ingest(messaging(now - 1000, {message: {mid: 'older', text: 'preco'}}));
    await InstagramWebhookService.ingest(messaging(now - 1000, {message: {mid: 'story', text: 'preco'}}, platformUserId));
    await processSocialWebhookJob({name: 'drain'});

    const runs = await executions();
    expect(runs).toHaveLength(2);
    expect(runs.find(r => r.sourceEventKey === 'message:story')?.context).toMatchObject({instagram: {source: 'STORY_REPLY'}});
    expect(await prisma.instagramLastInteraction.findFirst()).toMatchObject({lastEventAt: new Date(now), kind: 'STORY_REPLY'});
  });

  it('deduplicates a redelivered tap and keeps a second tap of the same button and a later seen signal', async () => {
    const {owner, now} = await setup();
    const tap = {postback: {mid: 'opening', payload: 'reveal'}};
    await InstagramWebhookService.ingest(messaging(now - 3000, tap));
    await InstagramWebhookService.ingest(messaging(now - 3000, tap, platformUserId));
    await InstagramWebhookService.ingest(messaging(now - 2000, tap));
    await InstagramWebhookService.ingest(messaging(now, {read: {mid: 'opening', watermark: now}}));
    await processSocialWebhookJob({name: 'drain'});

    const eligible = (await deliveries()).filter(d => d.workspaceId === owner.workspaceId && !d.errorMessage);
    expect(eligible.map(d => (d.payload as {signal?: {messageId: string}}).signal?.messageId)).toEqual([
      'opening', 'opening', 'opening',
    ]);
    expect(await prisma.instagramLastInteraction.findFirst()).toMatchObject({lastEventAt: new Date(now - 2000)});
    expect(await executions()).toHaveLength(0);
  });

  it('records shadow matches and rejects a delivery captured in a previous epoch', async () => {
    const {owner, channel, now} = await setup('SHADOW');
    await publish(owner);
    await InstagramWebhookService.ingest(comment(now, 'shadow'));
    await processSocialWebhookJob({name: 'drain'});
    expect(await executions()).toHaveLength(0);
    expect((await deliveries()).find(d => d.workspaceId === owner.workspaceId)?.errorMessage).toBe('SHADOW_MATCH');

    await InstagramWebhookService.ingest(comment(now, 'stale'));
    await InstagramWebhookService.drain();
    await prisma.instagramAutomationChannel.update({where: {id: channel.id}, data: {mode: 'ACTIVE', epoch: 5}});
    await InstagramDeliveryService.drain();
    expect(await executions()).toHaveLength(0);
    expect((await deliveries()).find(d => d.workspaceId === owner.workspaceId && d.deliveryKey.includes('stale'))?.errorMessage)
      .toBe('NOT_CURRENT_OWNER');
  });

  it('rolls back entry and interaction when completion fails, then retries safely', async () => {
    const {owner, now} = await setup();
    await publish(owner);
    await InstagramWebhookService.ingest(messaging(now, {message: {mid: 'retry', text: 'preco'}}));
    await InstagramWebhookService.drain();
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION instagram_test_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'boom'; END; $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER instagram_test_fail BEFORE UPDATE ON "webhook_events" FOR EACH ROW WHEN (NEW."kind" = 'DELIVERY' AND NEW."status" = 'PROCESSED') EXECUTE FUNCTION instagram_test_fail()`,
    );
    try {
      await expect(InstagramDeliveryService.drain()).rejects.toThrow();
      expect(await executions()).toHaveLength(0);
      expect(await prisma.instagramLastInteraction.count()).toBe(0);
      expect((await deliveries()).every(d => d.status === 'PENDING')).toBe(true);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER instagram_test_fail ON "webhook_events"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION instagram_test_fail()`);
    }
    await Promise.all([InstagramDeliveryService.drain(1), InstagramDeliveryService.drain(1)]);
    expect(await executions()).toHaveLength(1);
    expect((await deliveries()).every(d => d.processedAt instanceof Date)).toBe(true);
  });
});
