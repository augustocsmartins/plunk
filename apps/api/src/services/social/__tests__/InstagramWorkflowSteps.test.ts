import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {workflowQueue} from '../../QueueService.js';
import {WorkflowExecutionService} from '../../WorkflowExecutionService.js';
import {WorkflowEntryService} from '../../WorkflowEntryService.js';
import {WorkflowVersionService} from '../../WorkflowVersionService.js';
import {setInstagramAutomationMode} from '../InstagramAutomationOwnership.js';
import {type InstagramSendTransport, processInstagramSend} from '../InstagramSendService.js';
import {
  instagramButtonPayload,
  registerInstagramWorkflowSteps,
  resetInstagramStepDeps,
  setInstagramStepDeps,
} from '../InstagramWorkflowSteps.js';
import {
  dispatchInstagramSignal,
  processInstagramWorkflowJob,
  sweepInstagramWorkflows,
} from '../InstagramWorkflowSignals.js';

const prisma = getPrismaClient();
const MIN = 60_000;
const user = '555000111';

type Follow = boolean | 'unknown';
let follow: Follow;
let queued: Array<{name: string; data: Record<string, unknown>; opts: {delay?: number; jobId?: string}}>;
let calls: Array<{method: string; args: unknown[]}>;
let failMethod: string | null;

const transport: InstagramSendTransport = {
  sendPrivateReply: (...args) => run('private', args) as never,
  sendDirectMessage: (...args) => run('dm', args) as never,
  sendCommentReply: (...args) => run('public', args) as never,
};
function run(method: string, args: unknown[]) {
  calls.push({method, args});
  if (failMethod === method) return Promise.reject(new Error('socket hang up'));
  return Promise.resolve({recipient_id: user, message_id: `mid-${calls.length}`, id: `id-${calls.length}`});
}

beforeEach(() => {
  follow = true;
  queued = [];
  calls = [];
  failMethod = null;
  registerInstagramWorkflowSteps();
  setInstagramStepDeps({
    process: id => processInstagramSend(id, {config: null, transport: () => transport}),
    followStatus: async () => follow,
  });
  vi.spyOn(workflowQueue, 'add').mockImplementation((async (name: string, data: never, opts: never) => {
    queued.push({name, data, opts: opts ?? {}});
    return {id: (opts as {jobId?: string})?.jobId} as never;
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  resetInstagramStepDeps();
});

async function setup() {
  const {workspace} = await factories.createUserWithWorkspace();
  const platformUserId = String(Math.floor(Math.random() * 1e12) + 1e12);
  const account = await prisma.socialAccount.create({data: {
    workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId, accessToken: 'enc',
    tokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * MIN),
  }});
  await setInstagramAutomationMode(workspace.id, account.id, 'ACTIVE');
  const channel = await prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId}});
  return {workspaceId: workspace.id, account, epoch: channel.epoch};
}
type Scope = Awaited<ReturnType<typeof setup>>;

interface Shape {
  publicReply?: boolean;
  opening?: boolean;
  gate?: boolean;
  followUp?: number;
}

async function publish(scope: Scope, shape: Shape = {}) {
  const workflow = await prisma.workflow.create({data: {
    workspaceId: scope.workspaceId, name: 'Comment LINK', triggerType: 'INSTAGRAM', enabled: true,
    triggerConfig: {
      socialAccountId: scope.account.id, sources: ['COMMENT', 'DM'], commentScope: {type: 'ANY'},
      match: {mode: 'WHOLE_WORD', keywords: ['link']},
    },
  }});
  const specs: Array<{key: string; type: string; config: object}> = [{key: 'trigger', type: 'TRIGGER', config: {}}];
  if (shape.publicReply) specs.push({key: 'reply', type: 'INSTAGRAM_PUBLIC_REPLY', config: {variations: ['Sent {username}', 'Check DMs {username}']}});
  if (shape.opening) {
    specs.push({key: 'opening', type: 'INSTAGRAM_DM', config: {text: 'Hi {username}', button: {label: 'Send it'}}});
    specs.push({key: 'wait', type: 'WAIT_FOR_EVENT', config: {scope: 'instagram', eventName: 'instagram.postback'}});
  }
  if (shape.gate) specs.push({key: 'gate', type: 'INSTAGRAM_FOLLOW_GATE', config: {text: 'Follow first', button: {label: 'Following'}}});
  specs.push({key: 'content', type: 'INSTAGRAM_DM', config: {text: 'Your link', links: [{label: 'Open', url: 'https://example.com/a'}]}});
  if (shape.followUp !== undefined) {
    specs.push({key: 'delay', type: 'DELAY', config: {mode: 'duration', amount: shape.followUp, unit: 'minutes'}});
    specs.push({key: 'followup', type: 'INSTAGRAM_DM', config: {text: 'Did it help?'}});
  }
  const steps = [];
  for (const spec of specs) {
    steps.push(await prisma.workflowStep.create({data: {
      workflowId: workflow.id, type: spec.type as never, name: spec.key, position: {}, config: spec.config,
    }}));
  }
  for (let i = 1; i < steps.length; i++) {
    await prisma.workflowTransition.create({data: {fromStepId: steps[i - 1]!.id, toStepId: steps[i]!.id}});
  }
  await WorkflowVersionService.publish(scope.workspaceId, workflow.id);
  const published = await prisma.workflow.findUniqueOrThrow({where: {id: workflow.id}});
  return {workflow: published};
}

async function start(scope: Scope, flow: Awaited<ReturnType<typeof publish>>, source: 'COMMENT' | 'DM' = 'COMMENT', key = 'c1') {
  if (source === 'DM') {
    await prisma.instagramLastInteraction.upsert({
      where: {socialAccountId_networkUserId: {socialAccountId: scope.account.id, networkUserId: user}},
      create: {socialAccountId: scope.account.id, networkUserId: user, kind: 'DM', lastEventAt: new Date()},
      update: {kind: 'DM', lastEventAt: new Date()},
    });
  }
  const entered = await WorkflowEntryService.enterSocial(flow.workflow, {
    socialAccountId: scope.account.id, networkUserId: user, networkUsername: 'viewer',
    sourceEventKey: source === 'COMMENT' ? `comment:${key}` : `message:${key}`, ownerEpoch: scope.epoch,
    context: {instagram: {
      source, allowAutomatedDm: true, occurredAt: new Date().toISOString(),
      ...(source === 'COMMENT' ? {commentId: key, mediaId: '9'} : {messageId: key}),
    }},
  });
  if (!entered.entered) throw new Error('not entered');
  await WorkflowExecutionService.processStepExecution(entered.execution.id, entered.triggerStepId);
  return entered.execution.id;
}

const ops = () => prisma.instagramSendOperation.findMany({orderBy: {createdAt: 'asc'}});
const execution = (id: string) => prisma.workflowExecution.findUniqueOrThrow({where: {id}});
const stepOf = async (executionId: string, name: string) => {
  const execution = await prisma.workflowExecution.findUniqueOrThrow({where: {id: executionId}});
  return prisma.workflowStep.findFirstOrThrow({where: {workflowVersionId: execution.workflowVersionId, name}});
};

async function tap(scope: Scope, executionId: string, stepName: string, eventKey: string, extra: Record<string, unknown> = {}) {
  const step = await stepOf(executionId, stepName);
  const now = new Date().toISOString();
  return dispatchInstagramSignal({
    eventName: 'instagram.postback', eventKey: `postback:${eventKey}`, socialAccountId: scope.account.id,
    networkUserId: user, ownerEpoch: scope.epoch, occurredAt: now, receivedAt: now,
    payload: instagramButtonPayload(executionId, step.id), ...extra,
  });
}

describe('Instagram workflow steps', () => {
  it('sends the public reply on its own and keeps going when the reply is uncertain', async () => {
    const scope = await setup();
    const flow = await publish(scope, {publicReply: true});
    failMethod = 'public';

    const id = await start(scope, flow);

    const [reply, dm] = await ops();
    expect(reply).toMatchObject({kind: 'PUBLIC_REPLY', commentId: 'c1', status: 'UNCERTAIN'});
    expect(['Sent viewer', 'Check DMs viewer']).toContain((reply!.payload as {message: string}).message);
    expect(dm).toMatchObject({kind: 'PRIVATE_REPLY', status: 'SENT', recipientId: user});
    expect((await execution(id)).status).toBe('COMPLETED');
  });

  it('opens with a private reply carrying a button, then waits for the tap', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true});

    const id = await start(scope, flow);

    const [opening] = await ops();
    expect(opening).toMatchObject({kind: 'PRIVATE_REPLY', status: 'SENT'});
    const button = (opening!.payload as {content: {button: {payload: string}}}).content.button;
    expect(button.payload).toBe(instagramButtonPayload(id, (await stepOf(id, 'opening')).id));
    expect((await execution(id)).status).toBe('WAITING');
  });

  it('skips the comment-only opening for a DM and sends the content straight to the user', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true});

    const id = await start(scope, flow, 'DM', 'm1');

    expect(await ops()).toHaveLength(1);
    expect((await ops())[0]).toMatchObject({kind: 'DM', recipientId: user, status: 'SENT'});
    expect((await execution(id)).status).toBe('COMPLETED');
  });

  it('delivers the content once for a tap, ignoring a redelivery and false correlations', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true});
    const id = await start(scope, flow);
    await prisma.instagramLastInteraction.create({data: {
      socialAccountId: scope.account.id, networkUserId: user, kind: 'POSTBACK', lastEventAt: new Date(),
    }});

    expect(await tap(scope, id, 'opening', 'x', {networkUserId: '999'})).toBe('ignored');
    expect(await tap(scope, id, 'opening', 'x', {ownerEpoch: scope.epoch + 1})).toBe('ignored');
    expect(await tap(scope, id, 'opening', 'x', {messageId: 'someone-elses-mid'})).toBe('ignored');
    expect(await tap(scope, id, 'opening', 'x', {payload: 'other:payload'})).toBe('ignored');
    expect(await ops()).toHaveLength(1);

    expect(await tap(scope, id, 'opening', 't1')).toBe('applied');
    expect(await tap(scope, id, 'opening', 't1')).toBe('duplicate');

    const sent = await ops();
    expect(sent.map(op => op.kind)).toEqual(['PRIVATE_REPLY', 'DM']);
    expect(sent[1]).toMatchObject({status: 'SENT'});
    expect((await execution(id)).status).toBe('COMPLETED');
  });

  it('reports a tap that comes before the wait as not ready and applies it once the wait exists', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true});
    const id = await start(scope, flow);
    await prisma.workflowStepExecution.updateMany({where: {executionId: id, status: 'WAITING'}, data: {status: 'PENDING'}});

    expect(await tap(scope, id, 'opening', 'early')).toBe('not-ready');

    await prisma.workflowStepExecution.updateMany({where: {executionId: id, status: 'PENDING'}, data: {status: 'WAITING'}});
    await prisma.instagramLastInteraction.create({data: {
      socialAccountId: scope.account.id, networkUserId: user, kind: 'POSTBACK', lastEventAt: new Date(),
    }});
    expect(await tap(scope, id, 'opening', 'early')).toBe('applied');
  });

  it('resends the content on a new tap after the first confirmed delivery', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true});
    const id = await start(scope, flow);
    await prisma.instagramLastInteraction.create({data: {
      socialAccountId: scope.account.id, networkUserId: user, kind: 'POSTBACK', lastEventAt: new Date(),
    }});

    await tap(scope, id, 'opening', 't1');
    expect(await tap(scope, id, 'opening', 't2')).toBe('applied');
    expect(await tap(scope, id, 'opening', 't2')).toBe('duplicate');

    expect((await ops()).map(op => op.kind)).toEqual(['PRIVATE_REPLY', 'DM', 'DM']);
  });

  it('prompts a confirmed non-follower, rechecks after 20 s and 40 s, then releases on a follow', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true, gate: true});
    const id = await start(scope, flow);
    await prisma.instagramLastInteraction.create({data: {
      socialAccountId: scope.account.id, networkUserId: user, kind: 'POSTBACK', lastEventAt: new Date(),
    }});
    follow = false;

    await tap(scope, id, 'opening', 't1');
    expect((await ops()).map(op => op.kind)).toEqual(['PRIVATE_REPLY', 'DM']);
    expect((await ops())[1]!.payload).toMatchObject({content: {text: 'Follow first', button: {label: 'Following'}}});
    expect((await execution(id)).status).toBe('WAITING');

    expect(await tap(scope, id, 'gate', 'g1')).toBe('applied');
    const first = queued.find(job => job.name === 'instagram-follow-recheck')!;
    expect(first.opts.delay).toBe(20_000);
    await processInstagramWorkflowJob(first.data as never);
    const second = queued.filter(job => job.name === 'instagram-follow-recheck')[1]!;
    expect(second.opts.delay).toBe(40_000);

    follow = true;
    await processInstagramWorkflowJob(second.data as never);

    expect((await ops()).map(op => (op.payload as {content: {text: string}}).content?.text)).toEqual([
      'Hi viewer', 'Follow first', 'Your link',
    ]);
    expect((await execution(id)).status).toBe('COMPLETED');
  });

  it('shows the prompt again after the last failed recheck and lets an unknown status through', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true, gate: true});
    const id = await start(scope, flow);
    await prisma.instagramLastInteraction.create({data: {
      socialAccountId: scope.account.id, networkUserId: user, kind: 'POSTBACK', lastEventAt: new Date(),
    }});
    follow = false;
    await tap(scope, id, 'opening', 't1');
    await tap(scope, id, 'gate', 'g1');
    await processInstagramWorkflowJob(queued.find(job => job.name === 'instagram-follow-recheck')!.data as never);
    await processInstagramWorkflowJob(queued.filter(job => job.name === 'instagram-follow-recheck')[1]!.data as never);

    expect((await ops()).filter(op => (op.payload as {content?: {text: string}}).content?.text === 'Follow first')).toHaveLength(2);

    follow = 'unknown';
    expect(await tap(scope, id, 'gate', 'g2')).toBe('applied');
    expect((await ops()).at(-1)!.payload).toMatchObject({content: {text: 'Your link'}});
  });

  it('falls back five minutes after the opening is read, only with an open window and, when gated, a confirmed follow', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true, gate: true});
    const id = await start(scope, flow);
    const opening = (await ops())[0]!;
    await prisma.instagramLastInteraction.create({data: {
      socialAccountId: scope.account.id, networkUserId: user, kind: 'DM', lastEventAt: new Date(),
    }});

    const now = new Date().toISOString();
    expect(await dispatchInstagramSignal({
      eventName: 'instagram.seen', eventKey: 'seen:1', socialAccountId: scope.account.id, networkUserId: user,
      ownerEpoch: scope.epoch, occurredAt: now, receivedAt: now, messageId: opening.providerMessageId!,
    })).toBe('applied');
    const job = queued.find(entry => entry.name === 'instagram-read-fallback')!;
    expect(job.opts.delay).toBe(5 * MIN);

    follow = 'unknown';
    await processInstagramWorkflowJob(job.data as never);
    expect(await ops()).toHaveLength(1);
    expect((await execution(id)).status).toBe('WAITING');

    follow = true;
    await processInstagramWorkflowJob(job.data as never);
    expect((await ops()).at(-1)!.payload).toMatchObject({content: {text: 'Your link'}});
    expect((await execution(id)).status).toBe('COMPLETED');

    // The tap that lost the race adds nothing before a confirmed delivery, and a read of another message is ignored
    await processInstagramWorkflowJob(job.data as never);
    expect(await ops()).toHaveLength(2);
  });

  it('does not correlate a read of a different message', async () => {
    const scope = await setup();
    const flow = await publish(scope, {opening: true});
    await start(scope, flow);
    const now = new Date().toISOString();

    await dispatchInstagramSignal({
      eventName: 'instagram.seen', eventKey: 'seen:2', socialAccountId: scope.account.id, networkUserId: user,
      ownerEpoch: scope.epoch, occurredAt: now, receivedAt: now, messageId: 'unrelated',
    });

    expect(queued.filter(entry => entry.name === 'instagram-read-fallback')).toHaveLength(0);
  });

  it('schedules the follow-up through DELAY, once per workflow, account and user', async () => {
    const scope = await setup();
    const flow = await publish(scope, {followUp: 0});

    const first = await start(scope, flow, 'DM', 'm1');
    expect((await execution(first)).status).toBe('WAITING');
    const delayEnd = queued.find(job => job.name === 'delay-end')!;
    expect(delayEnd.opts.delay).toBe(0);
    await WorkflowExecutionService.processDelayEnd(first, delayEnd.data.stepId as string);
    expect((await execution(first)).status).toBe('COMPLETED');

    const second = await start(scope, flow, 'DM', 'm2');
    const secondEnd = queued.filter(job => job.name === 'delay-end')[1]!;
    await WorkflowExecutionService.processDelayEnd(second, secondEnd.data.stepId as string);

    const texts = (await ops()).map(op => (op.payload as {content: {text: string}}).content.text);
    expect(texts.filter(text => text === 'Did it help?')).toHaveLength(1);
    expect(texts.filter(text => text === 'Your link')).toHaveLength(2);
  });

  it('ends quietly when the window closed before the follow-up', async () => {
    const scope = await setup();
    const flow = await publish(scope, {followUp: 5});
    const id = await start(scope, flow, 'DM', 'm1');
    await prisma.instagramLastInteraction.updateMany({data: {lastEventAt: new Date(Date.now() - 25 * 60 * MIN)}});

    await WorkflowExecutionService.processDelayEnd(id, queued.find(job => job.name === 'delay-end')!.data.stepId as string);

    expect((await ops()).at(-1)).toMatchObject({status: 'FAILED', reason: 'WINDOW_CLOSED'});
    expect((await execution(id)).status).toBe('COMPLETED');
  });

  it('does not resend a confirmed message when the step runs again after a restart', async () => {
    const scope = await setup();
    const flow = await publish(scope, {});
    const id = await start(scope, flow, 'DM', 'm1');
    const content = await stepOf(id, 'content');
    await prisma.workflowExecution.update({where: {id}, data: {status: 'RUNNING', completedAt: null, currentStepId: content.id}});

    await WorkflowExecutionService.processStepExecution(id, content.id);

    expect(await ops()).toHaveLength(1);
    expect(calls.filter(call => call.method === 'dm')).toHaveLength(1);
  });

  it('parks a held send and runs the step again later', async () => {
    const scope = await setup();
    const flow = await publish(scope, {});
    const id = await start(scope, flow, 'DM', 'm1');
    const operation = (await ops())[0]!;
    // Simulate a held operation: the same step must wait for it rather than finish the run
    await prisma.instagramSendOperation.update({where: {id: operation.id}, data: {status: 'SCHEDULED', scheduledFor: new Date(Date.now() + 15 * MIN), sentAt: null}});
    const content = await stepOf(id, 'content');
    await prisma.workflowExecution.update({where: {id}, data: {status: 'RUNNING', completedAt: null, currentStepId: content.id}});
    queued.length = 0;

    await WorkflowExecutionService.processStepExecution(id, content.id);

    expect((await execution(id)).status).toBe('WAITING');
    expect(queued.find(job => job.name === 'process-step')?.opts.delay).toBeGreaterThan(10 * MIN);
  });

  it('starts runs that no worker has picked up and applies undispatched signals', async () => {
    const scope = await setup();
    const flow = await publish(scope, {});
    const entered = await WorkflowEntryService.enterSocial(flow.workflow, {
      socialAccountId: scope.account.id, networkUserId: user, sourceEventKey: 'comment:s1', ownerEpoch: scope.epoch,
      context: {instagram: {source: 'COMMENT', allowAutomatedDm: true, commentId: 's1'}},
    });
    if (!entered.entered) throw new Error('not entered');

    await sweepInstagramWorkflows();
    await sweepInstagramWorkflows();

    const starts = queued.filter(job => job.name === 'process-step');
    expect(starts).toHaveLength(2);
    expect(new Set(starts.map(job => job.opts.jobId)).size).toBe(1);
    expect(starts[0]!.data).toMatchObject({executionId: entered.execution.id, stepId: entered.triggerStepId});
  });
});
