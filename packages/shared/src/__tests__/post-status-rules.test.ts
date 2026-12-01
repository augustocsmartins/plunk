import {describe, expect, it} from 'vitest';

import {blocksDeletion, blocksEditing, requiresExplicitSchedule, scheduleViolations, storedPostPublishViolation} from '../post-status-rules.js';

const now = new Date('2026-12-01T12:00:00Z');

// Ported from TryPost: tests/Unit/Support/PostStatusRulesTest.php.
describe('post status rules', () => {
  it.each(['publishing', 'published', 'failed'] as const)('blocks editing and deleting %s posts', status => {
    expect(blocksEditing({status})).toBe(true);
    expect(blocksDeletion({status})).toBe(true);
  });

  it.each(['draft', 'scheduled'] as const)('allows editing and deleting %s posts', status => {
    expect(blocksEditing({status})).toBe(false);
    expect(blocksDeletion({status})).toBe(false);
  });

  it('allows deleting a published post the network deleted, but not one still publishing', () => {
    expect(blocksDeletion({status: 'published', publishStatus: 'deleted'})).toBe(false);
    expect(blocksDeletion({status: 'publishing', publishStatus: 'deleted'})).toBe(true);
  });

  it.each([
    ['missing schedule', null, true],
    ['past schedule', '2026-12-01T11:00:00Z', true],
    ['future schedule', '2026-12-02T12:00:00Z', false],
  ])('requires an explicit schedule: %s', (_name, scheduledAt, expected) => {
    expect(requiresExplicitSchedule({status: 'draft', scheduledAt}, 'scheduled', now)).toBe(expected);
  });

  it('does not require one for other statuses', () => {
    expect(requiresExplicitSchedule({status: 'draft'}, 'draft', now)).toBe(false);
    expect(requiresExplicitSchedule(null, 'scheduled', now)).toBe(true);
  });
});

describe('scheduleViolations', () => {
  it('requires scheduled_at unless a queue position is given', () => {
    expect(scheduleViolations({status: 'scheduled'}, null, now)).toEqual([{field: 'scheduled_at', code: 'validation.required'}]);
    expect(scheduleViolations({status: 'scheduled', queue: 'next'}, null, now)).toEqual([]);
    expect(scheduleViolations({status: 'scheduled', queue_slot: '2026-12-05T10:00:00Z'}, null, now)).toEqual([]);
  });

  it('refuses a past time, a time past the 2038 ceiling and a queue without scheduling', () => {
    expect(scheduleViolations({status: 'scheduled', scheduled_at: '2026-11-01T00:00:00Z'}, null, now)[0]!.code).toBe('validation.after');
    expect(scheduleViolations({status: 'draft', scheduled_at: '2038-01-19T00:00:00Z'}, null, now)[0]!.code).toBe('validation.before');
    expect(scheduleViolations({status: 'draft', queue: 'top'}, null, now).map(e => e.code)).toContain('validation.prohibited_unless');
    expect(scheduleViolations({status: 'scheduled', queue: 'next', scheduled_at: '2026-12-05T10:00:00Z'}, null, now).map(e => e.code)).toContain('posts.errors.queue_with_scheduled_at');
    expect(scheduleViolations({status: 'scheduled', queue: 'sideways'}, null, now)[0]!.code).toBe('validation.in');
  });

  it('reuses a future stored schedule and guards publishing a stored post without a channel', () => {
    expect(scheduleViolations({status: 'scheduled'}, {status: 'draft', scheduledAt: '2026-12-09T00:00:00Z'}, now)).toEqual([]);
    expect(storedPostPublishViolation({socialAccountId: null})?.code).toBe('posts.errors.choose_channel');
    expect(storedPostPublishViolation({socialAccountId: 'a'})).toBeNull();
  });
});
