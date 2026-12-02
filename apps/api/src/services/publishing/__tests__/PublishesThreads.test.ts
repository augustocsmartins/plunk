import {describe, expect, it} from 'vitest';

import {createPublishContext} from '../PublishContext.js';
import {hasPublishedRoot, type PostContext, publishedSegments, resumableSegments, segmentHash, THREAD_PROGRESS, threadFailureMessage} from '../PublishCheckpoint.js';
import {publishThread, type ThreadReplySegment} from '../PublishesThreads.js';
import {PlatformUnavailableError} from '../PublishErrors.js';

type Holder = {id: string; errorContext: PostContext | null};

const reply = (text: string, media: Array<{id: string}> = []): ThreadReplySegment<{id: string}> => ({text, media, poll: null, hash: segmentHash(text, media.map(item => item.id))});
const holder = (errorContext: PostContext | null = null): Holder => ({id: 'post-1', errorContext});
const run = (post: Holder, replies: Array<ThreadReplySegment<{id: string}>>, postRoot: () => Promise<{id: string; url?: string | null}>, postReply: (text: string, parent: string, root: string, media: string[]) => Promise<{id: string}>, afterThread?: (rootId: string) => void) =>
  publishThread({
    post,
    ctx: createPublishContext(post, async () => undefined),
    rootHash: segmentHash('root'),
    replies,
    postRoot,
    postReply: async (item, parent, root) => postReply(item.text, parent.id, root.id, item.media.map(media => media.id)),
    afterThread: async root => afterThread?.(root.id),
  });

// Ported from TryPost: tests/Feature/Services/Social/PublishesThreadsTest.php (and the ThreadProgress cases of ThreadRepliesTest).
describe('publishThread', () => {
  it('posts the root then the replies in order, each replying to the previous', async () => {
    const calls: string[] = [];
    const result = await run(
      holder(),
      [reply('two'), reply('three')],
      async () => (calls.push('root'), {id: 'r', url: 'https://threads.net/@a/r'}),
      async (text, parent, root) => (calls.push(`${text}>${parent}>${root}`), {id: `id-${text}`}),
      root => void calls.push(`after>${root}`),
    );
    expect(calls).toEqual(['root', 'two>r>r', 'three>id-two>r', 'after>r']);
    expect(result).toEqual({id: 'r', url: 'https://threads.net/@a/r', thread_reply_ids: ['id-two', 'id-three']});
  });

  it('keeps the progress of a failed reply and resumes after it', async () => {
    const post = holder();
    const failure = new PlatformUnavailableError('Rate limited');
    let attempt = 0;
    const postReply = async (text: string) => {
      attempt++;
      if (text === 'three' && attempt === 2) throw failure;
      return {id: `id-${text}`};
    };
    await expect(run(post, [reply('two'), reply('three')], async () => ({id: 'r'}), postReply)).rejects.toBe(failure);
    expect(publishedSegments(post.errorContext).map(segment => segment.id)).toEqual(['r', 'id-two']);

    let roots = 0;
    const result = await run(post, [reply('two'), reply('three')], async () => (roots++, {id: 'duplicate'}), postReply);
    expect(roots).toBe(0);
    expect(attempt).toBe(3);
    expect(result).toMatchObject({id: 'r', thread_reply_ids: ['id-two', 'id-three']});
  });

  it('counts only the published segments before the first incomplete checkpoint', () => {
    const root = {hash: 'root', id: 'r'};
    const context = {[THREAD_PROGRESS]: [root, {hash: 'two'}, {hash: 'three', id: '3'}]};
    expect(threadFailureMessage('Rate limited', context, 3)).toBe('Published 1 of 3 posts in the thread: Rate limited');
    expect(resumableSegments(context, ['two', 'three'])).toEqual([root]);
  });

  it('posts a changed reply again from the first change', async () => {
    const post = holder({[THREAD_PROGRESS]: [{hash: segmentHash('root'), id: 'r'}, {hash: segmentHash('old two'), id: 'old'}]});
    const posted: string[] = [];
    const result = await run(post, [reply('two'), reply('three')], async () => ({id: 'duplicate'}), async (text, parent) => (posted.push(`${text}>${parent}`), {id: `id-${text}`}));
    expect(posted).toEqual(['two>r', 'three>id-two']);
    expect(result.id).toBe('r');
  });

  it('trusts a stored root on resume even when its text no longer hashes the same', async () => {
    const post = holder({[THREAD_PROGRESS]: [{hash: segmentHash('root before a sanitizer change'), id: 'r', url: 'https://threads.net/@a/r'}, {hash: segmentHash('two'), id: 'id-two'}]});
    const calls: string[] = [];
    const result = await run(post, [reply('two'), reply('three')], async () => (calls.push('root'), {id: 'duplicate'}), async (text, parent) => (calls.push(`${text}>${parent}`), {id: `id-${text}`}));
    expect(calls).toEqual(['three>id-two']);
    expect(result).toEqual({id: 'r', url: 'https://threads.net/@a/r', thread_reply_ids: ['id-two', 'id-three']});
  });

  it('writes no checkpoint for a post without replies', async () => {
    const post = holder();
    const result = await run(post, [], async () => ({id: 'r', url: null}), async () => ({id: 'never'}));
    expect(result).toEqual({id: 'r', url: null});
    expect(post.errorContext).toBeNull();
  });

  it('gives each reply only its own media, and a changed reply media is posted again', async () => {
    const image = {id: 'media-1'};
    const post = holder({[THREAD_PROGRESS]: [{hash: segmentHash('root'), id: 'r'}, {hash: segmentHash('two'), id: 'old'}]});
    const calls: Array<[string, string[], string]> = [];
    await run(post, [reply('two', [image]), reply('three')], async () => ({id: 'duplicate'}), async (text, parent, _root, media) => (calls.push([text, media, parent]), {id: `id-${text}`}));
    expect(calls).toEqual([['two', ['media-1'], 'r'], ['three', [], 'id-two']]);
  });

  it('checkpoints through the context, so the stored progress is what the next run reads', async () => {
    const written: PostContext[] = [];
    const post = holder();
    await publishThread({
      post,
      ctx: createPublishContext(post, async (_id, context) => void written.push(JSON.parse(JSON.stringify(context)) as PostContext)),
      rootHash: segmentHash('root'),
      replies: [reply('two')],
      postRoot: async () => ({id: 'r'}),
      postReply: async () => ({id: 'id-two'}),
    });
    expect(written.map(context => (context[THREAD_PROGRESS] as unknown[]).length)).toEqual([1, 2]);
  });
});

// Ported from TryPost: tests/Unit/ThreadRepliesTest.php (the ThreadProgress cases).
describe('the thread checkpoint', () => {
  it('keeps the longest matching prefix', () => {
    const context = {[THREAD_PROGRESS]: [{hash: 'root', id: 'r'}, {hash: 'a', id: '1'}, {hash: 'b', id: '2'}]};
    expect(resumableSegments(context, ['a', 'b']).map(segment => segment.id)).toEqual(['r', '1', '2']);
    expect(resumableSegments(context, ['a', 'changed']).map(segment => segment.id)).toEqual(['r', '1']);
    expect(resumableSegments(context, ['changed', 'b']).map(segment => segment.id)).toEqual(['r']);
  });

  it('resumes only up to the first missing position', () => {
    const context = {[THREAD_PROGRESS]: [{hash: 'root', id: 'r'}, {hash: 'a'}, {hash: 'b', id: '2'}]};
    expect(publishedSegments(context).map(segment => segment.id)).toEqual(['r']);
  });

  it('counts a published root only with its remote id and a recorded hash', () => {
    expect(hasPublishedRoot({[THREAD_PROGRESS]: [{hash: 'root', id: 'r'}]})).toBe(true);
    expect(hasPublishedRoot({[THREAD_PROGRESS]: [{hash: 'root'}]})).toBe(false);
    expect(hasPublishedRoot({[THREAD_PROGRESS]: [{id: 'r'}]})).toBe(false);
    expect(hasPublishedRoot(null)).toBe(false);
  });

  it('keeps the hash a segment without a poll had before polls, and a poll changes it', () => {
    expect(segmentHash('text', ['m'])).toBe(segmentHash('text', ['m'], null));
    expect(segmentHash('text', ['m'])).toBe(segmentHash('text', ['m'], {}));
    expect(segmentHash('text', ['m'], {options: ['a', 'b']})).not.toBe(segmentHash('text', ['m']));
    expect(segmentHash('text', ['m'], {options: ['a', 'b']})).not.toBe(segmentHash('text', ['m'], {options: ['a', 'c']}));
  });
});
