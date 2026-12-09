import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {account, freeze, resetStorage, schedulePost, setup, prisma, unfreeze} from './support';

vi.mock('../../S3Service.js', async () => (await import('./support')).s3Mock);
vi.mock('../../media/MediaFileQueue.js', async importOriginal => (await import('./support')).mediaQueueMock(importOriginal));

const {deletePost} = await import('../DeletePost.js');
const {createPosts} = await import('../CreatePosts.js');
const {finalizePublication} = await import('../../publishing/PublicationState.js');
const {PostEvents} = await import('../PostEvents.js');
const {updatePost} = await import('../UpdatePost.js');

function record() {
  const events: Array<{type: string; postId: string}> = [];
  PostEvents.subscribe(e => void events.push({type: e.type, postId: e.postId}));
  return events;
}

describe('PostEvents', () => {
  beforeEach(() => {
    resetStorage();
    freeze();
  });
  afterEach(() => {
    PostEvents.clear();
    unfreeze();
  });

  it('delivers to every listener and survives one that throws', async () => {
    const seen: string[] = [];
    PostEvents.subscribe(() => {
      throw new Error('boom');
    });
    const off = PostEvents.subscribe(e => void seen.push(e.type));
    await PostEvents.emit('post.created', {id: 'p', workspaceId: 'w', socialAccountId: null});
    off();
    await PostEvents.emit('post.failed', {id: 'p', workspaceId: 'w', socialAccountId: null});
    expect(seen).toEqual(['post.created']);
  });

  async function draft() {
    const {user, workspace} = await setup();
    return {user, workspace, account: await account(workspace.id)};
  }

  it('emits created and scheduled on create, unscheduled on the way back and deleted on delete', async () => {
    const {user, workspace, account} = await draft();
    const events = record();
    const at = new Date(Date.now() + 40 * 3_600_000).toISOString();
    const post = await schedulePost(workspace.id, user.id, account.id, {scheduled_at: at});
    expect(events.map(e => e.type)).toEqual(['post.created', 'post.scheduled']);

    await updatePost(workspace.id, post.id, {status: 'draft'}, user.id);
    expect(events.at(-1)).toEqual({type: 'post.unscheduled', postId: post.id});
    await updatePost(workspace.id, post.id, {status: 'scheduled', scheduled_at: at}, user.id);
    expect(events.at(-1)).toEqual({type: 'post.scheduled', postId: post.id});

    await deletePost(workspace.id, post.id);
    expect(events.at(-1)).toEqual({type: 'post.deleted', postId: post.id});
  });

  it('emits published or failed once, when the publication settles', async () => {
    const {workspace, account} = await draft();
    const ok = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, status: 'publishing', publishStatus: 'published'}});
    const bad = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id, status: 'publishing', publishStatus: 'failed'}});
    const events = record();
    await finalizePublication(ok.id);
    await finalizePublication(ok.id);
    await finalizePublication(bad.id);
    expect(events).toEqual([{type: 'post.published', postId: ok.id}, {type: 'post.failed', postId: bad.id}]);
  });

  it('does not emit anything when the write is rolled back', async () => {
    const {user, workspace} = await draft();
    const spy = vi.fn();
    PostEvents.subscribe(spy);
    await expect(createPosts(workspace.id, user.id, {status: 'draft', destinations: [{social_account_id: 'missing'}]})).rejects.toBeDefined();
    expect(spy).not.toHaveBeenCalled();
  });
});
