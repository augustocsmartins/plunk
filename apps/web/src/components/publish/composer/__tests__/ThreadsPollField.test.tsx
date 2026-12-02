import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {ig1, renderComposer, setupDom} from '../../__tests__/composerFixtures';
import {composerSlots} from '../composerSlots';

// Threads is switched on in stage 5's last step (H1); the composer rules read the table when the module loads.
vi.mock('../../../../../../../packages/shared/dist/post-networks-enabled.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../../../../../packages/shared/dist/post-networks-enabled.js')>();
  return {...original, NETWORKS_ENABLED: {...original.NETWORKS_ENABLED, THREADS: true}};
});
vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const th1 = account('th1', 'THREADS', {display_name: 'Threads One', username: 'threadsone', content_types: ['threads_post', 'threads_poll', 'threads_ghost_post']});
const slots = composerSlots();
const draft = (overrides: Record<string, unknown> = {}) => ({id: 'p1', content: 'Tabs or spaces?', media: [], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'th1', content_type: 'threads_post', meta: {}, label_ids: [], ...overrides});
const render = (initialPost = draft(), accounts = [th1]) => renderComposer({slots, socialAccounts: accounts, initialPost, postId: 'p1'});
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const fill = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), {target: {value}});
const blocked = () => screen.getByTestId('composer-submit').getAttribute('aria-disabled') === 'true';
const submitted = async (view: ReturnType<typeof render>) => {
  await view.user.click(screen.getByTestId('composer-submit'));
  if (view.onSubmit.mock.calls.length === 0) throw new Error(`blocked: ${screen.queryByTestId('composer-th1-issues')?.textContent}`);
  return view.onSubmit.mock.calls[0]![0].destinations[0]!;
};
const closesWithoutAsking = async (view: ReturnType<typeof render>) => {
  await view.user.click(screen.getByTestId('composer-close'));
  expect(view.onOpenChange).toHaveBeenCalledWith(false);
  expect(screen.queryByTestId('composer-unsaved-dialog')).toBeNull();
};

// Ported from TryPost: tests/Browser/ComposerMastodonThreadsPollTest.php (the Threads cases) and ThreadsSettings.vue.
describe('the Threads poll', () => {
  it('has choices only, no length and no switches, and saves its choices', async () => {
    const view = render();
    await view.user.click(screen.getByTestId('composer-type-th1-threads_poll'));
    expect(screen.getByTestId('threads-poll-choice-0')).toBeTruthy();
    for (const id of ['threads-poll-days', 'threads-poll-multiple', 'threads-poll-hide-totals']) expect(screen.queryByTestId(id)).toBeNull();
    fill('threads-poll-choice-0', 'Tabs');
    fill('threads-poll-choice-1', 'Spaces');
    expect(screen.getByTestId('threads-preview-poll').textContent).toContain('Spaces');
    const destination = await submitted(view);
    expect(destination.content_type).toBe('threads_poll');
    expect(destination.meta.poll).toEqual({options: ['Tabs', 'Spaces']});
  });

  it('adds choices up to four and removes them down to two', async () => {
    const view = render(draft({content_type: 'threads_poll', meta: {poll: {options: ['A', 'B']}}}));
    expect(screen.queryByTestId('threads-poll-choice-remove-0')).toBeNull();
    await view.user.click(screen.getByTestId('threads-poll-add'));
    await view.user.click(screen.getByTestId('threads-poll-add'));
    expect(screen.queryByTestId('threads-poll-add')).toBeNull();
    expect(field('threads-poll-choice-3').getAttribute('maxlength')).toBe('25');
    await view.user.click(screen.getByTestId('threads-poll-choice-remove-3'));
    expect(screen.queryByTestId('threads-poll-choice-3')).toBeNull();
  });

  it('says why a poll cannot be saved: one choice, a repeated one, or no question', async () => {
    const view = render(draft({content_type: 'threads_poll', meta: {poll: {options: ['A', 'B']}}}));
    fill('threads-poll-choice-1', '');
    await waitFor(() => expect(screen.getByTestId('composer-th1-issues').textContent).toMatch(/at least 2 choices/));
    expect(blocked()).toBe(true);
    fill('threads-poll-choice-1', ' a');
    await waitFor(() => expect(screen.getByTestId('composer-th1-issues').textContent).toMatch(/must be different/));
    fill('threads-poll-choice-1', 'B');
    fireEvent.change(screen.getByTestId('composer-caption-th1'), {target: {value: ''}});
    await waitFor(() => expect(screen.getByTestId('composer-th1-issues').textContent).toMatch(/poll question/));
    expect(view.onSubmit).not.toHaveBeenCalled();
  });

  it('starts a thread whose reply turns into a poll, shown under the post in the preview', async () => {
    const view = render();
    await view.user.click(screen.getByTestId('thread-start'));
    fill('thread-reply-0', 'Tabs or spaces?');
    await view.user.click(screen.getByTestId('thread-reply-0-poll'));
    fill('thread-reply-0-poll-choice-0', 'Tabs');
    fill('thread-reply-0-poll-choice-1', 'Spaces');
    expect(within(screen.getByTestId('preview-thread-reply-0')).getByTestId('threads-preview-poll').textContent).toContain('Spaces');
    expect((await submitted(view)).meta.thread_replies).toEqual([{text: 'Tabs or spaces?', media: [], poll: {options: ['Tabs', 'Spaces']}}]);
  });

  it('removes the poll of a post, keeps its replies and goes back to a plain post', async () => {
    const view = render(draft({content_type: 'threads_poll', meta: {poll: {options: ['Tabs', 'Spaces']}, thread_replies: ['Second']}}));
    await view.user.click(screen.getByTestId('threads-poll-remove'));
    expect(screen.queryByTestId('threads-poll-choice-0')).toBeNull();
    expect(screen.getByTestId('composer-type-th1-threads_post').getAttribute('aria-pressed')).toBe('true');
    expect(field('thread-reply-0').value).toBe('Second');
    expect((await submitted(view)).content_type).toBe('threads_post');
  });

  it('closes a reopened poll, or one edited back to what it was, without an unsaved change', async () => {
    const view = render(draft({content_type: 'threads_poll', meta: {poll: {options: ['Tabs', 'Spaces']}}}));
    await closesWithoutAsking(view);
    view.unmount();

    const edited = render(draft({content_type: 'threads_poll', meta: {poll: {options: ['Tabs', 'Spaces']}}}));
    fill('threads-poll-choice-1', 'Spacesx');
    fill('threads-poll-choice-1', 'Spaces');
    await closesWithoutAsking(edited);
  });

  it('brings a saved poll back after switching to a ghost post and back, with no unsaved change', async () => {
    const view = render(draft({content_type: 'threads_poll', meta: {poll: {options: ['Tabs', 'Spaces', 'Both']}}}));
    await view.user.click(screen.getByTestId('composer-type-th1-threads_ghost_post'));
    expect(screen.queryByTestId('threads-poll-choice-0')).toBeNull();
    await view.user.click(screen.getByTestId('composer-type-th1-threads_poll'));
    expect(['threads-poll-choice-0', 'threads-poll-choice-1', 'threads-poll-choice-2'].map(id => field(id).value)).toEqual(['Tabs', 'Spaces', 'Both']);
    await closesWithoutAsking(view);
  });

  it('closes a saved draft with a poll on a thread reply without an unsaved change', async () => {
    const view = render(draft({meta: {thread_replies: [{text: 'Tabs or spaces?', media: [], poll: {options: ['Tabs', 'Spaces']}}]}}));
    expect(field('thread-reply-0-poll-choice-1').value).toBe('Spaces');
    await closesWithoutAsking(view);
  });

  it('refuses a poll that carries shared media and says so', async () => {
    const view = render(draft({content_type: 'threads_poll', media: [image('m1')], meta: {poll: {options: ['Tabs', 'Spaces']}}}));
    await waitFor(() => expect(screen.getByTestId('composer-th1-issues').textContent).toMatch(/can't include media/));
    expect(blocked()).toBe(true);
    expect(view.onSubmit).not.toHaveBeenCalled();
  });

  it('keeps a reply with media from turning into a poll, and says why', () => {
    render(draft({meta: {thread_replies: [{text: 'With a photo', media: [image('r1')]}]}}));
    expect(screen.queryByTestId('thread-reply-0-poll')).toBeNull();
    expect(screen.getByTestId('thread-reply-0-poll-disabled').getAttribute('aria-label')).toBe('A poll takes no media. Remove the media to add a poll.');
  });

  it('gives the reply its poll button back when its poll is removed', async () => {
    const view = render();
    await view.user.click(screen.getByTestId('thread-start'));
    await view.user.click(screen.getByTestId('thread-reply-0-poll'));
    expect(screen.queryByTestId('thread-reply-0-poll')).toBeNull();
    await view.user.click(screen.getByTestId('thread-reply-0-poll-remove'));
    expect(screen.queryByTestId('thread-reply-0-poll-choice-0')).toBeNull();
    expect(screen.getByTestId('thread-reply-0-poll')).toBeTruthy();
  });

  it('gives a reply on a network without polls no poll button (the Instagram first comment)', async () => {
    const view = renderComposer({slots, socialAccounts: [ig1], initialPost: draft({social_account_id: 'ig1', content_type: 'instagram_feed', media: [image('m1')]}), postId: 'p1'});
    await view.user.click(screen.getByTestId('thread-start'));
    fill('thread-reply-0', 'One more thing');
    expect(screen.queryByTestId('thread-reply-0-poll')).toBeNull();
    expect(screen.queryByTestId('thread-reply-0-poll-disabled')).toBeNull();
  });
});

describe('the Threads settings and thread of replies', () => {
  it('cleans the topic as it is typed: no leading #, no . or &, at most 50 characters, empty is none', async () => {
    const view = render();
    fill('threads-topic-tag', '#laravel.news&more');
    expect(field('threads-topic-tag').value).toBe('laravelnewsmore');
    fill('threads-topic-tag', 'a'.repeat(60));
    expect(field('threads-topic-tag').value).toHaveLength(50);
    fill('threads-topic-tag', '  ');
    expect((await submitted(view)).meta.topic_tag ?? null).toBeNull();
    expect(field('threads-topic-tag').value).toBe('');
  });

  it('writes up to 24 replies and offers no more after that', async () => {
    const view = render(draft({meta: {thread_replies: Array.from({length: 23}, (_, index) => `Reply ${index}`)}}));
    await view.user.click(screen.getByTestId('thread-add'));
    expect(screen.queryByTestId('thread-add')).toBeNull();
    expect(screen.getByTestId('thread-reply-23')).toBeTruthy();
  });

  it('counts a reply against the 500 character limit and blocks saving past it', async () => {
    render(draft({meta: {thread_replies: ['x'.repeat(501)]}}));
    expect(screen.getByTestId('thread-reply-0-counter').textContent).toBe('-1');
    await waitFor(() => expect(blocked()).toBe(true));
  });

  it('refuses replies under a ghost post, and removing them lets it save', async () => {
    const view = render(draft({content_type: 'threads_ghost_post', meta: {thread_replies: ['Second']}}));
    expect(screen.getByTestId('threads-replies-unavailable').textContent).toMatch(/ghost post can't have replies/);
    expect(blocked()).toBe(true);
    await view.user.click(screen.getByTestId('threads-replies-remove'));
    expect(blocked()).toBe(false);
  });

  it('keeps the thread on a channel connected without the replies grant and offers to reconnect', () => {
    const limited = account('th1', 'THREADS', {content_types: ['threads_post'], missing_permissions: {thread_replies: {message: 'Reconnect Threads to publish replies.', memberMessage: 'Ask an admin to reconnect Threads.'}}});
    render(draft({meta: {thread_replies: ['Second']}}), [limited]);
    expect(screen.getByTestId('channel-permission-warning-th1').textContent).toContain('Reconnect Threads to publish replies.');
    expect(screen.getByTestId('channel-permission-warning-th1-reconnect')).toBeTruthy();
  });
});
