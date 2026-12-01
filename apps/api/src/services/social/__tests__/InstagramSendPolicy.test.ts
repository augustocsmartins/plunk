import {describe, expect, it} from 'vitest';

import {InstagramAdapterError, type InstagramAdapterErrorCode} from '../InstagramAdapter.js';
import {
  classifySendError,
  isMessagingWindowOpen,
  MAX_SEND_ATTEMPTS,
  MESSAGING_WINDOW_MS,
  PRIVATE_REPLY_WINDOW_MS,
  privateReplyIntervalMs,
  RETRY_DELAYS_MS,
  textOnlyContent,
} from '../InstagramSendPolicy.js';

const ctx = (attempts: number, extra: Partial<Parameters<typeof classifySendError>[1]> = {}) => ({
  attempts,
  hasLinks: false,
  textOnly: false,
  ...extra,
});
const err = (code: InstagramAdapterErrorCode, meta?: number) => new InstagramAdapterError(code, meta);

describe('classifySendError (OpenReply isConfirmedSendRejection / classifySendError)', () => {
  it.each(['DELIVERY_UNCONFIRMED', 'TIMEOUT', 'NETWORK_ERROR', 'INVALID_RESPONSE', 'UPSTREAM_UNAVAILABLE'] as const)(
    '%s is uncertain and never retried',
    code => {
      expect(classifySendError(err(code), ctx(1))).toMatchObject({action: 'uncertain'});
    },
  );

  it('treats anything that is not an adapter error as uncertain', () => {
    expect(classifySendError(new Error('boom'), ctx(1))).toMatchObject({action: 'uncertain'});
    expect(classifySendError('x', ctx(1))).toMatchObject({action: 'uncertain'});
    expect(classifySendError(Object.assign(new Error('Meta 1'), {code: 1}), ctx(1))).toMatchObject({
      action: 'uncertain',
    });
  });

  it.each([
    'REQUEST_REJECTED',
    'TOKEN_REJECTED',
    'WINDOW_EXPIRED',
    'PRIVATE_REPLY_NOT_ELIGIBLE',
    'IDENTITY_MISMATCH',
  ] as const)('%s is a terminal confirmed rejection', code => {
    expect(classifySendError(err(code), ctx(1))).toEqual({action: 'fail', reason: code});
  });

  it('flags thread refusals so the account block can be evaluated', () => {
    expect(classifySendError(err('THREAD_REFUSED'), ctx(1))).toEqual({
      action: 'fail',
      reason: 'THREAD_REFUSED',
      threadRefused: true,
    });
  });

  it('retries a rate limit after 5 then 15 minutes with a pause, and stops at three attempts', () => {
    expect(RETRY_DELAYS_MS).toEqual([5 * 60_000, 15 * 60_000]);
    expect(MAX_SEND_ATTEMPTS).toBe(3);
    expect(classifySendError(err('RATE_LIMITED', 4), ctx(1))).toMatchObject({
      action: 'retry',
      delayMs: 5 * 60_000,
      pauseRateLimit: true,
    });
    expect(classifySendError(err('RATE_LIMITED'), ctx(2))).toMatchObject({action: 'retry', delayMs: 15 * 60_000});
    expect(classifySendError(err('RATE_LIMITED'), ctx(3))).toMatchObject({
      action: 'fail',
      reason: 'RETRIES_EXHAUSTED',
      pauseRateLimit: true,
    });
  });

  it('falls back to text only for a rejected links template, once', () => {
    expect(classifySendError(err('TEMPLATE_REJECTED'), ctx(1, {hasLinks: true}))).toEqual({
      action: 'retry',
      delayMs: 0,
      textOnly: true,
    });
    expect(classifySendError(err('TEMPLATE_REJECTED'), ctx(2, {hasLinks: true, textOnly: true}))).toEqual({
      action: 'fail',
      reason: 'TEMPLATE_REJECTED',
    });
    expect(classifySendError(err('TEMPLATE_REJECTED'), ctx(1))).toEqual({action: 'fail', reason: 'TEMPLATE_REJECTED'});
    expect(classifySendError(err('TEMPLATE_REJECTED'), ctx(3, {hasLinks: true}))).toEqual({
      action: 'fail',
      reason: 'TEMPLATE_REJECTED',
    });
  });
});

describe('windows and pacing', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it('opens the 24 h messaging window only for interactions that are not read receipts', () => {
    expect(isMessagingWindowOpen({kind: 'message', lastEventAt: ago(MESSAGING_WINDOW_MS - 1)}, now)).toBe(true);
    expect(isMessagingWindowOpen({kind: 'postback', lastEventAt: ago(1000)}, now)).toBe(true);
    expect(isMessagingWindowOpen({kind: 'message', lastEventAt: ago(MESSAGING_WINDOW_MS)}, now)).toBe(false);
    expect(isMessagingWindowOpen({kind: 'seen', lastEventAt: ago(1000)}, now)).toBe(false);
    expect(isMessagingWindowOpen({kind: 'READ', lastEventAt: ago(1000)}, now)).toBe(false);
    expect(isMessagingWindowOpen({kind: 'message', lastEventAt: new Date(now.getTime() + 60_000)}, now)).toBe(true);
    expect(isMessagingWindowOpen(null, now)).toBe(false);
    expect(PRIVATE_REPLY_WINDOW_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('derives the private reply spacing from the configured hourly rate, capped at 750', () => {
    expect(privateReplyIntervalMs(undefined)).toBe(0);
    expect(privateReplyIntervalMs(0)).toBe(0);
    expect(privateReplyIntervalMs(Number.NaN)).toBe(0);
    expect(privateReplyIntervalMs(60)).toBe(60_000);
    expect(privateReplyIntervalMs(7)).toBe(Math.ceil(3_600_000 / 7));
    expect(privateReplyIntervalMs(5000)).toBe(Math.ceil(3_600_000 / 750));
  });

  it('folds links into the text for the text-only retry', () => {
    expect(
      textOnlyContent({text: 'Hi', links: [{label: 'Site', url: 'https://a.example/x'}, {label: 'B', url: 'https://b.example'}]}),
    ).toEqual({text: 'Hi\nSite: https://a.example/x\nB: https://b.example'});
    expect(textOnlyContent({text: 'x'.repeat(990), links: [{label: 'Site', url: 'https://a.example/x'}]})).toBeNull();
  });
});
