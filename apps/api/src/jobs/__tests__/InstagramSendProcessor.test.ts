import {randomUUID} from 'node:crypto';

import {describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {prisma as servicePrisma} from '../../database/prisma.js';
import {InstagramAdapterError, type InstagramAdapterErrorCode, INSTAGRAM_REQUEST_TIMEOUT_MS} from '../../services/social/InstagramAdapter.js';
import {setInstagramAutomationMode} from '../../services/social/InstagramAutomationOwnership.js';
import {
  enqueueInstagramSend,
  type EnqueueInstagramSendInput,
  type InstagramSendDeps,
  type InstagramSendTransport,
  instagramPrivateReplyKey,
  processInstagramSend,
  recoverInstagramSends,
} from '../../services/social/InstagramSendService.js';
import {
  INSTAGRAM_SEND_JOB,
  INSTAGRAM_SEND_JOB_OPTIONS,
  INSTAGRAM_SEND_SWEEP_JOB,
  instagramSendJobId,
  processInstagramSendJob,
  runInstagramSendSweep,
} from '../instagram-send-processor.js';

const prisma = getPrismaClient();
const MIN = 60_000;
const HOUR = 60 * MIN;

async function setup(mode: 'ACTIVE' | 'SHADOW' = 'ACTIVE') {
  const {workspace} = await factories.createUserWithWorkspace();
  const platformUserId = String(Math.floor(Math.random() * 1e12) + 1e12);
  const account = await prisma.socialAccount.create({
    data: {
      workspaceId: workspace.id,
      platform: 'INSTAGRAM',
      platformUserId,
      accessToken: 'enc',
      tokenExpiresAt: new Date(Date.now() + 30 * 24 * HOUR),
    },
  });
  await setInstagramAutomationMode(workspace.id, account.id, mode);
  const channel = await prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId}});
  return {workspaceId: workspace.id, socialAccountId: account.id, platformUserId, epoch: channel.epoch};
}
type Scope = Awaited<ReturnType<typeof setup>>;

type Behavior = 'ok' | InstagramAdapterErrorCode | 'plain' | ((n: number) => 'ok' | InstagramAdapterErrorCode | 'plain');
function fake(behavior: Behavior = 'ok') {
  const calls: Array<{method: string; args: unknown[]; timeoutMs: number}> = [];
  let timeoutMs = 0;
  const run = (method: string, args: unknown[]) => {
    calls.push({method, args, timeoutMs});
    const outcome = typeof behavior === 'function' ? behavior(calls.length) : behavior;
    if (outcome === 'ok') return Promise.resolve({recipient_id: '9', message_id: `m-${calls.length}`, id: `c-${calls.length}`});
    if (outcome === 'plain') return Promise.reject(new Error('socket hang up'));
    return Promise.reject(new InstagramAdapterError(outcome));
  };
  const transport: InstagramSendTransport = {
    sendPrivateReply: (...args) => run('private', args) as never,
    sendDirectMessage: (...args) => run('dm', args) as never,
    sendCommentReply: (...args) => run('public', args) as never,
  };
  const deps = (extra: InstagramSendDeps = {}): InstagramSendDeps => ({
    config: null,
    transport: (_account, remaining) => {
      timeoutMs = remaining;
      return transport;
    },
    ...extra,
  });
  return {calls, deps};
}

const content = {text: 'Here is the link'};
let counter = 0;
function enqueue(scope: Scope, overrides: Partial<EnqueueInstagramSendInput> = {}) {
  const commentId = overrides.commentId ?? `${++counter}00${Date.now()}`;
  const kind = overrides.kind ?? 'PRIVATE_REPLY';
  return enqueueInstagramSend({
    kind,
    idempotencyKey: kind === 'PRIVATE_REPLY' ? instagramPrivateReplyKey(scope.platformUserId, commentId) : `k-${randomUUID()}`,
    workspaceId: scope.workspaceId,
    socialAccountId: scope.socialAccountId,
    ownerEpoch: scope.epoch,
    commentId: kind === 'DM' ? undefined : commentId,
    recipientId: kind === 'PUBLIC_REPLY' ? undefined : `u${counter}`,
    ...(kind === 'PUBLIC_REPLY' ? {message: 'Check your DMs'} : {content}),
    ...overrides,
  });
}
async function op(scope: Scope, overrides: Partial<EnqueueInstagramSendInput> = {}) {
  const result = await enqueue(scope, overrides);
  if (result.status === 'not-owner') throw new Error('not owner');
  return result.operation;
}
const fresh = (id: string) => prisma.instagramSendOperation.findUniqueOrThrow({where: {id}});
const setChannel = (scope: Scope, pauseState: object) =>
  prisma.instagramAutomationChannel.update({where: {platformUserId: scope.platformUserId}, data: {pauseState}});

describe('enqueueInstagramSend', () => {
  it('resolves webhook, polling and a second workflow to one operation per comment', async () => {
    const scope = await setup();
    const results = await Promise.all([enqueue(scope, {commentId: 'c-1'}), enqueue(scope, {commentId: 'c-1'}), enqueue(scope, {commentId: 'c-1'})]);
    expect(results.filter(r => r.status === 'created')).toHaveLength(1);
    expect(new Set(results.map(r => (r as {operation: {id: string}}).operation.id)).size).toBe(1);
    expect(await prisma.instagramSendOperation.count({where: {platformUserId: scope.platformUserId}})).toBe(1);
  });

  it('does not enqueue for a stale epoch, SHADOW mode or a foreign Workspace', async () => {
    const scope = await setup();
    expect(await enqueue(scope, {ownerEpoch: scope.epoch + 1})).toEqual({status: 'not-owner'});
    const other = await setup('SHADOW');
    expect(await enqueue(other)).toEqual({status: 'not-owner'});
    const foreign = await setup();
    expect(await enqueue({...scope, workspaceId: foreign.workspaceId})).toEqual({status: 'not-owner'});
  });

  it('rejects invalid content and missing fields before anything is persisted', async () => {
    const scope = await setup();
    await expect(enqueue(scope, {content: {text: ''}})).rejects.toMatchObject({code: 400});
    await expect(enqueue(scope, {recipientId: undefined})).rejects.toMatchObject({code: 400});
    await expect(enqueue(scope, {kind: 'PUBLIC_REPLY', message: ''})).rejects.toMatchObject({code: 400});
    expect(await prisma.instagramSendOperation.count({where: {platformUserId: scope.platformUserId}})).toBe(0);
  });
});

describe('processInstagramSend: duplicate protection', () => {
  it('lets two workers race for one operation and sends once', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    const {calls, deps} = fake();
    const results = await Promise.all([processInstagramSend(id, deps()), processInstagramSend(id, deps()), processInstagramSend(id, deps())]);
    expect(calls).toHaveLength(1);
    expect(results.filter(r => r.status === 'sent')).toHaveLength(1);
    expect(await fresh(id)).toMatchObject({status: 'SENT', attempts: 1, providerMessageId: 'm-1'});
    expect((await processInstagramSend(id, deps())).status).toBe('skipped');
    expect(calls).toHaveLength(1);
  });

  it('never sends twice for a comment handled by two workflows', async () => {
    const scope = await setup();
    const a = await op(scope, {commentId: 'dup'});
    const b = await op(scope, {commentId: 'dup'});
    expect(b.id).toBe(a.id);
    const {calls, deps} = fake();
    await Promise.all([processInstagramSend(a.id, deps()), processInstagramSend(b.id, deps())]);
    expect(calls).toHaveLength(1);
  });

  it('keeps the operation blocked after a crash following the reservation', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    await prisma.instagramSendOperation.update({where: {id}, data: {status: 'RESERVED', reservedAt: new Date(), attempts: 1}});
    const {calls, deps} = fake();
    expect((await processInstagramSend(id, deps())).status).toBe('skipped');
    expect(await recoverInstagramSends()).toMatchObject({expired: 0});

    await prisma.instagramSendOperation.update({where: {id}, data: {reservedAt: new Date(Date.now() - INSTAGRAM_REQUEST_TIMEOUT_MS - 1)}});
    const recovery = await recoverInstagramSends();
    expect(recovery.expired).toBe(1);
    expect(recovery.due.map(d => d.id)).not.toContain(id);
    expect(await fresh(id)).toMatchObject({status: 'UNCERTAIN', reason: 'RESERVATION_EXPIRED'});
    expect((await processInstagramSend(id, deps())).status).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  it('does not resend when persisting a success fails', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    const {calls, deps} = fake();
    const original = servicePrisma.$transaction.bind(servicePrisma);
    let transactions = 0;
    const spy = vi.spyOn(servicePrisma, '$transaction').mockImplementation(((...args: unknown[]) => {
      transactions += 1;
      return transactions === 2 ? Promise.reject(new Error('commit failed')) : (original as (...a: unknown[]) => unknown)(...args);
    }) as never);
    try {
      await expect(processInstagramSend(id, deps())).rejects.toThrow('commit failed');
    } finally {
      spy.mockRestore();
    }
    expect(calls).toHaveLength(1);
    expect(await fresh(id)).toMatchObject({status: 'RESERVED'});

    await prisma.instagramSendOperation.update({where: {id}, data: {reservedAt: new Date(Date.now() - INSTAGRAM_REQUEST_TIMEOUT_MS - 1)}});
    await recoverInstagramSends();
    expect((await processInstagramSend(id, deps())).status).toBe('skipped');
    expect(calls).toHaveLength(1);
    expect(await fresh(id)).toMatchObject({status: 'UNCERTAIN'});
  });

  it('turns a late success into SENT after the deadline sweep already marked it uncertain', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    const {calls, deps} = fake();
    const late = deps();
    const original = late.transport!;
    late.transport = (account, remaining) => {
      const t = original(account, remaining);
      return {
        ...t,
        sendPrivateReply: async (...args) => {
          await prisma.instagramSendOperation.update({where: {id}, data: {status: 'UNCERTAIN', reason: 'RESERVATION_EXPIRED'}});
          return t.sendPrivateReply(...args);
        },
      };
    };
    expect((await processInstagramSend(id, late)).status).toBe('sent');
    expect(calls).toHaveLength(1);
    expect(await fresh(id)).toMatchObject({status: 'SENT'});
  });
});

describe('processInstagramSend: failures', () => {
  it('releases the reservation, without spending an attempt, when the call is never started', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    const {calls} = fake();
    const result = await processInstagramSend(id, {
      config: null,
      transport: () => {
        throw new Error('cannot build');
      },
    });
    expect(result.status).toBe('rescheduled');
    expect(calls).toHaveLength(0);
    expect(await fresh(id)).toMatchObject({status: 'SCHEDULED', attempts: 0, reservedAt: null, reason: 'PRE_CALL_FAILURE'});
  });

  it.each(['DELIVERY_UNCONFIRMED', 'TIMEOUT', 'UPSTREAM_UNAVAILABLE', 'NETWORK_ERROR', 'INVALID_RESPONSE', 'plain'] as const)(
    'marks %s uncertain and never retries it',
    async behavior => {
      const scope = await setup();
      const {id} = await op(scope);
      const {calls, deps} = fake(behavior);
      expect((await processInstagramSend(id, deps())).status).toBe('uncertain');
      expect(await fresh(id)).toMatchObject({status: 'UNCERTAIN', attempts: 1});
      await prisma.instagramSendOperation.update({where: {id}, data: {scheduledFor: new Date(0)}});
      expect((await recoverInstagramSends()).due.map(d => d.id)).not.toContain(id);
      expect((await processInstagramSend(id, deps())).status).toBe('skipped');
      expect(calls).toHaveLength(1);
    },
  );

  it.each(['REQUEST_REJECTED', 'TOKEN_REJECTED', 'WINDOW_EXPIRED', 'PRIVATE_REPLY_NOT_ELIGIBLE'] as const)(
    'fails %s terminally and frees the hourly slot',
    async code => {
      const scope = await setup();
      const {id} = await op(scope);
      const {calls, deps} = fake(code);
      expect(await processInstagramSend(id, deps())).toMatchObject({status: 'failed', reason: code});
      expect(await processInstagramSend(id, deps())).toMatchObject({status: 'skipped'});
      expect(calls).toHaveLength(1);
      expect(await fresh(id)).toMatchObject({status: 'FAILED', reason: code});
    },
  );

  it('retries a rate limit at most three attempts in total, with a 15 minute account pause', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    const {calls, deps} = fake('RATE_LIMITED');
    let at = Date.now();
    const clock = () => ({now: () => new Date(at)});

    const first = await processInstagramSend(id, deps(clock()));
    expect(first).toMatchObject({status: 'rescheduled'});
    expect((first as {nextAttemptAt: Date}).nextAttemptAt.getTime()).toBeGreaterThanOrEqual(at + 15 * MIN);
    expect(await processInstagramSend(id, deps(clock()))).toMatchObject({status: 'skipped', reason: 'not-due'});

    at += 16 * MIN;
    expect(await processInstagramSend(id, deps(clock()))).toMatchObject({status: 'rescheduled'});
    at += 20 * MIN;
    expect(await processInstagramSend(id, deps(clock()))).toMatchObject({status: 'failed', reason: 'RETRIES_EXHAUSTED'});
    at += 24 * HOUR;
    expect(await processInstagramSend(id, deps(clock()))).toMatchObject({status: 'skipped'});
    expect(calls).toHaveLength(3);
    expect(await fresh(id)).toMatchObject({status: 'FAILED', attempts: 3});
  });

  it('falls back to text for a rejected links template, protected like any attempt', async () => {
    const scope = await setup();
    const links = [{label: 'Site', url: 'https://example.com/a'}];
    const {id} = await op(scope, {content: {text: 'Hello', links}});
    const {calls, deps} = fake(n => (n === 1 ? 'TEMPLATE_REJECTED' : 'ok'));
    expect((await processInstagramSend(id, deps())).status).toBe('rescheduled');
    expect((await processInstagramSend(id, deps())).status).toBe('sent');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args[3]).toEqual({text: 'Hello\nSite: https://example.com/a'});
    expect(await fresh(id)).toMatchObject({status: 'SENT', attempts: 2});

    const twice = await op(scope, {content: {text: 'Hello', links}});
    const rejecting = fake('TEMPLATE_REJECTED');
    await processInstagramSend(twice.id, rejecting.deps());
    expect(await processInstagramSend(twice.id, rejecting.deps())).toMatchObject({status: 'failed', reason: 'TEMPLATE_REJECTED'});
    expect(rejecting.calls).toHaveLength(2);
  });

  it('keeps the call within the time left until the absolute deadline', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    const {calls, deps} = fake();
    const t0 = Date.now();
    let ticks = 0;
    await processInstagramSend(id, deps({now: () => new Date(ticks++ === 0 ? t0 : t0 + 4000)}));
    expect(calls[0]!.timeoutMs).toBe(INSTAGRAM_REQUEST_TIMEOUT_MS - 4000);

    const late = await op(scope);
    const other = fake();
    ticks = 0;
    const t1 = Date.now() + 1000;
    const result = await processInstagramSend(late.id, other.deps({now: () => new Date(ticks++ === 0 ? t1 : t1 + INSTAGRAM_REQUEST_TIMEOUT_MS)}));
    expect(result.status).toBe('rescheduled');
    expect(other.calls).toHaveLength(0);
    expect(await fresh(late.id)).toMatchObject({status: 'SCHEDULED', attempts: 0, reason: 'DEADLINE_ELAPSED'});
  });
});

describe('processInstagramSend: eligibility', () => {
  it('cancels without sending when the ownership epoch, mode, token or execution changed', async () => {
    const scope = await setup();
    const {calls, deps} = fake();
    const stale = await op(scope);
    await setInstagramAutomationMode(scope.workspaceId, scope.socialAccountId, 'OFF');
    expect(await fresh(stale.id)).toMatchObject({status: 'CANCELLED', reason: 'OWNERSHIP_RELEASED'});

    const next = await setup();
    const a = await op(next);
    await prisma.instagramAutomationChannel.update({where: {platformUserId: next.platformUserId}, data: {epoch: {increment: 1}}});
    expect(await processInstagramSend(a.id, deps())).toMatchObject({status: 'cancelled', reason: 'OWNERSHIP_LOST'});

    const shadow = await setup();
    const s = await op(shadow);
    await prisma.instagramAutomationChannel.update({where: {platformUserId: shadow.platformUserId}, data: {mode: 'SHADOW'}});
    expect(await processInstagramSend(s.id, deps())).toMatchObject({status: 'cancelled', reason: 'OWNERSHIP_LOST'});

    const expired = await setup();
    const b = await op(expired);
    await prisma.socialAccount.update({where: {id: expired.socialAccountId}, data: {tokenExpiresAt: new Date(Date.now() - 1000)}});
    expect(await processInstagramSend(b.id, deps())).toMatchObject({status: 'cancelled', reason: 'OWNERSHIP_LOST'});

    const running = await setup();
    const workflow = await factories.createWorkflow({workspaceId: running.workspaceId});
    const execution = await prisma.workflowExecution.create({
      data: {workflowId: workflow.id, socialAccountId: running.socialAccountId, networkUserId: 'u1', status: 'CANCELLED'},
    });
    const c = await op(running, {workflowId: workflow.id, workflowExecutionId: execution.id});
    expect(await processInstagramSend(c.id, deps())).toMatchObject({status: 'cancelled', reason: 'EXECUTION_CANCELLED'});
    expect(calls).toHaveLength(0);
  });

  it('applies the 24 h window to DMs and ignores read receipts', async () => {
    const scope = await setup();
    const {calls, deps} = fake();
    const interact = (networkUserId: string, kind: string, ago: number) =>
      prisma.instagramLastInteraction.create({
        data: {socialAccountId: scope.socialAccountId, networkUserId, kind, lastEventAt: new Date(Date.now() - ago)},
      });
    await interact('open', 'message', 23 * HOUR);
    await interact('old', 'message', 25 * HOUR);
    await interact('seen', 'seen', MIN);

    const dm = (recipientId: string) => op(scope, {kind: 'DM', recipientId});
    expect(await processInstagramSend((await dm('open')).id, deps())).toMatchObject({status: 'sent'});
    expect(await processInstagramSend((await dm('old')).id, deps())).toMatchObject({status: 'failed', reason: 'WINDOW_CLOSED'});
    expect(await processInstagramSend((await dm('seen')).id, deps())).toMatchObject({status: 'failed', reason: 'WINDOW_CLOSED'});
    expect(await processInstagramSend((await dm('none')).id, deps())).toMatchObject({status: 'failed', reason: 'WINDOW_CLOSED'});
    expect(calls.map(c => c.method)).toEqual(['dm']);
    expect(calls[0]!.args.slice(1)).toEqual([scope.platformUserId, 'open', content]);
  });

  it('refuses a private reply after the 7 day comment window', async () => {
    const scope = await setup();
    const {calls, deps} = fake();
    const old = await op(scope, {commentAt: new Date(Date.now() - 8 * 24 * HOUR)});
    const recent = await op(scope, {commentAt: new Date(Date.now() - 6 * 24 * HOUR)});
    expect(await processInstagramSend(old.id, deps())).toMatchObject({status: 'failed', reason: 'WINDOW_EXPIRED'});
    expect((await processInstagramSend(recent.id, deps())).status).toBe('sent');
    expect(calls).toHaveLength(1);
  });

  it('fails an expired hold and an exhausted operation without calling Meta', async () => {
    const scope = await setup();
    const {calls, deps} = fake();
    const held = await op(scope);
    await prisma.instagramSendOperation.update({where: {id: held.id}, data: {holdUntil: new Date(Date.now() - 1)}});
    expect(await processInstagramSend(held.id, deps())).toMatchObject({status: 'failed', reason: 'HOLD_EXPIRED'});
    const spent = await op(scope);
    await prisma.instagramSendOperation.update({where: {id: spent.id}, data: {attempts: 3}});
    expect(await processInstagramSend(spent.id, deps())).toMatchObject({status: 'failed', reason: 'ATTEMPTS_EXHAUSTED'});
    expect(calls).toHaveLength(0);
  });
});

describe('processInstagramSend: account limits', () => {
  it('holds the 751st private reply until a slot leaves the rolling hour', async () => {
    const scope = await setup();
    const base = Date.now() - 50 * MIN;
    await prisma.instagramSendOperation.createMany({
      data: Array.from({length: 750}, (_, i) => ({
        idempotencyKey: `seed-${scope.platformUserId}-${i}`,
        kind: 'PRIVATE_REPLY' as const,
        status: 'SENT' as const,
        platformUserId: scope.platformUserId,
        reservedAt: new Date(base + i * 1000),
        sentAt: new Date(base + i * 1000),
      })),
    });
    const {id} = await op(scope);
    const {calls, deps} = fake();
    const result = await processInstagramSend(id, deps());
    expect(result).toMatchObject({status: 'rescheduled'});
    expect((result as {nextAttemptAt: Date}).nextAttemptAt.getTime()).toBe(base + HOUR);
    expect(calls).toHaveLength(0);
    expect(await fresh(id)).toMatchObject({status: 'SCHEDULED', attempts: 0, reason: 'HOURLY_CAP'});

    const later = await processInstagramSend(id, deps({now: () => new Date(base + HOUR + 1)}));
    expect(later.status).toBe('sent');
    expect(calls).toHaveLength(1);
  });

  it('does not let concurrent workers exceed the cap', async () => {
    const scope = await setup();
    const base = Date.now() - 10 * MIN;
    await prisma.instagramSendOperation.createMany({
      data: Array.from({length: 749}, (_, i) => ({
        idempotencyKey: `seed2-${scope.platformUserId}-${i}`,
        kind: 'PRIVATE_REPLY' as const,
        status: 'SENT' as const,
        platformUserId: scope.platformUserId,
        reservedAt: new Date(base + i),
        sentAt: new Date(base + i),
      })),
    });
    const ops = await Promise.all([op(scope), op(scope), op(scope)]);
    const {calls, deps} = fake();
    await Promise.all(ops.map(o => processInstagramSend(o.id, deps())));
    expect(calls).toHaveLength(1);
  });

  it('spaces private replies when pacing is configured, and holds nothing without it', async () => {
    const scope = await setup();
    const {calls, deps} = fake();
    const [a, b] = await Promise.all([op(scope), op(scope)]);
    expect((await processInstagramSend(a.id, deps({privateRepliesPerHour: 60}))).status).toBe('sent');
    const held = await processInstagramSend(b.id, deps({privateRepliesPerHour: 60}));
    expect(held).toMatchObject({status: 'rescheduled'});
    expect((held as {nextAttemptAt: Date}).nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(50_000);
    const free = await op(scope);
    expect((await processInstagramSend(free.id, deps({privateRepliesPerHour: 0}))).status).toBe('sent');
    expect(calls).toHaveLength(2);
  });

  it('holds everything while the account is paused, even when pauses race with workers', async () => {
    const scope = await setup();
    await setChannel(scope, {rateLimitedUntil: new Date(Date.now() + 10 * MIN).toISOString()});
    const ops = await Promise.all([op(scope), op(scope), op(scope, {kind: 'PUBLIC_REPLY'})]);
    const {calls, deps} = fake();
    const results = await Promise.all(ops.map(o => processInstagramSend(o.id, deps({random: () => 0}))));
    expect(results.every(r => r.status === 'rescheduled')).toBe(true);
    expect(calls).toHaveLength(0);
    for (const r of results) expect((r as {nextAttemptAt: Date}).nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 9 * MIN);
  });

  it('holds past the 24 h budget as a failure instead of waiting forever', async () => {
    const scope = await setup();
    await setChannel(scope, {rateLimitedUntil: new Date(Date.now() + 2 * HOUR).toISOString()});
    const {id} = await op(scope, {holdMs: HOUR});
    expect(await processInstagramSend(id, fake().deps())).toMatchObject({status: 'failed', reason: 'HOLD_EXPIRED'});
  });

  it('pauses new conversations after three different commenters refuse the thread, and a delivery resets the count', async () => {
    const scope = await setup();
    const refuse = fake('THREAD_REFUSED');
    for (const user of ['a', 'b']) {
      const o = await op(scope, {recipientId: user});
      expect(await processInstagramSend(o.id, refuse.deps())).toMatchObject({status: 'failed', reason: 'THREAD_REFUSED'});
    }
    const sameUserAgain = await op(scope, {recipientId: 'b'});
    await processInstagramSend(sameUserAgain.id, refuse.deps());
    expect((await prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId: scope.platformUserId}})).pauseState).toBeNull();

    const third = await op(scope, {recipientId: 'c'});
    await processInstagramSend(third.id, refuse.deps());
    const channel = await prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId: scope.platformUserId}});
    const until = Date.parse((channel.pauseState as {blockedUntil: string}).blockedUntil);
    expect(until - Date.now()).toBeGreaterThan(29 * MIN);

    const ok = fake();
    const next = await op(scope);
    expect(await processInstagramSend(next.id, ok.deps())).toMatchObject({status: 'rescheduled'});
    const dm = await op(scope, {kind: 'DM', recipientId: 'z'});
    await prisma.instagramLastInteraction.create({data: {socialAccountId: scope.socialAccountId, networkUserId: 'z', kind: 'message', lastEventAt: new Date()}});
    expect((await processInstagramSend(dm.id, ok.deps())).status).toBe('sent');
    expect((await processInstagramSend((await op(scope, {kind: 'PUBLIC_REPLY'})).id, ok.deps())).status).toBe('sent');
  });

  it('starts the refusal count again after a delivery', async () => {
    const scope = await setup();
    const refuse = fake('THREAD_REFUSED');
    const refused = async (user: string) => processInstagramSend((await op(scope, {recipientId: user})).id, refuse.deps());
    await refused('a');
    await refused('b');
    const delivered = await op(scope, {recipientId: 'ok'});
    await processInstagramSend(delivered.id, fake().deps());
    await refused('c');
    expect((await prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId: scope.platformUserId}})).pauseState).toBeNull();
  });

  it('never shortens a pause already running', async () => {
    const scope = await setup();
    const longer = new Date(Date.now() + 25 * MIN).toISOString();
    await setChannel(scope, {rateLimitedUntil: longer});
    // Past the pause it would have blocked: simulate a rate limit while a longer pause exists.
    await setChannel(scope, {rateLimitedUntil: longer, blockedUntil: longer});
    const {id} = await op(scope, {kind: 'PUBLIC_REPLY'});
    await processInstagramSend(id, fake().deps({now: () => new Date(Date.now() + 26 * MIN)}));
    const o = await op(scope, {kind: 'PUBLIC_REPLY'});
    await processInstagramSend(o.id, fake('RATE_LIMITED').deps({now: () => new Date(Date.now() - 20 * MIN)}));
    const state = (await prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId: scope.platformUserId}})).pauseState as {rateLimitedUntil: string};
    expect(state.rateLimitedUntil).toBe(longer);
  });
});

describe('public reply and DM log', () => {
  it('lets the public reply succeed or fail independently of the private reply', async () => {
    const scope = await setup();
    const workflow = await factories.createWorkflow({workspaceId: scope.workspaceId});
    await prisma.dmLog.create({
      data: {workspaceId: scope.workspaceId, workflowId: workflow.id, socialAccountId: scope.socialAccountId, commenterId: 'u', commentText: 't', commentId: 'cm-1'},
    });
    const link = {workflowId: workflow.id, commentId: 'cm-1'};
    const privateOp = await op(scope, link);
    const publicOp = await op(scope, {...link, kind: 'PUBLIC_REPLY'});

    expect((await processInstagramSend(publicOp.id, fake('REQUEST_REJECTED').deps())).status).toBe('failed');
    expect((await processInstagramSend(privateOp.id, fake().deps())).status).toBe('sent');
    const log = await prisma.dmLog.findFirstOrThrow({where: {commentId: 'cm-1'}});
    expect(log).toMatchObject({status: 'SENT', attempts: 1, dmDeliveryUnconfirmed: false, publicReplySentAt: null, publicReplyDeliveryUnconfirmed: false, publicReplyError: 'REQUEST_REJECTED'});
    expect(log.dmSentAt).not.toBeNull();

    const other = await op(scope, {workflowId: workflow.id, commentId: 'cm-2'});
    await prisma.dmLog.create({
      data: {workspaceId: scope.workspaceId, workflowId: workflow.id, socialAccountId: scope.socialAccountId, commenterId: 'u', commentText: 't', commentId: 'cm-2'},
    });
    const publicOk = await op(scope, {workflowId: workflow.id, commentId: 'cm-2', kind: 'PUBLIC_REPLY'});
    expect((await processInstagramSend(other.id, fake('DELIVERY_UNCONFIRMED').deps())).status).toBe('uncertain');
    expect((await processInstagramSend(publicOk.id, fake().deps())).status).toBe('sent');
    expect(await prisma.dmLog.findFirstOrThrow({where: {commentId: 'cm-2'}})).toMatchObject({
      status: 'PENDING',
      dmDeliveryUnconfirmed: true,
      publicReplyDeliveryUnconfirmed: false,
    });
    expect((await prisma.dmLog.findFirstOrThrow({where: {commentId: 'cm-2'}})).publicReplySentAt).not.toBeNull();
  });

  it('does not send when the legacy log already claimed or delivered the private reply', async () => {
    const scope = await setup();
    const workflow = await factories.createWorkflow({workspaceId: scope.workspaceId});
    await prisma.dmLog.create({
      data: {workspaceId: scope.workspaceId, workflowId: workflow.id, socialAccountId: scope.socialAccountId, commenterId: 'u', commentText: 't', commentId: 'cm-3', dmDeliveryUnconfirmed: true},
    });
    const {id} = await op(scope, {workflowId: workflow.id, commentId: 'cm-3'});
    const {calls, deps} = fake();
    expect(await processInstagramSend(id, deps())).toMatchObject({status: 'failed', reason: 'DELIVERY_ALREADY_CLAIMED'});
    expect(calls).toHaveLength(0);
    expect(await prisma.dmLog.findFirstOrThrow({where: {commentId: 'cm-3'}})).toMatchObject({status: 'PENDING', dmDeliveryUnconfirmed: true});
  });
});

describe('send queue job', () => {
  it('uses attempts: 1 and one job per operation and schedule', () => {
    expect(INSTAGRAM_SEND_JOB_OPTIONS.attempts).toBe(1);
    const at = new Date(1000);
    expect(instagramSendJobId({id: 'x', attempts: 1, scheduledFor: at})).not.toContain(':');
    expect(instagramSendJobId({id: 'x', attempts: 1, scheduledFor: at})).not.toBe(instagramSendJobId({id: 'x', attempts: 2, scheduledFor: at}));
  });

  it('wakes a rescheduled operation with a delay and rejects unknown jobs', async () => {
    const scope = await setup();
    const {id} = await op(scope);
    await setChannel(scope, {rateLimitedUntil: new Date(Date.now() + 10 * MIN).toISOString()});
    const added: Array<{name: string; data: unknown; opts: {attempts: number; delay: number; jobId: string}}> = [];
    const producer = {add: (name: string, data: unknown, opts: never) => Promise.resolve(added.push({name, data, opts}) as never)} as never;
    const result = await processInstagramSendJob({name: INSTAGRAM_SEND_JOB, data: {operationId: id}}, producer, fake().deps());
    expect(result).toMatchObject({status: 'rescheduled'});
    expect(added).toHaveLength(1);
    expect(added[0]!.opts).toMatchObject({attempts: 1});
    expect(added[0]!.opts.delay).toBeGreaterThan(9 * MIN);
    await expect(processInstagramSendJob({name: 'other', data: {}}, producer)).rejects.toThrow('Unknown');
  });

  it('sweeps the database for due operations and expired reservations', async () => {
    const scope = await setup();
    const due = await op(scope);
    const later = await op(scope, {scheduledFor: new Date(Date.now() + HOUR)});
    const stuck = await op(scope);
    await prisma.instagramSendOperation.update({
      where: {id: stuck.id},
      data: {status: 'RESERVED', reservedAt: new Date(Date.now() - INSTAGRAM_REQUEST_TIMEOUT_MS - 5), attempts: 1},
    });
    const added: string[] = [];
    const producer = {add: (_n: string, data: {operationId: string}) => Promise.resolve(added.push(data.operationId) as never)} as never;
    const queued = await processInstagramSendJob({name: INSTAGRAM_SEND_SWEEP_JOB, data: {}}, producer);
    expect(queued).toEqual({queued: expect.any(Number)});
    expect(added).toContain(due.id);
    expect(added).not.toContain(later.id);
    expect(added).not.toContain(stuck.id);
    expect(await fresh(stuck.id)).toMatchObject({status: 'UNCERTAIN'});
    expect(await runInstagramSendSweep(producer)).toBeGreaterThanOrEqual(1);
  });
});
