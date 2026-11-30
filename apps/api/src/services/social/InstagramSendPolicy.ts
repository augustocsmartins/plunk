import {InstagramAdapterError, type InstagramMessageContent} from './InstagramAdapter.js';

/** Hard caps and delays of the Instagram send protection (ported from OpenReply, see the rules below). */
export const PRIVATE_REPLY_HOURLY_CAP = 750; // rate-limiter.ts RATE_LIMIT_MAX
export const HOUR_MS = 60 * 60_000;
export const MAX_SEND_ATTEMPTS = 3; // comment-delivery.ts MAX_COMMENT_SEND_ATTEMPTS
/** Delay after attempt 1 and attempt 2. OpenReply's third (45 min) never produces a fourth attempt. */
export const RETRY_DELAYS_MS = [5 * 60_000, 15 * 60_000] as const;
export const RATE_LIMIT_PAUSE_MS = 15 * 60_000; // META_PAUSE_MS
export const RATE_LIMIT_PAUSE_JITTER_MS = 2 * 60_000; // META_PAUSE_JITTER_MS
export const THREAD_REFUSAL_WINDOW_MS = 10 * 60_000;
export const THREAD_REFUSAL_BURST = 3;
export const ACCOUNT_BLOCK_PAUSE_MS = 30 * 60_000;
export const MAX_HOLD_MS = 24 * HOUR_MS; // MAX_PACED_HOLD_MS
export const MESSAGING_WINDOW_MS = 24 * HOUR_MS;
export const PRIVATE_REPLY_WINDOW_MS = 7 * 24 * HOUR_MS;
export const PRE_CALL_RETRY_MS = RETRY_DELAYS_MS[0];

const MAX_MESSAGE_LENGTH = 1000;
/** Interaction kinds that never open the messaging window (read receipts). */
const NON_OPENING_KINDS = new Set(['seen', 'read', 'messaging_seen']);

export type SendDecision =
  | {action: 'retry'; delayMs: number; pauseRateLimit?: true; textOnly?: true}
  | {action: 'fail'; reason: string; threadRefused?: true; pauseRateLimit?: true}
  | {action: 'uncertain'; reason: string};

/**
 * Only an explicit rejection proves nothing was delivered (OpenReply isConfirmedSendRejection:
 * rate limit, expired token and Meta codes 10/100/200/551, which the adapter maps to the codes below).
 * Meta code 1, 5xx, timeouts, network and invalid responses are uncertain, and so is any error that is
 * not an adapter error (classifySendError wraps those in DeliveryUnconfirmedError).
 */
export function classifySendError(
  error: unknown,
  context: {attempts: number; hasLinks: boolean; textOnly: boolean},
): SendDecision {
  if (!(error instanceof InstagramAdapterError)) return {action: 'uncertain', reason: 'DELIVERY_UNCONFIRMED'};
  const {attempts} = context;

  switch (error.code) {
    case 'RATE_LIMITED': {
      if (attempts >= MAX_SEND_ATTEMPTS) return {action: 'fail', reason: 'RETRIES_EXHAUSTED', pauseRateLimit: true};
      return {action: 'retry', delayMs: RETRY_DELAYS_MS[Math.max(0, attempts - 1)] ?? RETRY_DELAYS_MS[1], pauseRateLimit: true};
    }
    case 'TEMPLATE_REJECTED':
      if (context.hasLinks && !context.textOnly && attempts < MAX_SEND_ATTEMPTS) {
        return {action: 'retry', delayMs: 0, textOnly: true};
      }
      return {action: 'fail', reason: 'TEMPLATE_REJECTED'};
    case 'THREAD_REFUSED':
      return {action: 'fail', reason: 'THREAD_REFUSED', threadRefused: true};
    case 'REQUEST_REJECTED':
    case 'TOKEN_REJECTED':
    case 'WINDOW_EXPIRED':
    case 'PRIVATE_REPLY_NOT_ELIGIBLE':
    case 'IDENTITY_MISMATCH':
      return {action: 'fail', reason: error.code};
    default:
      return {action: 'uncertain', reason: 'DELIVERY_UNCONFIRMED'};
  }
}

/** A read receipt alone never opens the window. */
export function isMessagingWindowOpen(
  interaction: {kind: string; lastEventAt: Date} | null,
  now: Date,
): boolean {
  if (!interaction || NON_OPENING_KINDS.has(interaction.kind.toLowerCase())) return false;
  return now.getTime() - interaction.lastEventAt.getTime() < MESSAGING_WINDOW_MS;
}

/** Minimum gap between private replies of one account, from the optional hourly pacing (0 = off). */
export function privateReplyIntervalMs(perHour: number | undefined): number {
  if (perHour === undefined || !Number.isFinite(perHour) || perHour <= 0) return 0;
  return Math.ceil(HOUR_MS / Math.min(perHour, PRIVATE_REPLY_HOURLY_CAP));
}

/** Links go into the text when Meta refuses the template; null when the result would be too long. */
export function textOnlyContent(content: Pick<InstagramMessageContent, 'text' | 'links'>): {text: string} | null {
  const text = [content.text, ...(content.links ?? []).map(({label, url}) => `${label}: ${url}`)].join('\n');
  return text.length <= MAX_MESSAGE_LENGTH ? {text} : null;
}
