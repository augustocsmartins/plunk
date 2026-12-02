import {fireEvent, screen, waitFor} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {composerSlots} from '../composer/composerSlots';
import {account, ig1, renderComposer, setupDom} from './composerFixtures';

vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
const photo = {id: 'm1', url: 'https://m.test/m1.jpg', path: 'plunk/studio/m1.jpg', type: 'image' as const, mime_type: 'image/jpeg', original_filename: 'm1.jpg', size: 1000, meta: {width: 1080, height: 1350}};
const draft = (overrides: Record<string, unknown> = {}) => ({id: 'p1', content: 'Caption', media: [photo], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: [], ...overrides});
const render = (initialPost = draft(), overrides: Parameters<typeof renderComposer>[0] = {}) => renderComposer({slots, socialAccounts: [ig1], initialPost, postId: 'p1', ...overrides});
const blocked = () => screen.getByTestId('composer-submit').getAttribute('aria-disabled') === 'true';
const write = (text: string) => fireEvent.change(screen.getByTestId('thread-reply-0'), {target: {value: text}});
const previewText = () => screen.getByTestId('instagram-first-comment-preview').textContent;

// Ported from TryPost: tests/Browser/InstagramFirstCommentTest.php.
describe('the Instagram first comment', () => {
  it.each([['instagram_feed'], ['instagram_reel']])('saves one text comment on %s and shows it inside the post preview', async type => {
    const {user, onSubmit} = render(draft({content_type: type, media: type === 'instagram_reel' ? [{...photo, id: 'v', path: 'plunk/studio/v.mp4', url: 'https://m.test/v.mp4', type: 'video', mime_type: 'video/mp4', meta: {width: 1080, height: 1920, duration: 12}}] : [photo]}));
    await user.click(screen.getByTestId('thread-start'));
    write('Link in bio');
    expect(previewText()).toContain('Link in bio');
    expect(previewText()).toContain('@ig1');
    await user.click(screen.getByTestId('composer-submit'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta.thread_replies).toEqual([{text: 'Link in bio', media: []}]);
  });

  it('a saved comment opens in the field and can be removed', async () => {
    const {user, onSubmit} = render(draft({meta: {thread_replies: ['A saved comment']}}));
    expect((screen.getByTestId('thread-reply-0') as HTMLTextAreaElement).value).toBe('A saved comment');
    await user.click(screen.getByTestId('thread-reply-remove-0'));
    expect(screen.getByTestId('thread-start')).toBeTruthy();
    expect(screen.queryByTestId('instagram-first-comment-preview')).toBeNull();
    await user.click(screen.getByTestId('composer-submit'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta).not.toHaveProperty('thread_replies');
  });

  it('takes no media: a comment that carries some says why it is refused', async () => {
    render(draft({meta: {thread_replies: [{text: 'With a picture', media: [photo]}]}}));
    await waitFor(() => expect(screen.getByTestId('composer-ig1-issues').textContent).toMatch(/accepts up to 0 media files/));
    expect(blocked()).toBe(true);
  });

  it('switching a scheduled post to a story blocks saving until its comment is removed', async () => {
    const {user} = render(draft({meta: {thread_replies: ['A saved comment']}}));
    expect(blocked()).toBe(false);
    await user.click(screen.getByTestId('composer-type-ig1-instagram_story'));
    expect(screen.getByTestId('instagram-first-comment-unavailable').textContent).toBe("Stories don't support a first comment. Remove the comment or change the post type.");
    expect(blocked()).toBe(true);
    await user.click(screen.getByTestId('instagram-first-comment-remove'));
    expect(blocked()).toBe(false);
  });

  it.each([
    ['legacy markup', '<b>Launch</b> &amp; links', 'Launch & links'],
    ['legacy paragraphs and lists', '<p>Launch</p><ul><li>First<br>Second</li><li>Third</li></ul>', 'Launch'],
    ['query string', 'https://example.com/?plan=pro&copy=1', 'https://example.com/?plan=pro&copy=1'],
    ['literal angle bracket', 'Price: <limit', 'Price: <limit'],
  ])('previews the exact text sent to Instagram (%s)', (_name, text, shown) => {
    render(draft({meta: {thread_replies: [text]}}));
    expect(previewText()).toContain(shown);
    expect(previewText()).not.toContain('<b>');
  });

  it('counts a non-breaking space like the publisher, so 2,200 letters after one are over the limit', async () => {
    const {user} = render();
    await user.click(screen.getByTestId('thread-start'));
    write(`&nbsp;${'a'.repeat(2200)}`);
    expect(blocked()).toBe(true);
    expect(screen.getByTestId('thread-reply-0').getAttribute('aria-invalid')).toBe('true');
  });

  it('measures the text Instagram receives: 450 ampersands fit, 2,201 letters do not', async () => {
    const {user} = render();
    await user.click(screen.getByTestId('thread-start'));
    write('&amp;'.repeat(450));
    expect(screen.getByTestId('thread-reply-0').getAttribute('aria-invalid')).toBeNull();
    write('a'.repeat(2201));
    expect(screen.getByTestId('thread-reply-0').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('thread-reply-counter').textContent).toBe('-1');
  });

  it('a comment of invisible characters is empty, like on the server', async () => {
    const {user} = render();
    await user.click(screen.getByTestId('thread-start'));
    write('​⁠ ');
    expect(blocked()).toBe(true);
    expect(screen.getByTestId('composer-ig1-issues').textContent).toBe('Your comment is empty.');
  });

  it.each([[true], [false]])('shows the reconnect action only to people who can use it (manages channels: %s)', canManageAccounts => {
    const noComments = account('noc', 'INSTAGRAM', {missing_permissions: {thread_replies: {message: 'Reconnect to comment.', memberMessage: 'Ask an admin.'}}});
    render(draft({social_account_id: 'noc', meta: {thread_replies: ['A saved comment']}}), {socialAccounts: [noComments], canManageAccounts});
    expect(screen.getByTestId('channel-permission-warning-noc').textContent).toContain(canManageAccounts ? 'Reconnect to comment.' : 'Ask an admin.');
    expect(Boolean(screen.queryByTestId('channel-permission-warning-noc-reconnect'))).toBe(canManageAccounts);
    expect(blocked()).toBe(true);
  });

  it('a card of two channels warns about the one that lacks the comment grant and reconnects that one', async () => {
    const direct = account('igd', 'INSTAGRAM', {display_name: 'Direct'});
    const viaFacebook = account('igv', 'INSTAGRAM', {display_name: 'Via Facebook', meta_login: 'FACEBOOK', missing_permissions: {thread_replies: {message: 'Reconnect Facebook.', memberMessage: 'Ask an admin.'}}});
    const {user} = renderComposer({slots, socialAccounts: [direct, viaFacebook], canManageAccounts: true});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-igd'));
    await user.click(screen.getByTestId('composer-account-option-igv'));
    await user.keyboard('{Escape}');
    await user.click(screen.getByTestId('thread-start'));
    write('Direct and Facebook comment');
    expect(screen.queryByTestId('channel-permission-warning-igd')).toBeNull();
    expect(screen.getByTestId('channel-permission-warning-igv').textContent).toContain('Reconnect Facebook.');
    expect(blocked()).toBe(true);
  });
});
