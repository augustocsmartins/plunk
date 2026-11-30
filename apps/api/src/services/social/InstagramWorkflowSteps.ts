import {createHash} from 'node:crypto';

import type {InstagramSendOperation, SocialAccount, WorkflowExecution, WorkflowStep, WorkflowStepExecution} from '@plunk/db';
import {StepExecutionStatus, WorkflowExecutionStatus} from '@plunk/db';
import {InstagramWorkflowSchemas} from '@plunk/shared';
import type {InstagramFollowStatus} from '@plunk/types';
import {toPrismaJson} from '@plunk/types';
import signale from 'signale';

import {loadInstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {QueueService, workflowQueue} from '../QueueService.js';
import {WorkflowExecutionService} from '../WorkflowExecutionService.js';

import {instagramAdapterForAccount, type InstagramMessageContent} from './InstagramAdapter.js';
import {
  buildInstagramTrackedUrl,
  listInstagramTrackedLinks,
  renderInstagramMessageWithTracking,
} from './InstagramTrackedLinkService.js';
import {
  enqueueInstagramSend,
  type EnqueueInstagramSendInput,
  INSTAGRAM_SEND_TERMINAL_STATUSES,
  instagramPrivateReplyKey,
  processInstagramSend,
} from './InstagramSendService.js';
import {decryptSocialToken} from './socialTokenCrypto.js';

type StepResult = Record<string, unknown>;

/** Waits between the follow rechecks of a gate button tap, counted from the previous check (OpenReply). */
export const FOLLOW_RECHECK_DELAYS_MS = [20_000, 40_000] as const;
export const READ_FALLBACK_DELAY_MS = 5 * 60_000;
const SEND_RECHECK_MIN_MS = 30_000;

export interface InstagramStepDeps {
  /** Attempts one persisted send. The only caller of Meta is `processInstagramSend` (task 7). */
  process(operationId: string): Promise<unknown>;
  followStatus(account: SocialAccount, recipientId: string): Promise<InstagramFollowStatus>;
}

const defaultDeps: InstagramStepDeps = {
  process: operationId => processInstagramSend(operationId),
  async followStatus(account, recipientId) {
    const config = loadInstagramConfig();
    if (!config || !account.accessToken) return 'unknown';
    try {
      const token = decryptSocialToken(account.accessToken, config.tokenEncryptionKey);
      const adapter = instagramAdapterForAccount(config, account);
      return adapter ? await adapter.getUserFollowStatus(token, recipientId) : 'unknown';
    } catch {
      return 'unknown';
    }
  },
};
let deps: InstagramStepDeps = defaultDeps;

export function setInstagramStepDeps(next: Partial<InstagramStepDeps>): void {
  deps = {...deps, ...next};
}
export function resetInstagramStepDeps(): void {
  deps = defaultDeps;
}
export function getInstagramStepDeps(): InstagramStepDeps {
  return deps;
}

// --- button payloads ------------------------------------------------------------------------------------------

const BUTTON_PREFIX = 'igwf';

/** The payload names the run and the step that owns the button, so a tap resolves without any lookup by text. */
export function instagramButtonPayload(executionId: string, stepId: string): string {
  return `${BUTTON_PREFIX}:${executionId}:${stepId}`;
}

export function parseInstagramButtonPayload(payload: string | undefined): {executionId: string; stepId: string} | null {
  const match = /^igwf:([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(payload ?? '');
  return match ? {executionId: match[1]!, stepId: match[2]!} : null;
}

// --- context --------------------------------------------------------------------------------------------------

export interface InstagramRunContext {
  source?: 'COMMENT' | 'DM' | 'STORY_REPLY';
  allowAutomatedDm?: boolean;
  commentId?: string;
  occurredAt?: string;
  matchedKeyword?: string;
  publicReplyAlreadySeen?: boolean;
}

export function readInstagramContext(execution: Pick<WorkflowExecution, 'context'>): InstagramRunContext {
  const context = execution.context;
  const value = context && typeof context === 'object' && !Array.isArray(context) ? (context as {instagram?: unknown}).instagram : null;
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as InstagramRunContext) : {};
}

interface RunScope {
  execution: WorkflowExecution;
  workspaceId: string;
  account: SocialAccount;
  userId: string;
  ig: InstagramRunContext;
}

async function loadScope(execution: WorkflowExecution): Promise<RunScope> {
  if (!execution.socialAccountId || !execution.networkUserId) {
    throw new Error(`Workflow execution ${execution.id} has no Instagram identity`);
  }
  const [workflow, account] = await Promise.all([
    prisma.workflow.findUniqueOrThrow({where: {id: execution.workflowId}, select: {workspaceId: true}}),
    prisma.socialAccount.findUniqueOrThrow({where: {id: execution.socialAccountId}}),
  ]);
  return {execution, workspaceId: workflow.workspaceId, account, userId: execution.networkUserId, ig: readInstagramContext(execution)};
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

// --- sending --------------------------------------------------------------------------------------------------

export type Delivery =
  | {state: 'sent'; operation: InstagramSendOperation}
  | {state: 'pending'; operation: InstagramSendOperation}
  | {state: 'failed'; reason: string; operation?: InstagramSendOperation};

type SendInput = Pick<EnqueueInstagramSendInput, 'kind' | 'idempotencyKey' | 'content' | 'message' | 'commentId' | 'commentAt' | 'recipientId'>;

function settle(operation: InstagramSendOperation): Delivery {
  if (operation.status === 'SENT') return {state: 'sent', operation};
  if ((INSTAGRAM_SEND_TERMINAL_STATUSES as readonly string[]).includes(operation.status)) {
    return {state: 'failed', reason: operation.reason ?? operation.status, operation};
  }
  return {state: 'pending', operation};
}

/** Enqueue (idempotent by key), attempt once through the protected send path, and report what is persisted. */
export async function deliverInstagramSend(scope: RunScope, input: SendInput): Promise<Delivery> {
  const queued = await enqueueInstagramSend({
    ...input,
    workspaceId: scope.workspaceId,
    socialAccountId: scope.account.id,
    ownerEpoch: scope.execution.ownerEpoch ?? 0,
    workflowId: scope.execution.workflowId,
    workflowExecutionId: scope.execution.id,
  });
  if (queued.status === 'not-owner') return {state: 'failed', reason: 'NOT_OWNER'};

  let operation = queued.operation;
  if (operation.status === 'SCHEDULED') {
    await deps.process(operation.id);
    operation = (await prisma.instagramSendOperation.findUnique({where: {id: operation.id}})) ?? operation;
  }
  return settle(operation);
}

async function ensureDmLog(scope: RunScope): Promise<void> {
  const {commentId} = scope.ig;
  if (scope.ig.source !== 'COMMENT' || !commentId) return;
  await prisma.dmLog.createMany({
    data: [{
      workspaceId: scope.workspaceId,
      workflowId: scope.execution.workflowId,
      socialAccountId: scope.account.id,
      commenterId: scope.userId,
      commenterName: scope.execution.networkUsername,
      commentText: '',
      commentId,
      matchedKeyword: scope.ig.matchedKeyword ?? null,
    }],
    skipDuplicates: true,
  });
}

/** Renders `{username}` and `{link}` from the published version, rewriting the buttons to tracked links. */
async function renderContent(
  scope: RunScope,
  step: WorkflowStep,
  config: {text: string; links?: Array<{label: string; url: string}>},
  button?: {label: string; payload: string},
): Promise<InstagramMessageContent> {
  const {execution} = scope;
  const tracked = config.links?.length && step.workflowVersionId
    ? await listInstagramTrackedLinks(prisma, {
        workspaceId: scope.workspaceId,
        workflowId: execution.workflowId,
        workflowVersionId: step.workflowVersionId,
        socialAccountId: scope.account.id,
      })
    : [];
  const primary = tracked[0];
  let text = renderInstagramMessageWithTracking({
    message: config.text,
    username: execution.networkUsername,
    primaryLink: primary,
    recipientId: scope.userId,
  });
  if (!primary && config.links?.[0]) text = text.replace(/\{link\}/gi, config.links[0].url);

  const links = config.links?.map(({label, url}, index) => {
    const row = tracked.find(item => item.label === label && item.destinationUrl === safeHref(url)) ?? tracked[index];
    return {label, url: row ? buildInstagramTrackedUrl(row.slug, scope.userId) : url};
  });
  return {text, ...(links?.length ? {links} : {}), ...(button ? {button} : {})};
}

function safeHref(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

// --- step bookkeeping -----------------------------------------------------------------------------------------

/** The step execution that precedes this step in the graph, with its output. */
async function previousStep(execution: WorkflowExecution, step: WorkflowStep) {
  return prisma.workflowStepExecution.findFirst({
    where: {executionId: execution.id, step: {outgoingTransitions: {some: {toStepId: step.id}}}},
    orderBy: {createdAt: 'desc'},
    include: {step: true},
  });
}

/** Whether a message to this person already left in this run, so the comment's private reply is used up. */
async function hasMessaged(execution: WorkflowExecution): Promise<boolean> {
  const done = await prisma.workflowStepExecution.findMany({
    where: {executionId: execution.id, status: StepExecutionStatus.COMPLETED, step: {type: {in: ['INSTAGRAM_DM', 'INSTAGRAM_FOLLOW_GATE']}}},
    select: {output: true},
  });
  return done.some(item => asRecord(item.output).operationId !== undefined);
}

const skipped = (reason: string): StepResult => ({skipped: true, reason});

/** Complete the step and the run without error: a refused or unconfirmed send ends the conversation. */
async function endRun(execution: WorkflowExecution, stepExecution: WorkflowStepExecution, reason: string, extra: StepResult = {}): Promise<StepResult> {
  await prisma.workflowStepExecution.update({
    where: {id: stepExecution.id},
    data: {status: StepExecutionStatus.COMPLETED, completedAt: new Date(), output: toPrismaJson({sent: false, reason, ...extra})},
  });
  await prisma.workflowExecution.updateMany({
    where: {id: execution.id, status: {not: WorkflowExecutionStatus.CANCELLED}},
    data: {status: WorkflowExecutionStatus.COMPLETED, completedAt: new Date(), currentStepId: null, exitReason: reason},
  });
  return {parked: true};
}

export function queueInstagramSendRecheck(executionId: string, stepId: string, stepExecutionId: string, at: Date) {
  return workflowQueue.add(
    'process-step',
    {executionId, stepId, type: 'process-step', stepExecutionId},
    {delay: Math.max(0, at.getTime() - Date.now()), jobId: `ig-step-${stepExecutionId}-${at.getTime()}`},
  );
}

/** The send is still held or retrying: persist when to run this same step again. */
async function parkForSend(execution: WorkflowExecution, step: WorkflowStep, stepExecution: WorkflowStepExecution, operation: InstagramSendOperation): Promise<StepResult> {
  const resumeAt = new Date(Math.max(Date.now() + SEND_RECHECK_MIN_MS, operation.scheduledFor.getTime()));
  const output = {pending: true, operationId: operation.id, reason: operation.reason};
  await prisma.$transaction([
    prisma.workflowStepExecution.update({where: {id: stepExecution.id}, data: {scheduledFor: resumeAt, output}}),
    prisma.workflowExecution.updateMany({
      where: {id: execution.id, status: {not: WorkflowExecutionStatus.CANCELLED}},
      data: {status: WorkflowExecutionStatus.WAITING},
    }),
  ]);
  await queueInstagramSendRecheck(execution.id, step.id, stepExecution.id, resumeAt);
  return {...output, parked: true};
}

const sentOutput = (operation: InstagramSendOperation, extra: StepResult = {}): StepResult => ({
  sent: true,
  operationId: operation.id,
  ...(operation.providerMessageId ? {messageId: operation.providerMessageId} : {}),
  ...extra,
});

/** A message to the person: the comment's private reply when it is the first one, otherwise a DM by IGSID. */
async function sendMessage(scope: RunScope, key: string, content: InstagramMessageContent): Promise<Delivery> {
  const {ig, execution} = scope;
  if (ig.source === 'COMMENT' && ig.commentId && !(await hasMessaged(execution))) {
    await ensureDmLog(scope);
    return deliverInstagramSend(scope, {
      kind: 'PRIVATE_REPLY',
      idempotencyKey: instagramPrivateReplyKey(scope.account.platformUserId, ig.commentId),
      commentId: ig.commentId,
      recipientId: scope.userId,
      commentAt: ig.occurredAt ? new Date(ig.occurredAt) : undefined,
      content,
    });
  }
  return deliverInstagramSend(scope, {kind: 'DM', idempotencyKey: key, recipientId: scope.userId, content});
}

// --- steps ----------------------------------------------------------------------------------------------------

function pickVariation(executionId: string, stepId: string, count: number): number {
  return createHash('sha256').update(`${executionId}:${stepId}`).digest().readUInt32BE(0) % count;
}

async function runPublicReply(step: WorkflowStep, scope: RunScope): Promise<StepResult> {
  const {ig, execution} = scope;
  if (ig.source !== 'COMMENT' || !ig.commentId) return skipped('NOT_A_COMMENT');
  if (ig.publicReplyAlreadySeen) return skipped('PUBLIC_REPLY_ALREADY_SEEN');
  const config = InstagramWorkflowSchemas.publicReply.parse(step.config);
  // One variation per run, fixed by the run and step so a retry never changes the wording.
  const variation = config.variations[pickVariation(execution.id, step.id, config.variations.length)]!;
  const message = variation.replace(/\{username\}/gi, () => execution.networkUsername ?? 'there');
  await ensureDmLog(scope);
  const result = await deliverInstagramSend(scope, {
    kind: 'PUBLIC_REPLY',
    idempotencyKey: `public-reply:${execution.id}:${step.id}`,
    commentId: ig.commentId,
    message,
  });
  // The reply never gates the conversation: whatever happened to it, the graph moves on.
  return {publicReply: result.state, ...(result.state === 'failed' ? {reason: result.reason} : {}), ...(result.operation ? {operationId: result.operation.id} : {})};
}

async function runDm(step: WorkflowStep, scope: RunScope, stepExecution: WorkflowStepExecution): Promise<StepResult> {
  const {ig, execution} = scope;
  if (ig.allowAutomatedDm === false) return skipped('DM_HANDLED_BY_ANOTHER_WORKFLOW');
  const config = InstagramWorkflowSchemas.dm.parse(step.config);
  if (config.button && ig.source !== 'COMMENT') return skipped('OPENING_ONLY_FOR_COMMENTS');

  const previous = await previousStep(execution, step);
  const followUp = previous?.step.type === 'DELAY';
  const buttonPayload = config.button ? instagramButtonPayload(execution.id, step.id) : undefined;
  const content = await renderContent(scope, step, config, config.button && buttonPayload ? {label: config.button.label, payload: buttonPayload} : undefined);
  const key = followUp
    ? `followup:${execution.workflowId}:${scope.account.id}:${scope.userId}`
    : `dm:${execution.id}:${step.id}`;

  const delivery = await sendMessage(scope, key, content);
  if (delivery.state === 'pending') return parkForSend(execution, step, stepExecution, delivery.operation);
  if (delivery.state === 'failed') return endRun(execution, stepExecution, delivery.reason, delivery.operation ? {operationId: delivery.operation.id} : {});
  return sentOutput(delivery.operation, buttonPayload ? {buttonPayload} : {});
}

async function runGate(step: WorkflowStep, scope: RunScope, stepExecution: WorkflowStepExecution): Promise<StepResult> {
  const {ig, execution} = scope;
  if (ig.allowAutomatedDm === false) return skipped('DM_HANDLED_BY_ANOTHER_WORKFLOW');
  const config = InstagramWorkflowSchemas.followGate.parse(step.config);
  const previous = await previousStep(execution, step);
  const via = previous?.step.type === 'WAIT_FOR_EVENT' ? asRecord(previous.output).via ?? 'tap' : 'direct';

  const status = await deps.followStatus(scope.account, scope.userId);
  if (via === 'fallback') {
    // A read is not a claim to follow: only a confirmed follow releases the content.
    if (status !== true) return endRun(execution, stepExecution, 'FOLLOW_NOT_CONFIRMED');
    return {followStatus: status, via};
  }
  // A tap on the opening button releases unless it is known that the person does not follow. Without an
  // opening, only a confirmed follower skips the prompt.
  if (via === 'tap' ? status !== false : status === true) return {followStatus: status, via};

  const delivery = await sendMessage(scope, `gate-prompt:${execution.id}:${step.id}:0`, {
    text: config.text,
    button: {label: config.button.label, payload: instagramButtonPayload(execution.id, step.id)},
  });
  if (delivery.state === 'pending') return parkForSend(execution, step, stepExecution, delivery.operation);
  if (delivery.state === 'failed') return endRun(execution, stepExecution, delivery.reason, delivery.operation ? {operationId: delivery.operation.id} : {});

  await prisma.workflowStepExecution.update({
    where: {id: stepExecution.id},
    data: {status: StepExecutionStatus.WAITING, output: toPrismaJson(sentOutput(delivery.operation, {state: 'prompted', prompts: 1, followStatus: status}))},
  });
  await prisma.workflowExecution.updateMany({
    where: {id: execution.id, status: {not: WorkflowExecutionStatus.CANCELLED}},
    data: {status: WorkflowExecutionStatus.WAITING},
  });
  return {state: 'prompted'};
}

/** Sends the prompt again after the last failed recheck. */
export async function resendGatePrompt(executionId: string, step: WorkflowStep, stepExecution: WorkflowStepExecution): Promise<void> {
  const execution = await prisma.workflowExecution.findUnique({where: {id: executionId}});
  if (!execution || execution.status === WorkflowExecutionStatus.CANCELLED) return;
  const scope = await loadScope(execution);
  const config = InstagramWorkflowSchemas.followGate.parse(step.config);
  const output = asRecord(stepExecution.output);
  const prompts = typeof output.prompts === 'number' ? output.prompts : 1;
  const delivery = await sendMessage(scope, `gate-prompt:${execution.id}:${step.id}:${prompts}`, {
    text: config.text,
    button: {label: config.button.label, payload: instagramButtonPayload(execution.id, step.id)},
  });
  if (delivery.state === 'failed') {
    await endRun(execution, stepExecution, delivery.reason);
    return;
  }
  await prisma.workflowStepExecution.updateMany({
    where: {id: stepExecution.id, status: StepExecutionStatus.WAITING},
    data: {output: toPrismaJson({...output, prompts: prompts + 1})},
  });
}

async function runWait(step: WorkflowStep, scope: RunScope, stepExecution: WorkflowStepExecution): Promise<StepResult> {
  const {execution, ig} = scope;
  const config = InstagramWorkflowSchemas.waitForEvent.parse(step.config);
  const previous = await previousStep(execution, step);
  const output = asRecord(previous?.output);
  if (ig.allowAutomatedDm === false) return {...skipped('DM_HANDLED_BY_ANOTHER_WORKFLOW'), branch: 'event'};
  // Only a message that carries a button, or one already sent, can be answered.
  if (output.skipped === true || (config.eventName === 'instagram.postback'
    ? typeof output.buttonPayload !== 'string' : typeof output.messageId !== 'string')) {
    return {...skipped('NOTHING_TO_WAIT_FOR'), branch: 'event'};
  }

  const timeoutDate = config.timeout ? new Date(Date.now() + config.timeout * 1000) : null;
  await prisma.workflowStepExecution.update({
    where: {id: stepExecution.id},
    data: {status: StepExecutionStatus.WAITING, executeAfter: timeoutDate},
  });
  await prisma.workflowExecution.updateMany({
    where: {id: execution.id, status: {not: WorkflowExecutionStatus.CANCELLED}},
    data: {status: WorkflowExecutionStatus.WAITING},
  });
  if (config.timeout && config.timeout > 0) {
    await QueueService.queueWorkflowTimeout(execution.id, step.id, stepExecution.id, config.timeout * 1000);
  }
  return {eventName: config.eventName, waitingUntil: timeoutDate?.toISOString() ?? 'indefinite'};
}

async function runDelay(step: WorkflowStep, scope: RunScope, stepExecution: WorkflowStepExecution): Promise<StepResult> {
  const {execution, ig} = scope;
  const config = InstagramWorkflowSchemas.followUpDelay.parse(step.config);
  // A run that sends nothing has nothing to follow up: pass straight through.
  const delayMs = ig.allowAutomatedDm === false ? 0 : config.amount * 60_000;
  const resumeAt = new Date(Date.now() + delayMs);
  const output = {delayAmount: config.amount, delayUnit: config.unit, resumeAt: resumeAt.toISOString()};
  await prisma.$transaction([
    prisma.workflowStepExecution.update({
      where: {id: stepExecution.id},
      data: {status: StepExecutionStatus.COMPLETED, completedAt: new Date(), scheduledFor: resumeAt, output},
    }),
    prisma.workflowExecution.updateMany({
      where: {id: execution.id, status: {not: WorkflowExecutionStatus.CANCELLED}},
      data: {status: WorkflowExecutionStatus.WAITING},
    }),
  ]);
  await QueueService.queueWorkflowDelayEnd(execution.id, step.id, stepExecution.id, delayMs);
  return {...output, queued: true, parked: true};
}

/** Runs the Instagram, WAIT_FOR_EVENT and DELAY steps of a run without a contact. */
export async function runInstagramStep(
  step: WorkflowStep,
  execution: WorkflowExecution,
  stepExecution: WorkflowStepExecution,
): Promise<StepResult> {
  const scope = await loadScope(execution);
  switch (step.type) {
    case 'INSTAGRAM_PUBLIC_REPLY':
      return runPublicReply(step, scope);
    case 'INSTAGRAM_DM':
      return runDm(step, scope, stepExecution);
    case 'INSTAGRAM_FOLLOW_GATE':
      return runGate(step, scope, stepExecution);
    case 'WAIT_FOR_EVENT':
      return runWait(step, scope, stepExecution);
    case 'DELAY':
      return runDelay(step, scope, stepExecution);
    default:
      throw new Error(`Step type ${step.type} cannot run without a contact`);
  }
}

let registered = false;
/** Once per process, before the workflow worker starts taking jobs. */
export function registerInstagramWorkflowSteps(): void {
  if (registered && WorkflowExecutionService.contactlessStepRunner === runInstagramStep) return;
  WorkflowExecutionService.contactlessStepRunner = runInstagramStep;
  registered = true;
  signale.info('[WORKFLOW] Instagram steps registered');
}

export {loadScope as loadInstagramScope, renderContent as renderInstagramContent, sendMessage as sendInstagramMessage};
export type {RunScope as InstagramRunScope};
