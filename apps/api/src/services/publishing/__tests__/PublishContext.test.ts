import {describe, expect, it, vi} from 'vitest';

import {createPublishContext} from '../PublishContext.js';
import {
  DISCARDED_ON_LIMIT_WAIT,
  hasCheckpoint,
  publishSteps,
  PUBLISH_STEPS,
  tiktokPublishId,
  tiktokStatus,
  withoutLimitWaitCheckpoints,
  xMedia,
} from '../PublishCheckpoint.js';

// Ported from TryPost: tests/Unit/Support/Social/PublishCheckpointTest.php (tiktok and X readers) plus the D5 contract of stage 5.
describe('checkpoint readers', () => {
  it('reads a non-empty tiktok publish id and status, else null', () => {
    expect(tiktokPublishId({tiktok_publish_id: 'v_pub_1'})).toBe('v_pub_1');
    expect(tiktokPublishId({tiktok_publish_id: ''})).toBeNull();
    expect(tiktokPublishId({tiktok_publish_id: 5})).toBeNull();
    expect(tiktokPublishId(null)).toBeNull();
    expect(tiktokStatus({tiktok_status: 'PROCESSING_UPLOAD'})).toBe('PROCESSING_UPLOAD');
    expect(tiktokStatus({tiktok_status: ''})).toBeNull();
  });

  it('keeps only the non-empty scalar x media ids as strings, and a non list is an empty list', () => {
    expect(xMedia({x_media: ['1', 2, '', null, {a: 1}, ['x']]})).toEqual(['1', '2']);
    expect(xMedia({x_media: 'nope'})).toEqual([]);
    expect(xMedia({})).toEqual([]);
  });

  it('says a checkpoint is there only when it holds something', () => {
    expect(hasCheckpoint({a: 'x'}, 'a')).toBe(true);
    expect(hasCheckpoint({a: {k: 1}}, 'a')).toBe(true);
    for (const empty of ['', null, [], {}]) expect(hasCheckpoint({a: empty}, 'a')).toBe(false);
    expect(hasCheckpoint(null, 'a')).toBe(false);
  });

  it('drops what a limit wait drops and the factory says, nothing else', () => {
    const context = {tiktok_publish_id: 'p', tiktok_status: 's', tiktok_init_at: 't', tiktok_derivative_paths: [], x_media: [1], mine: 1, thread_progress: [], publish_steps: {a: 1}, instagram_workflow: {x: 1}};
    expect(DISCARDED_ON_LIMIT_WAIT).toEqual(['tiktok_publish_id', 'tiktok_status', 'tiktok_init_at', 'tiktok_derivative_paths', 'x_media']);
    expect(Object.keys(withoutLimitWaitCheckpoints(context, ['mine']))).toEqual(['thread_progress', 'publish_steps', 'instagram_workflow']);
  });
});

describe('the D5 context', () => {
  const holder = () => ({id: 'p1', errorContext: null as Record<string, unknown> | null});

  it('runs a step once and returns the stored answer from then on', async () => {
    const post = holder();
    const writes: Array<Record<string, unknown>> = [];
    const ctx = createPublishContext(post, async (_id, context) => void writes.push(structuredClone(context)));
    const run = vi.fn(async () => ({id: 'net-1'}));
    expect(await ctx.once('create', run)).toEqual({id: 'net-1'});
    expect(await ctx.once('create', run)).toEqual({id: 'net-1'});
    expect(run).toHaveBeenCalledTimes(1);
    expect(ctx.done('create')).toEqual({id: 'net-1'});
    expect(ctx.done('other')).toBeUndefined();
    expect(writes).toEqual([{[PUBLISH_STEPS]: {create: {id: 'net-1'}}}]);
  });

  it('saves the answer before it hands it back, and a step that throws saves nothing', async () => {
    const post = holder();
    const order: string[] = [];
    const ctx = createPublishContext(post, async () => void order.push('write'));
    await ctx.once('a', async () => {
      order.push('call');
      return 1;
    });
    order.push('returned');
    expect(order).toEqual(['call', 'write', 'returned']);
    await expect(ctx.once('b', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(publishSteps(post.errorContext)).toEqual({a: 1});
  });

  it('resumes from the steps of the previous run held in the post', async () => {
    const post = {id: 'p1', errorContext: {[PUBLISH_STEPS]: {first: {id: 'old'}}, other: 'kept'} as Record<string, unknown> | null};
    const ctx = createPublishContext(post, async () => undefined);
    const run = vi.fn(async () => ({id: 'new'}));
    expect(await ctx.once('first', run)).toEqual({id: 'old'});
    expect(await ctx.once('second', run)).toEqual({id: 'new'});
    expect(post.errorContext).toMatchObject({other: 'kept', [PUBLISH_STEPS]: {first: {id: 'old'}, second: {id: 'new'}}});
  });

  it('remembers any checkpoint of the network on top of what is already there', async () => {
    const post = holder();
    const ctx = createPublishContext(post, async () => undefined);
    await ctx.remember({tiktok_publish_id: 'p-1'});
    await ctx.remember({tiktok_init_at: 'now'});
    expect(post.errorContext).toEqual({tiktok_publish_id: 'p-1', tiktok_init_at: 'now'});
  });
});
