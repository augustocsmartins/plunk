import {screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {resetUploadSlots} from '../../../lib/media/uploadClient';
import {composerSlots} from '../composer/composerSlots';
import {account, image, ig1, renderComposer, setupDom} from './composerFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: true}, storage: {s3Enabled: true, heic: false, mediaTransformBaseUrl: null}}}})}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
const photo = (id: string, extra = {}) => image(id, {path: `plunk/studio/${id}.jpg`, size: 1000, meta: {width: 1080, height: 1350}, ...extra});
const reelVideo = {id: 'v1', url: 'https://m.test/v1.mp4', path: 'plunk/studio/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', size: 1000, meta: {width: 1080, height: 1920, duration: 12}};
const post = (media: unknown[], extra = {}) => ({id: 'p1', content: 'Caption', media: media as never[], scheduled_at: null, status: 'draft', social_account_id: 'ig1', content_type: 'instagram_feed', meta: {}, label_ids: [], ...extra});
const open = (media: unknown[], extra = {}, props: Parameters<typeof renderComposer>[0] = {}) => {
  resetUploadSlots();
  return renderComposer({slots, socialAccounts: [ig1], initialPost: post(media, extra), postId: 'p1', ...props});
};
type SavedItem = {meta: {alt_text?: string; user_tags?: unknown; cover_offset_ms?: number}};
const saved = (onSubmit: ReturnType<typeof renderComposer>['onSubmit']) => onSubmit.mock.calls[0]![0].destinations[0]!.media as unknown as SavedItem[];
const dialog = () => screen.getByTestId('media-editor-dialog');

function setRange(element: HTMLElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event('input', {bubbles: true}));
  element.dispatchEvent(new Event('change', {bubbles: true}));
}

// Ported from TryPost: tests/Browser/MediaEditorTest.php and ChannelMediaIssueTest.php (alt text, people, cover; canvas and pointer steps are in the manual script).
describe('the media editor', () => {
  it('an Instagram feed post offers Edit, Alt Text and Tag People on an image tile', () => {
    open([photo('a')]);
    expect(screen.getByTestId('composer-ig1-edit-0')).toBeTruthy();
    expect(screen.getByTestId('composer-ig1-alt-0')).toBeTruthy();
    expect(screen.getByTestId('composer-ig1-tag-0')).toBeTruthy();
  });

  it('the ALT button opens the editor on the Alt Text segment', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    expect(screen.getByTestId('media-editor-tab-alt').getAttribute('data-state')).toBe('active');
    expect(within(dialog()).getByText('Add a description')).toBeTruthy();
  });

  it('saves alt text on the selected slide of a carousel', async () => {
    const {user, onSubmit} = open([photo('a'), photo('b')]);
    await user.click(screen.getByTestId('composer-ig1-alt-1'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'The second slide');
    await user.click(screen.getByTestId('media-editor-apply'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(saved(onSubmit).map(item => item.meta.alt_text)).toEqual([undefined, 'The second slide']);
  });

  it('one apply saves edits made to several images', async () => {
    const {user, onSubmit} = open([photo('a'), photo('b')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'First');
    await user.click(screen.getByTestId('media-editor-item-1'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'Second');
    expect(screen.getByTestId('media-editor-apply').textContent).toBe('Apply changes to 2 items');
    await user.click(screen.getByTestId('media-editor-apply'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(saved(onSubmit).map(item => item.meta.alt_text)).toEqual(['First', 'Second']);
  });

  it('Cancel discards the edits', async () => {
    const {user, onSubmit} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'Never saved');
    await user.click(screen.getByTestId('media-editor-cancel'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(saved(onSubmit)[0]!.meta.alt_text).toBeUndefined();
  });

  it('Apply waits for a change', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    expect((screen.getByTestId('media-editor-apply') as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByTestId('media-editor-alt-text'), 'x');
    expect((screen.getByTestId('media-editor-apply') as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the alt text counter against the network limit', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'abc');
    expect(screen.getByTestId('media-editor-alt-counter').textContent).toBe('3 / 1000');
  });

  it('generates alt text with AI for a post image when AI is enabled', async () => {
    mocks.fetch.mockReset();
    mocks.fetch.mockResolvedValue({success: true, data: {alt_text: 'A dog on a beach'}});
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.click(screen.getByTestId('media-editor-alt-generate'));
    await waitFor(() => expect((screen.getByTestId('media-editor-alt-text') as HTMLTextAreaElement).value).toBe('A dog on a beach'));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/posts/ai/alt-text', {media_id: 'a'});
  });

  it('says so when alt text could not be generated', async () => {
    mocks.fetch.mockReset();
    mocks.fetch.mockRejectedValue(new Error('down'));
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.click(screen.getByTestId('media-editor-alt-generate'));
    expect((await screen.findByTestId('media-editor-alt-error')).textContent).toBe('Could not generate alt text. Please try again.');
  });
});

describe('tagging people', () => {
  const place = async (user: ReturnType<typeof renderComposer>['user'], name: string, x = 100, y = 100, width = 400) => {
    await user.click(screen.getByTestId('media-editor-tagging-toggle'));
    const stage = screen.getByTestId('media-editor-stage');
    stage.getBoundingClientRect = () => ({left: 0, top: 0, width, height: width, right: width, bottom: width, x: 0, y: 0, toJSON: () => ({})});
    stage.dispatchEvent(new MouseEvent('click', {bubbles: true, clientX: x, clientY: y}));
    await user.type(await screen.findByTestId('media-editor-tag-input'), name);
    await user.click(screen.getByTestId('media-editor-tag-save'));
  };

  it('saves the people tagged on an Instagram image with their position', async () => {
    const {user, onSubmit} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-tag-0'));
    await place(user, '@ana', 100, 200);
    expect(screen.getByTestId('media-editor-tag-ana').textContent).toBe('@ana');
    await user.click(screen.getByTestId('media-editor-apply'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(saved(onSubmit)[0]!.meta.user_tags).toEqual([{username: 'ana', x: 0.25, y: 0.5}]);
  });

  it('rejects an invalid username and removing one tag keeps the others', async () => {
    const {user} = open([photo('a', {meta: {width: 1080, height: 1350, user_tags: [{username: 'ana', x: 0.1, y: 0.1}, {username: 'bia', x: 0.5, y: 0.5}]}})]);
    await user.click(screen.getByTestId('composer-ig1-tag-0'));
    await place(user, 'not valid!');
    expect((await screen.findByTestId('media-editor-tag-invalid')).textContent).toBe('Enter a valid Instagram username.');
    await user.click(screen.getByTestId('media-editor-tag-cancel'));
    await user.click(screen.getByTestId('media-editor-tag-remove-ana'));
    expect(screen.queryByTestId('media-editor-tag-ana')).toBeNull();
    expect(screen.getByTestId('media-editor-tag-bia')).toBeTruthy();
  });

  it('only takes tags while tagging, and switching tabs ends tagging mode', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-tag-0'));
    expect(screen.getByTestId('media-editor-stage').getAttribute('data-tagging')).toBe('false');
    await user.click(screen.getByTestId('media-editor-tagging-toggle'));
    expect(screen.getByTestId('media-editor-stage').getAttribute('data-tagging')).toBe('true');
    await user.click(screen.getByTestId('media-editor-tab-alt'));
    await user.click(screen.getByTestId('media-editor-tab-tags'));
    expect(screen.getByTestId('media-editor-stage').getAttribute('data-tagging')).toBe('false');
  });

  it('at 20 tags tagging cannot start', async () => {
    const tags = Array.from({length: 20}, (_, index) => ({username: `user${index}`, x: 0.1, y: 0.1}));
    const {user} = open([photo('a', {meta: {width: 1080, height: 1350, user_tags: tags}})]);
    await user.click(screen.getByTestId('composer-ig1-tag-0'));
    expect((screen.getByTestId('media-editor-tagging-toggle') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('media-editor-tags-limit').textContent).toBe('Instagram allows up to 20 tags per image.');
  });

  it('moves a tag to a new position', async () => {
    const {user, onSubmit} = open([photo('a', {meta: {width: 1080, height: 1350, user_tags: [{username: 'ana', x: 0.1, y: 0.1}]}})]);
    await user.click(screen.getByTestId('composer-ig1-tag-0'));
    await user.click(screen.getByTestId('media-editor-tag-move-ana'));
    expect(screen.getByText('Click the image to place @ana.')).toBeTruthy();
    const stage = screen.getByTestId('media-editor-stage');
    stage.getBoundingClientRect = () => ({left: 0, top: 0, width: 200, height: 200, right: 200, bottom: 200, x: 0, y: 0, toJSON: () => ({})});
    stage.dispatchEvent(new MouseEvent('click', {bubbles: true, clientX: 100, clientY: 50}));
    await user.click(screen.getByTestId('media-editor-tag-save'));
    await user.click(screen.getByTestId('media-editor-apply'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(saved(onSubmit)[0]!.meta.user_tags).toEqual([{username: 'ana', x: 0.5, y: 0.25}]);
  });
});

describe('the video thumbnail', () => {
  const reel = {content_type: 'instagram_reel'};

  it('a reel video gets a Thumbnail segment whose frame is saved as the cover offset', async () => {
    const {user, onSubmit} = open([reelVideo], reel);
    await user.click(screen.getByTestId('composer-ig1-edit-0'));
    expect(screen.getByTestId('media-editor-tab-thumbnail').getAttribute('data-state')).toBe('active');
    setRange(screen.getByTestId('media-editor-cover-offset'), '3500');
    expect(screen.getByTestId('media-editor-cover-value').textContent).toContain('0:03.5');
    await user.click(screen.getByTestId('media-editor-apply'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(saved(onSubmit)[0]!.meta.cover_offset_ms).toBe(3500);
  });

  it('a video offers no people tags', async () => {
    const {user} = open([reelVideo], reel);
    await user.click(screen.getByTestId('composer-ig1-edit-0'));
    const tabs = screen.queryAllByTestId(/^media-editor-tab-/).map(node => node.getAttribute('data-testid'));
    expect(tabs).toContain('media-editor-tab-thumbnail');
    expect(tabs).not.toContain('media-editor-tab-tags');
  });

  it('a reel video can take an uploaded image as its cover', async () => {
    const {user} = open([reelVideo], reel);
    await user.click(screen.getByTestId('composer-ig1-edit-0'));
    await user.click(screen.getByTestId('media-editor-cover-source-image'));
    expect(screen.getByText('Your video shows this image as its cover. Use a 9:16 image so nothing gets cut off.')).toBeTruthy();
    expect(screen.getByTestId('media-editor-cover-file')).toBeTruthy();
  });

  it('shows the picked cover on the media tile', () => {
    open([{...reelVideo, meta: {...reelVideo.meta, cover: photo('cover'), cover_source: 'image'}}], reel);
    expect(screen.getByAltText('v1.mp4').getAttribute('src')).toBe('https://m.test/cover.jpg');
  });

  it('step 1 tiles of a post for several networks offer no editor', async () => {
    const {user} = renderComposer({slots, socialAccounts: [ig1, account('fb1', 'FACEBOOK')], initialDraft: {content: 'x', media: [photo('a')], scheduled_at: null, label_ids: []}});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.click(screen.getByTestId('composer-account-option-fb1'));
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('composer-base-edit-0')).toBeNull();
    expect(screen.queryByTestId('composer-base-alt-0')).toBeNull();
  });
});

describe('editing pixels', () => {
  it('media is edited only once a channel is selected', async () => {
    const {user} = renderComposer({slots, socialAccounts: [ig1], initialDraft: {content: 'x', media: [photo('a')], scheduled_at: null, label_ids: []}});
    expect(screen.queryByTestId('composer-base-edit-0')).toBeNull();
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('composer-ig1-edit-0')).toBeTruthy();
  });

  it('center and reset only enable once the geometry changes', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-edit-0'));
    expect((screen.getByTestId('media-editor-reset') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('media-editor-center') as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByTestId('media-editor-rotate-right'));
    expect((screen.getByTestId('media-editor-reset') as HTMLButtonElement).disabled).toBe(false);
    await user.click(screen.getByTestId('media-editor-reset'));
    expect((screen.getByTestId('media-editor-reset') as HTMLButtonElement).disabled).toBe(true);
  });

  it('filter intensity shows for a filter, not for the original', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-edit-0'));
    expect(screen.queryByTestId('media-editor-filter-intensity')).toBeNull();
    await user.click(screen.getByTestId('media-editor-filter-sepia'));
    expect(screen.getByTestId('media-editor-filter-intensity')).toBeTruthy();
    expect((screen.getByTestId('media-editor-image') as HTMLElement).style.filter).toContain('sepia(1)');
    await user.click(screen.getByTestId('media-editor-filter-original'));
    expect(screen.queryByTestId('media-editor-filter-intensity')).toBeNull();
  });

  it('lists the crop presets the post type offers, after Freeform and Original', async () => {
    const {user} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-edit-0'));
    const presets = screen.getAllByTestId(/^media-editor-preset-/).map(node => node.getAttribute('data-testid'));
    expect(presets.slice(0, 2)).toEqual(['media-editor-preset-freeform', 'media-editor-preset-original']);
    expect(presets.length).toBeGreaterThan(2);
  });
});

// Ported from TryPost: tests/Browser/ComposerUnsavedChangesTest.php (closing an edited post after the media editor).
describe('closing an edited post after the media editor', () => {
  it('an edit applied in the media editor asks before closing', async () => {
    const {user, onOpenChange} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'A new description');
    await user.click(screen.getByTestId('media-editor-apply'));
    await user.click(screen.getByTestId('composer-close'));
    expect(screen.getByTestId('composer-unsaved-discard')).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('opening the media editor and cancelling it closes without asking', async () => {
    const {user, onOpenChange} = open([photo('a')]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.click(screen.getByTestId('media-editor-cancel'));
    await user.click(screen.getByTestId('composer-close'));
    expect(screen.queryByTestId('composer-unsaved-discard')).toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('an edit undone in the media editor closes without asking', async () => {
    const {user, onOpenChange} = open([photo('a', {meta: {width: 1080, height: 1350, alt_text: 'Saved text'}})]);
    await user.click(screen.getByTestId('composer-ig1-alt-0'));
    await user.clear(screen.getByTestId('media-editor-alt-text'));
    await user.type(screen.getByTestId('media-editor-alt-text'), 'Saved text');
    expect((screen.getByTestId('media-editor-apply') as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByTestId('media-editor-cancel'));
    await user.click(screen.getByTestId('composer-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
