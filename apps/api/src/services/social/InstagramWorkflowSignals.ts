import type {WorkflowStep, WorkflowStepExecution} from '@plunk/db';
import {StepExecutionStatus, WorkflowExecutionStatus} from '@plunk/db';
import {InstagramWorkflowSchemas} from '@plunk/shared';
import signale from 'signale';

import {prisma} from '../../database/prisma.js';
import {QueueService, workflowQueue} from '../QueueService.js';
import {WorkflowExecutionService} from '../WorkflowExecutionService.js';

import type {InstagramDeliverySignal} from './InstagramDeliveryService.js';
import {isMessagingWindowOpen} from './InstagramSendPolicy.js';
import {enqueueInstagramSend} from './InstagramSendService.js';
import {
  FOLLOW_RECHECK_DELAYS_MS,
  getInstagramStepDeps,
  loadInstagramScope,
  parseInstagramButtonPayload,
  queueInstagramSendRecheck,
  READ_FALLBACK_DELAY_MS,
  renderInstagramContent,
  resendGatePrompt,
} from './InstagramWorkflowSteps.js';

export type InstagramSignalOutcome = 'applied' | 'duplicate' | 'ignored' | 'not-ready';

export interface InstagramWorkflowJob {
  type: 'instagram-read-fallback' | 'instagram-follow-recheck';
  executionId: string;
  stepId: string;
  stepExecutionId: string;
  attempt?: number;
}

const ACTIVE = [WorkflowExecutionStatus.RUNNING, WorkflowExecutionStatus.WAITING];
/** Signals older than this are no longer retried: the wait they belong to has long timed out or never existed. */
const SIGNAL_RETRY_WINDOW_MS = 60 * 60_000;
const SWEEP_BATCH = 200;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const latestStepExecution = (executionId: string, stepId: string) =>
  prisma.workflowStepExecution.findFirst({where: {executionId, stepId}, orderBy: {createdAt: 'desc'}});

/** One claim per interaction, kept after the job that handled it is gone. */
async function claimInteraction(accountId: string, eventKey: string, db: Pick<typeof prisma, 'postbackDelivery'> = prisma) {
  const {count} = await db.postbackDelivery.createMany({data: [{id: `tap:${accountId}:${eventKey}`}], skipDuplicates: true});
  return count === 1;
}

function schedule(job: InstagramWorkflowJob, delay: number, jobId: string) {
  return workflowQueue.add(job.type as never, {...job} as never, {delay, jobId});
}

async function nextSteps(stepId: string) {
  return prisma.workflowTransition.findMany({where: {fromStepId: stepId}, orderBy: {priority: 'asc'}, include: {toStep: true}});
}

/** Moves a waiting step on. Whoever turns WAITING into COMPLETED owns the continuation. */
async function release(stepExecution: WorkflowStepExecution, output: Record<string, unknown>): Promise<boolean> {
  const {count} = await prisma.workflowStepExecution.updateMany({
    where: {id: stepExecution.id, status: StepExecutionStatus.WAITING},
    data: {status: StepExecutionStatus.COMPLETED, completedAt: new Date(), output: output as never},
  });
  if (count === 0) return false;
  try {
    await QueueService.cancelWorkflowTimeout(stepExecution.id);
  } catch (error) {
    signale.warn(`[INSTAGRAM-WORKFLOW] Could not cancel the timeout of ${stepExecution.id}`, error instanceof Error ? error.name : 'unknown');
  }
  await WorkflowExecutionService.resumeContactlessStep(stepExecution.executionId, stepExecution.stepId, {eventReceived: true, branch: 'event', ...output});
  return true;
}

// --- taps -----------------------------------------------------------------------------------------------------

async function handleTap(signal: InstagramDeliverySignal): Promise<InstagramSignalOutcome> {
  const parsed = parseInstagramButtonPayload(signal.payload);
  if (!parsed) return 'ignored';

  const execution = await prisma.workflowExecution.findUnique({where: {id: parsed.executionId}});
  if (
    !execution || execution.status === WorkflowExecutionStatus.CANCELLED ||
    execution.socialAccountId !== signal.socialAccountId || execution.networkUserId !== signal.networkUserId ||
    execution.ownerEpoch !== signal.ownerEpoch
  ) return 'ignored';

  const step = await prisma.workflowStep.findUnique({where: {id: parsed.stepId}});
  if (!step || step.workflowId !== execution.workflowId || step.workflowVersionId !== execution.workflowVersionId) return 'ignored';

  const owner = await latestStepExecution(execution.id, step.id);
  const active = ACTIVE.includes(execution.status as never);
  const notReady: InstagramSignalOutcome = active ? 'not-ready' : 'ignored';
  // The tap names the message it answers: another message of the same run does not count.
  const sentMessage = asRecord(owner?.output).messageId;
  if (signal.messageId && typeof sentMessage === 'string' && sentMessage !== signal.messageId) return 'ignored';

  if (step.type === 'INSTAGRAM_FOLLOW_GATE') {
    if (!owner) return notReady;
    if (owner.status !== StepExecutionStatus.WAITING) return owner.status === StepExecutionStatus.COMPLETED ? 'ignored' : notReady;
    if (!(await claimInteraction(signal.socialAccountId, signal.eventKey))) return 'duplicate';
    return gateTap(execution.id, step, owner, signal);
  }
  if (step.type !== 'INSTAGRAM_DM' || !owner || owner.status !== StepExecutionStatus.COMPLETED) return notReady;

  const wait = (await nextSteps(step.id)).map(({toStep}) => toStep).find(next => next.type === 'WAIT_FOR_EVENT');
  if (!wait || asRecord(wait.config).eventName !== 'instagram.postback') return 'ignored';
  const waiting = await latestStepExecution(execution.id, wait.id);
  if (!waiting || (waiting.status !== StepExecutionStatus.WAITING && waiting.status !== StepExecutionStatus.COMPLETED)) return notReady;

  if (waiting.status === StepExecutionStatus.WAITING) {
    if (!(await claimInteraction(signal.socialAccountId, signal.eventKey))) return 'duplicate';
    const released = await release(waiting, {eventName: 'instagram.postback', via: 'tap', eventKey: signal.eventKey, receivedAt: signal.receivedAt});
    return released ? 'applied' : 'duplicate';
  }
  return resend(execution.id, wait, signal);
}

async function gateTap(executionId: string, gate: WorkflowStep, stepExecution: WorkflowStepExecution, signal: InstagramDeliverySignal): Promise<InstagramSignalOutcome> {
  const execution = await prisma.workflowExecution.findUniqueOrThrow({where: {id: executionId}});
  const scope = await loadInstagramScope(execution);
  const status = await getInstagramStepDeps().followStatus(scope.account, scope.userId);
  // A follow that cannot be verified never traps a person; only a known `false` is held back.
  if (status !== false) {
    await release(stepExecution, {state: 'released', via: 'tap', followStatus: status, eventKey: signal.eventKey});
    return 'applied';
  }
  // The follow can take a moment to show. The jobs are bucketed so a burst of taps is one recheck.
  const delay = FOLLOW_RECHECK_DELAYS_MS[0];
  await schedule(
    {type: 'instagram-follow-recheck', executionId, stepId: gate.id, stepExecutionId: stepExecution.id, attempt: 1},
    delay,
    `ig-recheck-${stepExecution.id}-1-${Math.floor(Date.now() / delay)}`,
  );
  return 'applied';
}

/** A new tap after the first confirmed delivery sends the content again. */
async function resend(executionId: string, wait: WorkflowStep, signal: InstagramDeliverySignal): Promise<InstagramSignalOutcome> {
  let content: WorkflowStep | null = null;
  let cursor = wait;
  for (let hops = 0; hops < 4 && !content; hops++) {
    const next = (await nextSteps(cursor.id)).find(({condition}) => !condition || asRecord(condition).branch === 'event')?.toStep;
    if (!next) break;
    if (next.type === 'INSTAGRAM_DM') content = next;
    cursor = next;
  }
  if (!content) return 'ignored';
  const delivered = await latestStepExecution(executionId, content.id);
  if (delivered?.status !== StepExecutionStatus.COMPLETED || asRecord(delivered.output).sent !== true) return 'ignored';

  const execution = await prisma.workflowExecution.findUniqueOrThrow({where: {id: executionId}});
  const scope = await loadInstagramScope(execution);
  const config = InstagramWorkflowSchemas.dm.parse(content.config);
  const message = await renderInstagramContent(scope, content, config);

  // The claim and the persisted send commit together: a crash leaves either both or neither.
  const operation = await prisma.$transaction(async tx => {
    if (!(await claimInteraction(signal.socialAccountId, signal.eventKey, tx))) return 'duplicate' as const;
    const queued = await enqueueInstagramSend({
      kind: 'DM',
      idempotencyKey: `dm-resend:${execution.id}:${content.id}:${signal.eventKey}`,
      workspaceId: scope.workspaceId,
      socialAccountId: scope.account.id,
      ownerEpoch: execution.ownerEpoch ?? 0,
      workflowId: execution.workflowId,
      workflowExecutionId: execution.id,
      recipientId: scope.userId,
      content: message,
    }, {db: tx});
    return queued.status === 'not-owner' ? ('ignored' as const) : queued.operation;
  });
  if (operation === 'duplicate' || operation === 'ignored') return operation;
  if (operation.status === 'SCHEDULED') await getInstagramStepDeps().process(operation.id);
  return 'applied';
}

// --- reads ----------------------------------------------------------------------------------------------------

/** A read of the opening message starts the five minute fallback of the wait that follows it. */
async function handleSeen(signal: InstagramDeliverySignal): Promise<InstagramSignalOutcome> {
  const candidates = await prisma.workflowExecution.findMany({
    where: {
      socialAccountId: signal.socialAccountId,
      networkUserId: signal.networkUserId,
      ownerEpoch: signal.ownerEpoch,
      status: WorkflowExecutionStatus.WAITING,
    },
    orderBy: {createdAt: 'desc'},
    take: 20,
    select: {id: true},
  });

  let scheduled = 0;
  for (const {id: executionId} of candidates) {
    const waiting = await prisma.workflowStepExecution.findFirst({
      where: {executionId, status: StepExecutionStatus.WAITING, step: {type: 'WAIT_FOR_EVENT'}},
      include: {step: true},
    });
    if (!waiting) continue;
    const waitEvent = asRecord(waiting.step.config).eventName;

    const opening = await prisma.workflowStepExecution.findFirst({
      where: {executionId, step: {type: 'INSTAGRAM_DM', outgoingTransitions: {some: {toStepId: waiting.stepId}}}},
      orderBy: {createdAt: 'desc'},
    });
    const output = asRecord(opening?.output);
    const operation = typeof output.operationId === 'string'
      ? await prisma.instagramSendOperation.findUnique({where: {id: output.operationId}, select: {sentAt: true}})
      : null;
    const watermark = signal.watermark ? Number(signal.watermark) : NaN;
    const matches = signal.messageId
      ? output.messageId === signal.messageId
      : Number.isFinite(watermark) && !!operation?.sentAt && operation.sentAt.getTime() <= watermark;
    if (!matches) continue;
    if (waitEvent === 'instagram.seen') {
      if (await release(waiting, {eventName: waitEvent, via: 'read', eventKey: signal.eventKey, receivedAt: signal.receivedAt})) scheduled++;
      continue;
    }
    if (waitEvent !== 'instagram.postback') continue;

    await schedule(
      {type: 'instagram-read-fallback', executionId, stepId: waiting.stepId, stepExecutionId: waiting.id},
      READ_FALLBACK_DELAY_MS,
      `ig-read-${waiting.id}`,
    );
    scheduled++;
  }
  return scheduled > 0 ? 'applied' : 'ignored';
}

async function readFallback(job: InstagramWorkflowJob): Promise<void> {
  const waiting = await prisma.workflowStepExecution.findUnique({where: {id: job.stepExecutionId}, include: {execution: true}});
  if (!waiting || waiting.status !== StepExecutionStatus.WAITING || waiting.execution.status === WorkflowExecutionStatus.CANCELLED) return;
  const {execution} = waiting;
  if (!execution.socialAccountId || !execution.networkUserId) return;

  // Content by DM needs an open window: a read alone never opens it.
  const interaction = await prisma.instagramLastInteraction.findUnique({
    where: {socialAccountId_networkUserId: {socialAccountId: execution.socialAccountId, networkUserId: execution.networkUserId}},
    select: {kind: true, lastEventAt: true},
  });
  if (!isMessagingWindowOpen(interaction, new Date())) return;

  const gated = (await nextSteps(waiting.stepId)).some(({condition, toStep}) =>
    (!condition || asRecord(condition).branch === 'event') && toStep.type === 'INSTAGRAM_FOLLOW_GATE');
  if (gated) {
    // Meta only reports follows after a tap, so an unknown status must not hand the link to whoever read the message.
    const scope = await loadInstagramScope(execution);
    if ((await getInstagramStepDeps().followStatus(scope.account, scope.userId)) !== true) return;
  }
  await release(waiting, {eventName: 'instagram.postback', via: 'fallback', receivedAt: new Date().toISOString()});
}

async function followRecheck(job: InstagramWorkflowJob): Promise<void> {
  const gate = await prisma.workflowStepExecution.findUnique({where: {id: job.stepExecutionId}, include: {execution: true, step: true}});
  if (!gate || gate.status !== StepExecutionStatus.WAITING || gate.execution.status === WorkflowExecutionStatus.CANCELLED) return;
  const scope = await loadInstagramScope(gate.execution);
  const status = await getInstagramStepDeps().followStatus(scope.account, scope.userId);
  if (status !== false) {
    await release(gate, {state: 'released', via: 'recheck', followStatus: status});
    return;
  }
  const attempt = job.attempt ?? 1;
  const delay = FOLLOW_RECHECK_DELAYS_MS[attempt];
  if (delay === undefined) {
    // Genuinely not following: say so again instead of leaving the chat silent.
    await resendGatePrompt(gate.executionId, gate.step, gate);
    return;
  }
  await schedule({...job, attempt: attempt + 1}, delay, `ig-recheck-${gate.id}-${attempt + 1}-${Math.floor(Date.now() / delay)}`);
}

export async function processInstagramWorkflowJob(job: InstagramWorkflowJob): Promise<void> {
  if (job.type === 'instagram-read-fallback') return readFallback(job);
  if (job.type === 'instagram-follow-recheck') return followRecheck(job);
  throw new Error(`Unknown Instagram workflow job: ${String((job as {type?: string}).type)}`);
}

/** Applies one persisted signal. Idempotent: a repeat is `duplicate` or `ignored`, never a second effect. */
export async function dispatchInstagramSignal(signal: InstagramDeliverySignal): Promise<InstagramSignalOutcome> {
  return signal.eventName === 'instagram.postback' ? handleTap(signal) : handleSeen(signal);
}

// --- recovery -------------------------------------------------------------------------------------------------

interface SignalRow {
  id: string;
  payload: {signal?: InstagramDeliverySignal};
}

async function recoverDueInstagramSteps(now: Date): Promise<void> {
  const due = await prisma.$queryRaw<Array<{
    id: string; executionId: string; stepId: string; scheduledFor: Date | null;
    wake: 'delay' | 'timeout' | 'send';
  }>>`
    SELECT step."id", step."executionId", step."stepId", step."scheduledFor",
      CASE
        WHEN definition."type" = 'DELAY' THEN 'delay'
        WHEN definition."type" = 'WAIT_FOR_EVENT' THEN 'timeout'
        ELSE 'send'
      END AS wake
    FROM "workflow_step_executions" step
    JOIN "workflow_executions" run ON run."id" = step."executionId" AND run."currentStepId" = step."stepId"
    JOIN "workflow_steps" definition ON definition."id" = step."stepId"
    WHERE run."workflowVersionId" IS NOT NULL AND run."socialAccountId" IS NOT NULL AND run."status" = 'WAITING'
      AND (
        (definition."type" = 'DELAY' AND step."status" = 'COMPLETED' AND (
          step."scheduledFor" <= ${now} OR
          (step."scheduledFor" IS NULL AND step."output"->>'resumeAt' <= ${now.toISOString()})
        ))
        OR (definition."type" = 'WAIT_FOR_EVENT' AND step."status" = 'WAITING' AND step."executeAfter" <= ${now})
        OR (definition."type" IN ('INSTAGRAM_DM', 'INSTAGRAM_FOLLOW_GATE')
          AND step."status" = 'RUNNING' AND step."scheduledFor" <= ${now})
      )
    ORDER BY COALESCE(step."scheduledFor", step."executeAfter", step."createdAt"), step."id"
    LIMIT ${SWEEP_BATCH}
  `;
  for (const step of due) {
    if (step.wake === 'delay') await QueueService.queueWorkflowDelayEnd(step.executionId, step.stepId, step.id, 0);
    else if (step.wake === 'timeout') await QueueService.queueWorkflowTimeout(step.executionId, step.stepId, step.id, 0);
    else if (step.scheduledFor) await queueInstagramSendRecheck(step.executionId, step.stepId, step.id, step.scheduledFor);
  }
}

/**
 * Database recovery for social workflow runs. Redis only wakes the work:
 * runs nobody started get their first step queued, and signals the delivery persisted but nobody applied
 * are applied. A signal that is not ready yet (the tap came before the wait) stays pending for an hour.
 */
export async function sweepInstagramWorkflows(now = new Date()): Promise<{started: number; signals: number}> {
  const unstarted = await prisma.workflowExecution.findMany({
    where: {
      socialAccountId: {not: null},
      status: WorkflowExecutionStatus.RUNNING,
      startedAt: {gt: new Date(now.getTime() - 24 * 60 * 60_000)},
      stepExecutions: {none: {}},
      currentStepId: {not: null},
    },
    select: {id: true, currentStepId: true},
    orderBy: {startedAt: 'asc'},
    take: SWEEP_BATCH,
  });
  for (const run of unstarted) {
    await workflowQueue.add(
      'process-step',
      {executionId: run.id, stepId: run.currentStepId!, type: 'process-step'},
      {jobId: `ig-start-${run.id}`},
    );
  }

  const since = new Date(now.getTime() - SIGNAL_RETRY_WINDOW_MS);
  const rows = await prisma.$queryRaw<SignalRow[]>`
    SELECT "id", "payload" FROM "webhook_events"
    WHERE "kind" = 'DELIVERY' AND "status" = 'PROCESSED' AND "object" = 'instagram'
      AND "createdAt" > ${since}
      AND jsonb_exists("payload", 'signal') AND NOT jsonb_exists("payload", 'signalDispatchedAt')
    ORDER BY "createdAt", "id"
    LIMIT ${SWEEP_BATCH}
  `;
  let signals = 0;
  for (const row of rows) {
    const signal = row.payload.signal;
    if (!signal) continue;
    try {
      if ((await dispatchInstagramSignal(signal)) === 'not-ready') continue;
    } catch (error) {
      signale.error('[INSTAGRAM-WORKFLOW] Signal failed', error instanceof Error ? error.name : 'unknown');
      continue;
    }
    await prisma.$executeRaw`
      UPDATE "webhook_events" SET "payload" = "payload" || ${JSON.stringify({signalDispatchedAt: now.toISOString()})}::jsonb
      WHERE "id" = ${row.id}
    `;
    signals++;
  }
  await recoverDueInstagramSteps(now);
  return {started: unstarted.length, signals};
}
