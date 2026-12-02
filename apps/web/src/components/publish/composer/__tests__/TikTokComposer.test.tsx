import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {account, image as fixtureImage} from '../../../../lib/composer/__fixtures__';
import {renderComposer, setupDom} from '../../__tests__/composerFixtures';
import {composerSlots} from '../composerSlots';

// TikTok is switched on in stage 5's last step (H1); the composer rules read the table when the module loads.
vi.mock('../../../../../../../packages/shared/dist/post-networks-enabled.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../../../../../packages/shared/dist/post-networks-enabled.js')>();
  return {...original, NETWORKS_ENABLED: {...original.NETWORKS_ENABLED, TIKTOK: true}};
});
vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn(async () => ({success: true, data: {can_post: true, creator_nickname: null, creator_username: null, creator_avatar_url: null, privacy_level_options: [], comment_disabled: false, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: null}}))}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const tt1 = account('tt1', 'TIKTOK', {display_name: 'Tik Toker', username: 'tiktoker', content_types: ['tiktok_video', 'tiktok_photo'], live: true, waits_for_live_data: true, max_content_length: 2200});
const clip = (id = 'v1') => ({id, path: `medias/${id}.mp4`, url: `https://m.test/${id}.mp4`, type: 'video' as const, mime_type: 'video/mp4', original_filename: `${id}.mp4`, meta: {width: 1080, height: 1920, duration: 20}});
const image = (id: string) => ({...fixtureImage(id), path: `medias/${id}.jpg`, meta: {width: 1080, height: 1350}});
const slots = composerSlots();
const draft = (overrides: Record<string, unknown> = {}) => ({id: 'p1', content: 'A short clip', media: [clip()], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'tt1', content_type: 'tiktok_video', meta: {privacy_level: 'SELF_ONLY'}, label_ids: [], ...overrides});
const render = (initialPost = draft()) => renderComposer({slots, socialAccounts: [tt1], initialPost, postId: 'p1'});
/** Submits, and says why when the composer held the post back. */
const submitted = async (view: ReturnType<typeof render>) => {
  await view.user.click(screen.getByTestId('composer-submit'));
  if (view.onSubmit.mock.calls.length === 0) throw new Error(`blocked: ${screen.queryByTestId('composer-tt1-issues')?.textContent}`);
  return view.onSubmit.mock.calls[0]![0].destinations[0]!;
};

// Ported from TryPost: tests/Browser/ComposerChannelSettingsTest.php (the TikTok cases that need the composer around the panel).
describe('the TikTok card of the composer', () => {
  it('has the AI label as the last row of its settings, and saves is_aigc', async () => {
    const view = render();
    const sections = await screen.findAllByTestId('channel-settings-rows');
    expect(within(sections.at(-1)!).getByTestId('tiktok-ai-generated')).toBeTruthy();
    const label = screen.getByTestId('tiktok-ai-generated');
    expect(label.getAttribute('aria-checked')).toBe('false');
    await view.user.click(label);
    expect(label.getAttribute('aria-checked')).toBe('true');
    expect((await submitted(view)).meta.is_aigc).toBe(true);
  });

  it('offers no post type choice: photos make a photo post and a video a video post', async () => {
    const view = render(draft({media: [image('p1'), image('p2')], content_type: 'tiktok_photo'}));
    await screen.findByTestId('tiktok-privacy-level');
    expect(screen.queryByTestId('composer-type-tt1-tiktok_video')).toBeNull();
    expect(screen.queryByTestId('composer-type-tt1-tiktok_photo')).toBeNull();
    expect(screen.getByTestId('tiktok-auto-add-music').getAttribute('data-state')).toBe('unchecked');
    await view.user.click(screen.getByTestId('tiktok-auto-add-music'));
    expect((await submitted(view)).meta.auto_add_music).toBe(true);
  });

  it.each([
    ['photos and a video', () => [image('p1'), clip()], "Images and a video can't be combined in the same post."],
    ['two videos', () => [clip('v1'), clip('v2')], 'This post type accepts up to 1 media files (you have 2).'],
  ])('takes photos or a single video, never both, and says so in its card (%s)', async (_name, media, message) => {
    render(draft({media: media()}));
    const issues = await screen.findByTestId('composer-tt1-issues');
    expect(issues.textContent).toContain(message);
  });

  it('saves the privacy the creator picked, and refuses to schedule without one', async () => {
    const view = render(draft({meta: {}}));
    await view.user.click(screen.getByTestId('composer-submit'));
    expect(view.onSubmit).not.toHaveBeenCalled();
    fireEvent.change(await screen.findByTestId('tiktok-privacy-level'), {target: {value: 'PUBLIC_TO_EVERYONE'}});
    expect((await submitted(view)).meta.privacy_level).toBe('PUBLIC_TO_EVERYONE');
  });
});
