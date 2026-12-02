import {fireEvent, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {account} from '../../../../lib/composer/__fixtures__';
import {ig1, renderComposer, setupDom} from '../../__tests__/composerFixtures';
import {composerSlots} from '../composerSlots';

// YouTube is switched on in stage 5's last step (H1); the composer rules read the table when the module loads.
vi.mock('../../../../../../../packages/shared/dist/post-networks-enabled.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../../../../../packages/shared/dist/post-networks-enabled.js')>();
  return {...original, NETWORKS_ENABLED: {...original.NETWORKS_ENABLED, YOUTUBE: true}};
});
vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const yt1 = account('yt1', 'YOUTUBE', {display_name: 'Channel One', username: 'channelone', max_content_length: 5000, content_types: ['youtube_short', 'youtube_video']});
const video = {id: 'v1', path: 'medias/v1.mp4', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {width: 1080, height: 1920, duration: 20}};
const draft = (overrides: Record<string, unknown> = {}) => ({id: 'p1', content: 'Short title', media: [video], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'yt1', content_type: 'youtube_short', meta: {}, label_ids: [], ...overrides});
const render = (initialPost = draft()) => renderComposer({slots: composerSlots(), socialAccounts: [yt1, ig1], initialPost, postId: 'p1'});
const field = (id: string) => screen.getByTestId(id) as HTMLTextAreaElement;
const fill = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), {target: {value}});
const submitted = async (view: ReturnType<typeof render>) => {
  await view.user.click(screen.getByTestId('composer-submit'));
  if (view.onSubmit.mock.calls.length === 0) throw new Error(`blocked: ${screen.queryByTestId('composer-yt1-issues')?.textContent}`);
  return view.onSubmit.mock.calls[0]![0].destinations[0]!;
};
const openDescription = async (view: ReturnType<typeof render>) => {
  const summary = within(screen.getByTestId('youtube-preview')).getByText('Description');
  await view.user.click(summary);
};

// Ported from TryPost: tests/Feature/YouTubeDescriptionPreviewTest.php (the preview of the description and title; its API and MCP cases
// are the preview endpoints of stage 6) and tests/Browser/YouTubeDescriptionTest.php.
describe('the YouTube description in the preview', () => {
  it.each([
    ['custom description', 'ação', 'ação', 6],
    ['null description', null, 'Title', 5],
    ['empty description', '', 'Title', 5],
    ['whitespace description', ' \t\n ', 'Title', 5],
    ['invalid metadata type', ['invalid'], 'Title', 5],
  ])('shows the effective description and its bytes against the limit: %s', async (_name, description, expected, bytes) => {
    const view = render(draft({content: 'Title', meta: {description}}));
    await openDescription(view);
    expect(screen.getByTestId('youtube-preview-description').textContent).toBe(expected);
    expect(screen.getByTestId('youtube-preview-description-bytes').textContent).toBe(`${bytes} / 5000 bytes`);
  });

  it.each([
    ['explicit title', {title: 'My title'}, 'My title'],
    ['derived title', {}, 'First sentence. Second'],
  ])('shows the explicit title or the derived one: %s', (_name, meta, expected) => {
    render(draft({content: 'First sentence. Second', meta}));
    expect(screen.getByTestId('youtube-preview-title').textContent).toBe(expected);
  });

  it('keeps a long description inside the preview card, scrolling instead of growing', async () => {
    const description = `Full description\n${`https://example.com/${'a'.repeat(100)}\n`.repeat(35)}`;
    const view = render(draft({meta: {description}}));
    await openDescription(view);
    const text = screen.getByTestId('youtube-preview-description');
    expect(text.textContent).toContain('Full description');
    expect(text.className).toContain('max-h-32');
    expect(text.className).toContain('overflow-y-auto');
    expect(text.className).toContain('break-words');
    expect(screen.getByTestId('youtube-preview').contains(text)).toBe(true);
  });
});

describe('editing the YouTube description', () => {
  it('counts UTF-8 bytes, flags the 5001st and saves only this post, leaving its text alone', async () => {
    const view = render(draft({meta: {description: 'Channel 1'}}));
    expect(field('youtube-description').value).toBe('Channel 1');
    fill('youtube-description', 'é'.repeat(2500));
    expect(screen.getByTestId('youtube-description-count').textContent).toBe('5000 / 5000 bytes');
    expect(field('youtube-description').getAttribute('aria-invalid')).toBeNull();
    fill('youtube-description', 'é'.repeat(2501));
    expect(screen.getByTestId('youtube-description-count').textContent).toBe('5002 / 5000 bytes');
    expect(field('youtube-description').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getAllByText('The YouTube description must not exceed 5,000 bytes.').length).toBeGreaterThan(0);

    const description = 'First channel description 😀 ação\nhttps://example.com\nif (a < b && c > d) {}';
    fill('youtube-description', description);
    expect(field('youtube-description').getAttribute('aria-invalid')).toBeNull();
    await openDescription(view);
    expect(screen.getByTestId('youtube-preview-description').textContent).toBe(description);
    const destination = await submitted(view);
    expect(destination.meta.description).toBe(description);
    expect(destination.content).toBe('Short title');
  });

  it('restores the fallback to the post text when the description is cleared', async () => {
    const view = render(draft({meta: {description: 'Channel 1'}}));
    fill('youtube-description', '');
    // The row stays while it is edited, as TryPost's does.
    expect(screen.getByTestId('youtube-description')).toBeTruthy();
    await openDescription(view);
    expect(screen.getByTestId('youtube-preview-description').textContent).toBe('Short title');
    const destination = await submitted(view);
    expect(destination.meta.description ?? null).toBeNull();
  });

  it('has no description row for a post written here: its text is the description', () => {
    render(draft());
    expect(screen.queryByTestId('youtube-description')).toBeNull();
  });
});
