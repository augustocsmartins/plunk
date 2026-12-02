import type {Job} from 'bullmq';
import {afterEach, describe, expect, it} from 'vitest';

import {clearStage6Handlers, processStage6Job, registerStage6Handler} from '../../jobs/stage6-processors.js';
import {analyticsQueue, notificationsQueue, repurposeQueue, rssQueue, stage6Schedules, STAGE6_QUEUES, webhooksQueue} from '../Stage6Queues.js';

describe('stage 6 queues', () => {
  afterEach(() => clearStage6Handlers());

  it('creates the five queues with the delivery options of the plan', () => {
    expect(STAGE6_QUEUES.map(q => q.name)).toEqual(['analytics', 'rss', 'repurpose', 'webhooks', 'notifications']);
    expect(webhooksQueue.defaultJobOptions).toMatchObject({attempts: 3, backoff: {type: 'fixed', delay: 60_000}});
    expect(notificationsQueue.defaultJobOptions).toMatchObject({attempts: 3, backoff: {type: 'fixed', delay: 10_000}});
  });

  it('schedules the TryPost times with fixed job ids', () => {
    const schedules = stage6Schedules(3, 480);
    const byId = Object.fromEntries(schedules.map(s => [s.jobId, s.pattern]));
    expect(byId).toMatchObject({
      'analytics-followers-repeatable': '0 2 * * *',
      'analytics-discovery-repeatable': '0 */3 * * *',
      'analytics-metrics-repeatable': '0 3 * * *',
      'analytics-day-close-repeatable': '30 23 * * *',
      'analytics-recovery-repeatable': '30 0 * * *',
      'rss-poll-repeatable': '*/5 * * * *',
      'repurpose-poll-repeatable': '*/5 * * * *',
    });
    expect(new Set(schedules.map(s => s.jobId)).size).toBe(schedules.length);
    expect(schedules.find(s => s.jobId === 'analytics-discovery-repeatable')!.queue).toBe(analyticsQueue);
    expect(schedules.find(s => s.jobId === 'rss-poll-repeatable')!.queue).toBe(rssQueue);
    expect(schedules.find(s => s.jobId === 'repurpose-poll-repeatable')!.queue).toBe(repurposeQueue);
    expect(stage6Schedules(6).find(s => s.jobId === 'analytics-discovery-repeatable')!.pattern).toBe('0 */6 * * *');
  });

  it('runs the handler registered for a job kind and fails on an unknown kind', async () => {
    const seen: string[] = [];
    registerStage6Handler('rss', 'poll-sweep', async job => void seen.push(job.data.kind));
    await processStage6Job('rss', {name: 'poll-sweep', data: {kind: 'poll-sweep'}} as unknown as Job);
    expect(seen).toEqual(['poll-sweep']);
    await expect(processStage6Job('rss', {name: 'x', data: {kind: 'fetch-feed'}} as unknown as Job)).rejects.toThrow('No handler for rss job "fetch-feed"');
  });
});
