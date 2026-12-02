import {fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {installDomShims} from '../../__tests__/libraryFixtures';
import {ComposerNetworkSettings} from '../network-settings/ComposerNetworkSettings';

const fetchMock = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({warning: vi.fn()}));
vi.mock('../../../../lib/network', () => ({network: {fetch: fetchMock}}));
vi.mock('sonner', () => ({toast}));

installDomShims();

const tt1 = account('tt1', 'TIKTOK');
const CREATOR = {can_post: true, creator_nickname: 'Paulo', creator_username: 'paulo', creator_avatar_url: null, privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], comment_disabled: false, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: null};
const clip = (duration: number) => ({id: 'v1', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', meta: {duration}});

function mount(props: {contentType?: string; meta?: Record<string, unknown>; media?: unknown[]; creator?: Record<string, unknown> | 'fails'; issues?: Array<{field: string; message: string}>} = {}) {
  fetchMock.mockImplementation(async () => {
    if (props.creator === 'fails') throw new Error('502');
    return {success: true, data: {...CREATOR, ...(props.creator ?? {})}};
  });
  const onMeta = vi.fn();
  const view = render(<ComposerNetworkSettings workspaceId="studio" account={tt1} contentType={props.contentType ?? 'tiktok_video'} media={(props.media ?? []) as never} meta={props.meta ?? {}} issues={(props.issues ?? []) as never} onMeta={onMeta} />);
  const rerender = (meta: Record<string, unknown>) => view.rerender(<ComposerNetworkSettings workspaceId="studio" account={tt1} contentType={props.contentType ?? 'tiktok_video'} media={(props.media ?? []) as never} meta={meta} issues={[]} onMeta={onMeta} />);
  return {onMeta, rerender};
}
const select = () => screen.getByTestId('tiktok-privacy-level') as HTMLSelectElement;
const optionNames = () => [...select().options].filter(option => !option.disabled || option.value !== '').map(option => option.value);

beforeEach(() => {
  fetchMock.mockReset();
  toast.warning.mockReset();
});

// Ported from TryPost: resources/js/components/posts/editor/TikTokSettings.vue (the panel) and tests/Browser/ComposerChannelSettingsTest.php (the TikTok cases).
describe('the visibility', () => {
  it('has no default: the placeholder shows until the creator picks, and the pick is saved', async () => {
    const {onMeta} = mount();
    expect(select().value).toBe('');
    expect(select().options[0]!.textContent).toBe('Select who can view this post');
    await waitFor(() => expect(optionNames()).toEqual(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']));
    fireEvent.change(select(), {target: {value: 'SELF_ONLY'}});
    expect(onMeta).toHaveBeenCalledWith({privacy_level: 'SELF_ONLY'});
  });

  it('asks TikTok for the creator of the channel, and lists the four static choices when TikTok does not answer', async () => {
    mount({creator: 'fails'});
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('GET', '/workspaces/studio/social-channels/tt1/tiktok-creator-info'));
    expect(optionNames()).toEqual(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY']);
  });

  it('shows the message of the rule it breaks until a choice is made', () => {
    mount({issues: [{field: 'meta.privacy_level', message: 'TikTok privacy level is required when publishing.'}]});
    expect(screen.getByRole('alert').textContent).toBe('TikTok privacy level is required when publishing.');
    expect(select().getAttribute('aria-invalid')).toBe('true');
  });

  it('shows "Only me" disabled on branded content, says why, and shows the pick', () => {
    mount({meta: {privacy_level: 'PUBLIC_TO_EVERYONE', disclose: true, brand_content_toggle: true}});
    const only = [...select().options].find(option => option.value === 'SELF_ONLY')!;
    expect(only.disabled).toBe(true);
    expect(only.title).toBe('Branded content visibility cannot be set to private.');
    expect(select().value).toBe('PUBLIC_TO_EVERYONE');
    expect(screen.getByTestId('tiktok-branded-private-warning').textContent).toBe('Branded content visibility cannot be set to private.');
  });

  it('is cleared, with a warning, when Branded content is turned on over "Only me"', async () => {
    const {onMeta} = mount({meta: {privacy_level: 'SELF_ONLY', disclose: true}});
    fireEvent.click(screen.getByTestId('tiktok-brand-content'));
    expect(onMeta).toHaveBeenCalledWith({privacy_level: null, disclose: true, brand_content_toggle: true});
    expect(toast.warning).toHaveBeenCalledWith('Privacy was cleared because Branded Content cannot be private.');
  });
});

describe('the interactions', () => {
  it('read as full sentences, with Duet and Stitch on a video only', () => {
    mount();
    const rows = screen.getAllByTestId('channel-settings-rows').map(section => section.textContent).join(' ');
    for (const text of ['Allow comments', 'Allow Duet', 'Allow Stitch']) expect(rows).toContain(text);
    expect(screen.queryByTestId('tiktok-posting-to')).toBeNull();
  });

  it('save what is checked', () => {
    const {onMeta} = mount();
    fireEvent.click(screen.getByTestId('tiktok-allow-comments'));
    expect(onMeta).toHaveBeenCalledWith({allow_comments: true});
  });

  it('turned off in TikTok cannot be turned on, say so, and are forced off in the post', async () => {
    const {onMeta} = mount({meta: {allow_comments: true, allow_duet: true}, creator: {comment_disabled: true, duet_disabled: true}});
    await waitFor(() => expect(onMeta).toHaveBeenCalledWith({allow_comments: false, allow_duet: false}));
    expect(screen.getByTestId('tiktok-allow-comments').hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('tiktok-allow-comments').closest('label')!.title).toBe('Turned off in your TikTok account settings');
    expect(screen.getByTestId('tiktok-allow-stitch').hasAttribute('disabled')).toBe(false);
  });

  it('offer no Duet or Stitch on a photo, which adds music instead', () => {
    const {onMeta} = mount({contentType: 'tiktok_photo', media: [image('p1')]});
    expect(screen.queryByTestId('tiktok-allow-duet')).toBeNull();
    expect(screen.queryByTestId('tiktok-allow-stitch')).toBeNull();
    expect(screen.getByTestId('tiktok-auto-add-music').getAttribute('data-state')).toBe('unchecked');
    fireEvent.click(screen.getByTestId('tiktok-auto-add-music'));
    expect(onMeta).toHaveBeenCalledWith({auto_add_music: true});
  });

  it('offer no auto-added music on a video', () => {
    mount();
    expect(screen.queryByTestId('tiktok-auto-add-music')).toBeNull();
  });
});

describe('the length of the video', () => {
  it('is warned about when it is longer than the creator may post', async () => {
    mount({media: [clip(125.4)], creator: {max_video_post_duration_sec: 60}});
    const warning = await screen.findByTestId('tiktok-max-duration');
    expect(warning.textContent).toBe('Video is 126 s long but this account can only post videos up to 60 s.');
  });

  it('is not warned about when it fits, and never on a photo post', async () => {
    mount({media: [clip(30)], creator: {max_video_post_duration_sec: 60}});
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('tiktok-max-duration')).toBeNull();
  });
});

describe('the disclosure of a commercial post', () => {
  it('is off, with no label, until it is turned on', () => {
    mount();
    expect(screen.getByTestId('tiktok-disclose').getAttribute('data-state')).toBe('unchecked');
    expect(screen.queryByTestId('tiktok-brand-organic')).toBeNull();
    expect(screen.queryByTestId('tiktok-compliance-incomplete')).toBeNull();
  });

  it('asks which kind it is, and says it is incomplete until one is chosen', () => {
    const {onMeta} = mount({meta: {disclose: true}});
    expect(screen.getByTestId('tiktok-compliance-incomplete').textContent).toBe('You need to indicate if your content promotes yourself, a third party, or both.');
    fireEvent.click(screen.getByTestId('tiktok-brand-organic'));
    expect(onMeta).toHaveBeenCalledWith({disclose: true, brand_organic_toggle: true});
  });

  it('labels the post as it will be: "Promotional content", or "Paid partnership" for branded content', () => {
    const {rerender} = mount({meta: {disclose: true, brand_organic_toggle: true}});
    expect(within(screen.getByTestId('tiktok-promotional-label')).getByText('Your photo/video will be labeled as "Promotional content".')).toBeTruthy();
    rerender({disclose: true, brand_organic_toggle: true, brand_content_toggle: true});
    expect(within(screen.getByTestId('tiktok-promotional-label')).getByText('Your photo/video will be labeled as "Paid partnership".')).toBeTruthy();
  });

  it('clears its two choices when it is turned off', () => {
    const {onMeta} = mount({meta: {disclose: true, brand_content_toggle: true}});
    fireEvent.click(screen.getByTestId('tiktok-disclose'));
    expect(onMeta).toHaveBeenCalledWith({disclose: false, brand_organic_toggle: false, brand_content_toggle: false});
  });
});

describe('the footer', () => {
  it('names the Music Usage Confirmation and what happens after posting, and the Branded Content Policy only on branded content', () => {
    const {rerender} = mount();
    const footer = screen.getByTestId('tiktok-compliance');
    const links = () => within(footer).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href'), link.getAttribute('rel')]);
    expect(links()).toEqual([['Music Usage Confirmation', 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en', 'noopener noreferrer']]);
    expect(footer.textContent).toContain('After publishing, it may take a few minutes');
    rerender({disclose: true, brand_content_toggle: true});
    expect(links().map(link => link[0])).toEqual(['Branded Content Policy', 'Music Usage Confirmation']);
    expect(links()[0]![1]).toBe('https://www.tiktok.com/legal/page/global/bc-policy/en');
    expect(footer.textContent).toContain("By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation");
  });
});
