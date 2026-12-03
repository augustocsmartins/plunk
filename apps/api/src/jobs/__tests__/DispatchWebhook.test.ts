/** Delivery of an outgoing webhook (TryPost `DispatchWebhookTest`, `WebhookListenersTest`, `PruneWebhookLogsTest`, `WebhookPausedMailTest`). */
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {PostEvents} from '../../services/posts/PostEvents.js';
import {setPlatformMailer} from '../../services/publishing/PostNotifications.js';
import {setResolver} from '../../services/webhooks/SafeHttp.js';
import {deliverWebhook, recordFailure} from '../../services/webhooks/DeliverWebhook.js';
import {registerWebhookEvents, resetWebhookEvents, sendPostEvent} from '../../services/webhooks/WebhookEvents.js';
import {dispatchEvent, pruneLogs, signature} from '../../services/webhooks/WebhookService.js';
import {hook, prisma, scene, unwire, wireNet, type Net} from '../../services/webhooks/__tests__/support';
import {webhooksQueue} from '../../services/Stage6Queues.js';
import {clearStage6Handlers, processStage6Job} from '../stage6-processors.js';
import {registerWebhookHandlers, resetWebhookHandlers, runDelivery} from '../webhook-processor.js';

let net: Net;
let mails: Array<{to: string; subject: string}>;
beforeEach(() => {
  net = wireNet();
  mails = [];
  setPlatformMailer(async (to, subject) => void mails.push({to, subject}));
  PostEvents.clear();
  resetWebhookEvents();
  clearStage6Handlers();
  resetWebhookHandlers();
});
afterEach(() => {
  unwire();
  PostEvents.clear();
});

async function queued(workspaceId: string, data: unknown = {id: 'p1'}) {
  await dispatchEvent(workspaceId, 'post.published', data);
  return (await prisma.outboundWebhookLog.findFirstOrThrow({orderBy: {createdAt: 'desc'}, where: {webhook: {workspaceId}}})).id;
}

describe('deliverWebhook', () => {
  it('posts the stored envelope signed with the secret and logs the delivery', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    const logId = await queued(workspace.id);
    net.reply = {status: 200, body: 'received'};
    await deliverWebhook(logId, {attempt: 1});
    const sent = net.sent[0]!;
    expect(JSON.parse(sent.body)).toMatchObject({id: logId, type: 'post.published', data: {id: 'p1'}});
    expect(sent.headers['X-Webhook-Signature']).toBe(signature(sent.body, 'whsec_test'));
    expect(sent).toMatchObject({timeoutMs: 10_000, maxBytes: 2000});
    const log = await prisma.outboundWebhookLog.findUniqueOrThrow({where: {id: logId}});
    expect(log).toMatchObject({responseStatus: 200, responseBody: 'received', attempts: 1, failedAt: null});
    expect(log.deliveredAt).not.toBeNull();
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}})).lastSentAt).not.toBeNull();
  });

  it('a success resets the failures in a row', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id, {consecutiveFailures: 4});
    await deliverWebhook(await queued(workspace.id), {attempt: 1});
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}})).consecutiveFailures).toBe(0);
  });

  it('marks the log failed on an HTTP error and throws, without touching last_sent_at', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    const logId = await queued(workspace.id);
    net.reply = {status: 503, body: 'down'};
    await expect(deliverWebhook(logId, {attempt: 1})).rejects.toThrow('status: 503');
    expect(await prisma.outboundWebhookLog.findUniqueOrThrow({where: {id: logId}})).toMatchObject({responseStatus: 503, responseBody: 'down', deliveredAt: null});
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}})).lastSentAt).toBeNull();
  });

  it('marks the log failed on a connection error and keeps the same log across tries', async () => {
    const {workspace} = await scene();
    await hook(workspace.id);
    const logId = await queued(workspace.id);
    net.reply = new Error('connect ECONNREFUSED');
    await expect(deliverWebhook(logId, {attempt: 1})).rejects.toThrow('ECONNREFUSED');
    expect((await prisma.outboundWebhookLog.findUniqueOrThrow({where: {id: logId}})).failedAt).not.toBeNull();
    net.reply = {status: 200, body: 'ok'};
    await deliverWebhook(logId, {attempt: 2});
    expect(await prisma.outboundWebhookLog.count()).toBe(1);
    expect(await prisma.outboundWebhookLog.findUniqueOrThrow({where: {id: logId}})).toMatchObject({attempts: 2, failedAt: null});
  });

  it('refuses a private endpoint and a host that resolves to a private address, and logs it', async () => {
    const {workspace} = await scene();
    await hook(workspace.id, {endpoint: 'http://10.0.0.5/x'});
    const logId = await queued(workspace.id);
    await expect(deliverWebhook(logId, {attempt: 1})).rejects.toThrow('not allowed');
    expect((await prisma.outboundWebhookLog.findUniqueOrThrow({where: {id: logId}})).responseBody).toBe('This endpoint is not allowed.');
    expect(net.sent).toHaveLength(0);
    const rebind = await scene();
    await hook(rebind.workspace.id);
    setResolver(async () => '192.168.1.9');
    await expect(deliverWebhook(await queued(rebind.workspace.id), {attempt: 1})).rejects.toThrow('not allowed');
  });

  it('skips a webhook that is not enabled, unless it is a forced replay', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    const logId = await queued(workspace.id);
    await prisma.outboundWebhook.update({where: {id: row.id}, data: {status: 'disabled'}});
    await deliverWebhook(logId, {attempt: 1});
    expect(net.sent).toHaveLength(0);
    await deliverWebhook(logId, {attempt: 1, force: true});
    expect(net.sent).toHaveLength(1);
  });

  it('does nothing for a log that is gone', async () => {
    await deliverWebhook('00000000-0000-0000-0000-000000000000', {attempt: 1});
    expect(net.sent).toHaveLength(0);
  });
});

describe('failures in a row', () => {
  it('counts a failure only for an enabled webhook', async () => {
    const {workspace} = await scene();
    const on = await hook(workspace.id);
    const off = await hook(workspace.id, {status: 'disabled'});
    expect(await recordFailure(on.id)).toBe('counted');
    expect(await recordFailure(off.id)).toBe('ignored');
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: on.id}})).consecutiveFailures).toBe(1);
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: off.id}})).consecutiveFailures).toBe(0);
  });

  it('pauses at five and e-mails the workspace owner (not the admins)', async () => {
    const {workspace} = await scene();
    const owner = {user: await factories.createUser()};
    await prisma.membership.create({data: {userId: owner.user.id, workspaceId: workspace.id, role: 'OWNER'}});
    const row = await hook(workspace.id, {consecutiveFailures: 4});
    expect(await recordFailure(row.id)).toBe('paused');
    const after = await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}});
    expect(after).toMatchObject({status: 'paused', consecutiveFailures: 5});
    expect(after.pausedAt).not.toBeNull();
    expect(mails.map(m => m.to)).toEqual([owner.user.email]);
    expect(mails[0]!.subject).toBe('Webhook paused: https://hooks.example.com/in');
  });
});

describe('the webhooks queue', () => {
  it('retries 3 times, 60 seconds apart', () => {
    expect(webhooksQueue.opts.defaultJobOptions).toMatchObject({attempts: 3, backoff: {type: 'fixed', delay: 60_000}});
  });

  it('counts the failure only when the last try fails', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    const logId = await queued(workspace.id);
    net.reply = {status: 500, body: ''};
    const job = (attemptsMade: number) => ({data: {kind: 'deliver', webhookLogId: logId}, attemptsMade, opts: {attempts: 3}}) as never;
    await expect(runDelivery(job(0))).rejects.toThrow();
    await expect(runDelivery(job(1))).rejects.toThrow();
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}})).consecutiveFailures).toBe(0);
    await expect(runDelivery(job(2))).rejects.toThrow();
    expect((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}})).consecutiveFailures).toBe(1);
  });

  it('answers the deliver job and the daily sweep that removes logs older than 7 days', async () => {
    registerWebhookHandlers();
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    const old = await prisma.outboundWebhookLog.create({data: {webhookId: row.id, eventType: 'post.created', createdAt: new Date(Date.now() - 8 * 86_400_000)}});
    const fresh = await prisma.outboundWebhookLog.create({data: {webhookId: row.id, eventType: 'post.created', createdAt: new Date(Date.now() - 6 * 86_400_000)}});
    await processStage6Job('webhooks', {data: {kind: 'retention-sweep'}} as never);
    expect(await prisma.outboundWebhookLog.findUnique({where: {id: old.id}})).toBeNull();
    expect(await prisma.outboundWebhookLog.findUnique({where: {id: fresh.id}})).not.toBeNull();
    expect(await pruneLogs()).toBe(0);
  });
});

describe('post events', () => {
  async function post(workspaceId: string) {
    return prisma.post.create({data: {workspaceId, content: 'x', status: 'published'}});
  }

  it('sends each post event to the webhooks that listen, with the post as data', async () => {
    const {workspace} = await scene();
    await hook(workspace.id, {events: ['post.published', 'post.failed']});
    const p = await post(workspace.id);
    registerWebhookEvents();
    await PostEvents.emit('post.published', {id: p.id, workspaceId: workspace.id, socialAccountId: null});
    await PostEvents.emit('post.created', {id: p.id, workspaceId: workspace.id, socialAccountId: null});
    expect(net.queued).toHaveLength(1);
    const log = await prisma.outboundWebhookLog.findFirstOrThrow();
    expect(log.payload).toMatchObject({type: 'post.published', data: {id: p.id, status: 'published'}});
  });

  it('a deleted post goes out with its ids only, and a workspace without webhooks reads nothing else', async () => {
    const {workspace} = await scene();
    await hook(workspace.id, {events: ['post.deleted']});
    await sendPostEvent({type: 'post.deleted', workspaceId: workspace.id, postId: 'gone', socialAccountId: null, occurredAt: ''});
    expect((await prisma.outboundWebhookLog.findFirstOrThrow()).payload).toMatchObject({type: 'post.deleted', data: {id: 'gone', workspace_id: workspace.id}});
    const empty = await scene();
    expect(await sendPostEvent({type: 'post.created', workspaceId: empty.workspace.id, postId: 'x', socialAccountId: null, occurredAt: ''})).toBe(0);
  });

  it('registers once', async () => {
    const {workspace} = await scene();
    await hook(workspace.id);
    const p = await post(workspace.id);
    registerWebhookEvents();
    registerWebhookEvents();
    await PostEvents.emit('post.published', {id: p.id, workspaceId: workspace.id, socialAccountId: null});
    expect(net.queued).toHaveLength(1);
  });
});
