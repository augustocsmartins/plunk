/**
 * Background Job: Card Verification Sweep
 *
 * Card verification is only a control if it always reaches a verdict. Several things can
 * strand a workspace short of one: the worker being down when the job is enqueued, Redis losing
 * it, the job exhausting its retries during a Stripe outage, or a verdict that needed a human
 * and never got one. In every case the workspace stays enabled and sending, which is precisely
 * the state the verification exists to prevent — and nothing else in the system notices,
 * because the status column is otherwise only ever written.
 *
 * This sweep is what makes the mechanism fail loudly instead of silently. It retries what can
 * be retried and escalates the rest.
 *
 * It deliberately does NOT disable stale workspaces on its own. Everything it sees is equally
 * consistent with a Stripe or Redis outage, so auto-disabling would take out paying customers
 * during exactly the incidents that produce the backlog. Recovery is automatic; judgment is
 * escalated.
 *
 * It also tidies up after customers who never fix their card. A failed verification pauses
 * sending but keeps the subscription, so the customer can recover in the billing portal; past
 * the grace period the subscription is cancelled rather than left open indefinitely.
 */

import type {CardVerificationSweepJobData} from '@plunk/types';
import {type Job, Worker} from 'bullmq';
import signale from 'signale';

import {STRIPE_ENABLED} from '../app/constants.js';
import {stripe} from '../app/stripe.js';
import {prisma} from '../database/prisma.js';
import {CardVerificationService} from '../services/CardVerificationService.js';
import {NtfyService} from '../services/NtfyService.js';
import {cardVerificationSweepQueue, QueueService} from '../services/QueueService.js';

/**
 * How long a workspace may sit without a verdict before the sweep intervenes. Comfortably past
 * the verification job's own retry budget (4 attempts over ~70s), so a job still working
 * through its backoff is never double-enqueued.
 */
const STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * Retries spent before a workspace is escalated instead. Bounded because some causes never
 * resolve on their own — a customer with no default payment method would otherwise be retried
 * forever, and resetting the clock each time means it would never age into escalation either.
 */
const MAX_RETRIES = 5;

/** Bounded so one sweep cannot fan out into hundreds of Stripe calls. */
const BATCH_SIZE = 100;

/** How long a workspace may stay paused for its card before its subscription is cancelled. */
const ABANDON_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

async function processSweep(
  _job: Job<CardVerificationSweepJobData>,
): Promise<{retried: number; escalated: number; cancelled: number}> {
  if (!STRIPE_ENABLED || !stripe) {
    return {retried: 0, escalated: 0, cancelled: 0};
  }

  const now = Date.now();
  const cancelled = await cancelAbandoned(now);

  const stale = await prisma.workspace.findMany({
    where: {
      // PENDING covers the stalled paths; an unpaused REQUIRES_ACTION is one this sweep parked
      // earlier. A REQUIRES_ACTION verdict from the job pauses sending and waits on the
      // customer, so it is not stale. NULL is excluded on purpose — that is how every workspace
      // predating this feature looks, and they must not be swept.
      OR: [{cardVerification: 'PENDING'}, {cardVerification: 'REQUIRES_ACTION', disabled: false}],
      cardVerificationAt: {lt: new Date(now - STALE_AFTER_MS)},
      // Past the retry budget means escalation already fired. The workspace stays visible in
      // this state for a support query, but must not alert on every sweep forever.
      cardVerificationAttempts: {lte: MAX_RETRIES},
    },
    select: {
      id: true,
      name: true,
      customer: true,
      cardVerification: true,
      cardVerificationAt: true,
      cardVerificationSession: true,
      cardVerificationPaymentMethod: true,
      cardVerificationAttempts: true,
      subscription: true,
    },
    orderBy: {cardVerificationAt: 'asc'},
    take: BATCH_SIZE,
  });

  if (stale.length === 0) {
    return {retried: 0, escalated: 0, cancelled};
  }

  signale.warn(`[CARD-VERIFICATION-SWEEP] ${stale.length} workspace(s) without a verification verdict`);

  let retried = 0;
  let escalated = 0;

  for (const workspace of stale) {
    const stalledForMs = now - (workspace.cardVerificationAt?.getTime() ?? now);

    // REQUIRES_ACTION already carries an issuer verdict — an SCA challenge, a soft decline, or
    // a payment method we cannot test. Re-charging resolves none of those, so it only escalates.
    const retryable =
      workspace.cardVerification === 'PENDING' &&
      workspace.customer &&
      workspace.cardVerificationSession &&
      workspace.cardVerificationAttempts < MAX_RETRIES;

    if (retryable) {
      const requeued = await requeueVerification(
        workspace.id,
        workspace.customer as string,
        workspace.subscription,
        workspace.cardVerificationSession as string,
        workspace.cardVerificationPaymentMethod,
        workspace.cardVerificationAttempts,
      );

      if (requeued) {
        retried += 1;
        continue;
      }
    }

    await NtfyService.notifyCardVerificationStalled(
      workspace.name,
      workspace.id,
      workspace.cardVerification ?? 'UNKNOWN',
      Math.round(stalledForMs / 60000),
      workspace.cardVerificationAttempts >= MAX_RETRIES,
    );

    // Park it past the retry budget so this alert fires once rather than every sweep. The row
    // keeps the state, so `cardVerification = 'REQUIRES_ACTION'` remains the support query.
    await prisma.workspace.update({
      where: {id: workspace.id},
      data: {
        cardVerification: 'REQUIRES_ACTION',
        cardVerificationAttempts: MAX_RETRIES + 1,
        cardVerificationAt: new Date(),
      },
    });

    escalated += 1;
  }

  signale.info(`[CARD-VERIFICATION-SWEEP] Retried ${retried}, escalated ${escalated}, cancelled ${cancelled}`);

  return {retried, escalated, cancelled};
}

/**
 * Cancel subscriptions on workspaces that have stayed paused for their card past the grace
 * period. Clearing `subscription` takes the workspace out of this query on the next run.
 */
async function cancelAbandoned(now: number): Promise<number> {
  const abandoned = await prisma.workspace.findMany({
    where: {
      cardVerification: {in: ['FAILED', 'REQUIRES_ACTION']},
      cardVerificationAt: {lt: new Date(now - ABANDON_AFTER_MS)},
      disabled: true,
      disabledReason: {in: ['CARD_VERIFICATION_FAILED', 'CARD_VERIFICATION_REQUIRED']},
      subscription: {not: null},
    },
    select: {id: true, subscription: true},
    take: BATCH_SIZE,
  });

  for (const workspace of abandoned) {
    await CardVerificationService.cancelAbandonedSubscription(workspace.subscription as string, workspace.id);
  }

  return abandoned.length;
}

/**
 * Re-enqueue verification under the original attempt key.
 *
 * An activation attempt re-reads its checkout session rather than reconstructing it, so the
 * retry carries the same currency and promo code the customer actually saw; a card-change
 * attempt takes its currency from the subscription. Critically, both reuse the same attempt
 * key, which is what the Stripe idempotency key is derived from — a retry with a fresh key
 * could charge a second time in the very case this sweep exists for, where the charge
 * succeeded but we failed to record it.
 */
async function requeueVerification(
  workspaceId: string,
  customerId: string,
  subscriptionId: string | null,
  attemptKey: string,
  paymentMethodId: string | null,
  attemptsSoFar: number,
): Promise<boolean> {
  if (!stripe) {
    return false;
  }

  try {
    let currency: string;
    let promoCode: string | undefined;

    if (attemptKey.startsWith('cs_')) {
      const session = await stripe.checkout.sessions.retrieve(attemptKey);
      const promoField = session.custom_fields?.find(field => field.key === 'promo_code');
      currency = session.currency ?? 'eur';
      promoCode = promoField?.text?.value?.trim().toUpperCase();
    } else if (subscriptionId) {
      currency = (await stripe.subscriptions.retrieve(subscriptionId)).currency;
    } else {
      // A card-change attempt on a workspace whose subscription has since gone has nothing
      // left to verify; escalating it is the right outcome.
      return false;
    }

    await QueueService.queueCardVerification(
      {
        workspaceId,
        customerId,
        currency,
        attemptKey,
        ...(paymentMethodId && {paymentMethodId}),
        ...(promoCode && {promoCode}),
      },
      // The original job id is still in Redis for completed/failed jobs, which would make a
      // plain re-add a silent no-op. Keyed by attempt rather than by clock time so two sweeps
      // racing cannot enqueue the same retry twice. Stripe-side idempotency remains the
      // guarantee against a double charge.
      `card-verification-sweep-${attemptKey}-${attemptsSoFar}`,
    );

    // Spend the attempt and reset the clock, giving this try room to finish before the next
    // sweep considers the workspace stale again.
    await prisma.workspace.update({
      where: {id: workspaceId},
      data: {cardVerificationAttempts: attemptsSoFar + 1, cardVerificationAt: new Date()},
    });

    signale.info(`[CARD-VERIFICATION-SWEEP] Re-queued verification for workspace ${workspaceId}`);
    return true;
  } catch (error) {
    signale.error(`[CARD-VERIFICATION-SWEEP] Failed to re-queue verification for workspace ${workspaceId}:`, error);
    return false;
  }
}

export function createCardVerificationSweepWorker(): Worker<CardVerificationSweepJobData> {
  const worker = new Worker<CardVerificationSweepJobData>(cardVerificationSweepQueue.name, processSweep, {
    connection: cardVerificationSweepQueue.opts.connection,
    concurrency: 1, // One sweep at a time, so two runs cannot re-queue the same workspace
  });

  worker.on('completed', job => {
    signale.success(`[CARD-VERIFICATION-SWEEP] Job ${job.id} completed:`, job.returnvalue);
  });

  worker.on('failed', (job, error) => {
    signale.error(`[CARD-VERIFICATION-SWEEP] Job ${job?.id} failed:`, error);
  });

  worker.on('error', error => {
    signale.error('[CARD-VERIFICATION-SWEEP] Worker error:', error);
  });

  return worker;
}
