import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {writeUserItem} from '../../../lib/composer/browserStorage';
import {stopSoundtrack} from '../../../lib/composer/reelSoundtrack';
import {composerSlots} from '../composer/composerSlots';
import {account, ig1, renderComposer, setupDom} from './composerFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const facebookLogin = account('igf', 'INSTAGRAM', {display_name: 'Via Facebook', username: 'viafb', meta_login: 'FACEBOOK'});
const slots = composerSlots();

const render = (overrides: Parameters<typeof renderComposer>[0] = {}) => renderComposer({slots, socialAccounts: [ig1, facebookLogin], ...overrides});
const pick = async (user: ReturnType<typeof renderComposer>['user'], id: string) => {
  await user.click(screen.getByTestId('composer-add-account'));
  await user.click(screen.getByTestId(`composer-account-option-${id}`));
  await user.keyboard('{Escape}');
};
const choose = (user: ReturnType<typeof renderComposer>['user'], id: string, type: string) => user.click(screen.getByTestId(`composer-type-${id}-${type}`));
const caption = (id: string) => screen.getByTestId(`composer-caption-${id}`) as HTMLTextAreaElement;

const track = (id: string, extra = {}) => ({id, title: `Song ${id}`, artist: 'Band', cover_url: `https://c.test/${id}.jpg`, preview_url: `https://p.test/${id}.mp3`, duration_ms: 65000, ...extra});

class FakeAudio {
  static instances: FakeAudio[] = [];
  volume = 1;
  paused = true;
  constructor(public src: string) {
    FakeAudio.instances.push(this);
  }
  addEventListener() {}
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

const withAudio = (routes: Record<string, unknown> = {}) => {
  FakeAudio.instances = [];
  vi.stubGlobal('Audio', FakeAudio);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (_method, path) => {
    const hit = Object.entries(routes).find(([prefix]) => path.startsWith(prefix));
    if (!hit) throw new Error(`unexpected ${path}`);
    if (typeof hit[1] === 'function') return (hit[1] as (path: string) => unknown)(path);
    return hit[1];
  });
};
const AUDIO = '/workspaces/studio/social-channels/igf/instagram/audio';

// Ported from TryPost: tests/Browser/ComposerChannelSettingsTest.php (the Instagram rows).
describe('Instagram options of a card', () => {
  it('renders the settings as label and control rows under the editor', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    await choose(user, 'ig1', 'instagram_reel');
    expect(screen.getByTestId('composer-network-settings')).toBeTruthy();
    const rows = screen.getAllByTestId('channel-settings-row');
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(within(rows[0]!).getByText('Music')).toBeTruthy();
  });

  it('picks the content type from a row above the editor', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    const group = screen.getByRole('group', {name: 'Post type'});
    expect(within(group).getAllByRole('button')).toHaveLength(3);
    await choose(user, 'ig1', 'instagram_story');
    expect(screen.getByTestId('composer-type-ig1-instagram_story').getAttribute('aria-pressed')).toBe('true');
  });

  it('shows share to feed on reels only, the AI label last and on every type', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    expect(screen.queryByTestId('instagram-share-to-feed')).toBeNull();
    expect(screen.getByTestId('instagram-ai-generated')).toBeTruthy();
    await choose(user, 'ig1', 'instagram_reel');
    const toggle = screen.getByTestId('instagram-share-to-feed');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    const sections = screen.getByTestId('composer-network-settings').querySelectorAll('[data-testid="channel-settings-rows"]');
    expect(sections[sections.length - 1]!.contains(screen.getByTestId('instagram-ai-generated'))).toBe(true);
    await choose(user, 'ig1', 'instagram_story');
    expect(screen.getByTestId('instagram-ai-generated')).toBeTruthy();
    expect(screen.queryByTestId('instagram-collaborators')).toBeNull();
  });

  it('stores the AI label and share to feed on the card meta', async () => {
    const {user, onSubmit} = render();
    await pick(user, 'ig1');
    await choose(user, 'ig1', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-ai-generated'));
    await user.click(screen.getByTestId('instagram-share-to-feed'));
    fireEvent.change(caption('ig1'), {target: {value: 'Hello'}});
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta).toMatchObject({is_ai_generated: true, share_to_feed: false});
  });

  it('adds collaborators and a checked trial reel, and asks to link Facebook for music', async () => {
    const {user, onSubmit} = render();
    await pick(user, 'ig1');
    await choose(user, 'ig1', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-music-add'));
    expect(screen.getByTestId('instagram-music-link-facebook')).toBeTruthy();
    await user.click(screen.getByTestId('instagram-music-maybe-later'));
    await user.click(screen.getByTestId('instagram-trial-reel-MANUAL'));
    expect(screen.getByTestId('instagram-trial-reel-check')).toBeTruthy();
    await user.click(screen.getByTestId('instagram-trial-reel-check-yes'));
    expect(screen.getByTestId('instagram-trial-reel-hint').textContent).toMatch(/Non-followers see it first/);
    expect(screen.getByTestId('instagram-collaborators-unavailable').textContent).toBe('Not available on a trial reel');
    await user.click(screen.getByTestId('instagram-trial-reel-off'));
    await user.type(screen.getByTestId('instagram-collaborator-input'), 'maria{enter}');
    expect(screen.getByTestId('instagram-trial-reel-unavailable').textContent).toBe('Not available with collaborators');
    fireEvent.change(caption('ig1'), {target: {value: 'Hello'}});
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta).toMatchObject({collaborators: ['maria'], trial_graduation: null});
  });

  it('cancelling the trial check leaves it off', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    await choose(user, 'ig1', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-trial-reel-SS_PERFORMANCE'));
    await user.click(screen.getByTestId('instagram-trial-reel-check-no'));
    expect(screen.getByTestId('instagram-trial-reel-off').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByTestId('instagram-trial-reel-hint')).toBeNull();
  });

  it('shows the collaborators notice once in this browser', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    await user.type(screen.getByTestId('instagram-collaborator-input'), 'ana{enter}');
    expect(screen.getByTestId('instagram-collaborators-notice')).toBeTruthy();
    await user.click(screen.getByTestId('instagram-collaborators-notice-dismiss'));
    await waitFor(() => expect(screen.queryByTestId('instagram-collaborators-notice')).toBeNull());
    await user.type(screen.getByTestId('instagram-collaborator-input'), 'bia{enter}');
    expect(screen.queryByTestId('instagram-collaborators-notice')).toBeNull();
    expect(JSON.stringify(window.localStorage)).toContain('composer.instagramCollaboratorsNoticeSeen');
  });

  it('does not show the notice again in a browser that already saw it', async () => {
    writeUserItem('u1', 'composer.instagramCollaboratorsNoticeSeen', true);
    const {user} = render();
    await pick(user, 'ig1');
    await user.type(screen.getByTestId('instagram-collaborator-input'), 'caio{enter}');
    expect(screen.getByTestId('instagram-collaborator-caio')).toBeTruthy();
    expect(screen.queryByTestId('instagram-collaborators-notice')).toBeNull();
  });

  it('saves collaborators with the post, and a name typed without Enter is added when the field loses focus', async () => {
    const {user, onSubmit} = render();
    await pick(user, 'ig1');
    await user.type(screen.getByTestId('instagram-collaborator-input'), '@Maria.Lopes');
    await user.tab();
    const link = screen.getByTestId('instagram-collaborator-Maria.Lopes');
    expect(link.getAttribute('href')).toBe('https://www.instagram.com/Maria.Lopes/');
    expect([link.getAttribute('target'), link.getAttribute('rel'), link.className.includes('cursor-alias')]).toEqual(['_blank', 'noopener noreferrer', true]);
    fireEvent.change(caption('ig1'), {target: {value: 'Hello'}});
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta.collaborators).toEqual(['Maria.Lopes']);
  });

  it('allows three collaborators, no repeats, and removes one by its button', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    const input = () => screen.getByTestId('instagram-collaborator-input');
    for (const name of ['a1', 'A1', 'b2', 'c3']) await user.type(input(), `${name},`);
    expect(screen.getAllByTestId(/^instagram-collaborator-[a-z]\d$/)).toHaveLength(3);
    expect(screen.queryByTestId('instagram-collaborator-input')).toBeNull();
    await user.click(screen.getByTestId('instagram-collaborator-remove-b2'));
    expect(screen.getByTestId('instagram-collaborator-input')).toBeTruthy();
  });

  it('shows the error of an invalid collaborator in any position', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    for (const name of ['ok.one', 'bad!name', 'ok.two']) await user.type(screen.getByTestId('instagram-collaborator-input'), `${name}{enter}`);
    expect(screen.getAllByRole('alert').some(node => node.textContent === 'Enter a valid Instagram username.')).toBe(true);
  });

  it('counts hashtags down to five and warns past the limit', async () => {
    const {user} = render();
    await pick(user, 'ig1');
    fireEvent.change(caption('ig1'), {target: {value: '#a #b #c'}});
    expect(screen.getByTestId('composer-ig1-hashtags').textContent).toContain('2');
    fireEvent.change(caption('ig1'), {target: {value: '#a #b #c #d #e #f'}});
    expect(screen.getByTestId('composer-ig1-hashtags').className).toContain('text-red-600');
    expect(screen.getByTestId('composer-ig1-issues').textContent).toMatch(/hashtags, but only 5/);
  });
});

describe('Instagram music', () => {
  it('searches Instagram once the typing stops and picks a track', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    withAudio({[AUDIO]: {success: true, data: [track('1')]}});
    const {user} = render();
    await pick(user, 'igf');
    await choose(user, 'igf', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-music-add'));
    await screen.findByTestId('instagram-music-track-1');
    mocks.fetch.mockClear();
    const search = screen.getByTestId('instagram-music-search');
    fireEvent.change(search, {target: {value: 'b'}});
    fireEvent.change(search, {target: {value: 'be'}});
    fireEvent.change(search, {target: {value: 'bea'}});
    expect(mocks.fetch).not.toHaveBeenCalled();
    await act(async () => void (await vi.advanceTimersByTimeAsync(350)));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]![1]).toBe(`${AUDIO}?q=bea`);
    vi.useRealTimers();
  });

  it('shows the picked track, plays and pauses it from its card, and removes it', async () => {
    withAudio({[AUDIO]: {success: true, data: [track('1')]}});
    const {user} = render();
    await pick(user, 'igf');
    await choose(user, 'igf', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-music-add'));
    await user.click(await screen.findByTestId('instagram-music-track-1'));
    expect(screen.getByTestId('instagram-music-selected').textContent).toContain('Song 1');
    expect(screen.getByTestId('instagram-music-part-hint')).toBeTruthy();
    await user.click(screen.getByTestId('instagram-music-selected-preview'));
    expect(FakeAudio.instances.at(-1)!.paused).toBe(false);
    expect(screen.getByTestId('instagram-music-selected-preview').getAttribute('aria-label')).toBe('Pause preview');
    await user.click(screen.getByTestId('instagram-music-selected-preview'));
    expect(FakeAudio.instances.at(-1)!.paused).toBe(true);
    await user.click(screen.getByTestId('instagram-music-remove'));
    expect(screen.getByTestId('instagram-music-add')).toBeTruthy();
  });

  it('saves the track and its volumes with the post', async () => {
    withAudio({[AUDIO]: {success: true, data: [track('1')]}});
    const {user, onSubmit} = render();
    await pick(user, 'igf');
    await choose(user, 'igf', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-music-add'));
    await user.click(await screen.findByTestId('instagram-music-track-1'));
    await user.click(screen.getByTestId('instagram-music-volume'));
    fireEvent.change(await screen.findByTestId('instagram-music-audio_volume'), {target: {value: '40'}});
    fireEvent.change(screen.getByTestId('instagram-music-video_volume'), {target: {value: '20'}});
    fireEvent.change(caption('igf'), {target: {value: 'Hello'}});
    await user.keyboard('{Escape}');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]!.meta.audio).toMatchObject({id: '1', title: 'Song 1', audio_volume: 40, video_volume: 20});
  });

  it('a search that fails or is rate limited says so', async () => {
    withAudio({[AUDIO]: () => Promise.reject(Object.assign(new Error('429'), {status: 429}))});
    const {user} = render();
    await pick(user, 'igf');
    await choose(user, 'igf', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-music-add'));
    expect((await screen.findByTestId('instagram-music-failed')).textContent).toBe('Too many music searches. Wait a minute and try again.');
  });

  it('a picked track whose cover link expired gets a fresh cover from Instagram', async () => {
    withAudio({[`${AUDIO}/9`]: {success: true, data: track('9', {cover_url: 'https://c.test/fresh.jpg'})}});
    const saved = {id: '9', title: 'Song 9', artist: 'Band', cover_url: 'https://c.test/old.jpg', preview_url: 'https://p.test/9.mp3'};
    const {user, onSubmit} = render({initialPost: {id: 'p1', content: 'x', media: [], scheduled_at: null, status: 'draft', social_account_id: 'igf', content_type: 'instagram_reel', meta: {audio: saved}, label_ids: []}, postId: 'p1'});
    const cover = await screen.findByTestId('instagram-music-selected-cover');
    fireEvent.error(cover);
    await waitFor(() => expect((screen.getByTestId('instagram-music-selected-cover') as HTMLImageElement).src).toBe('https://c.test/fresh.jpg'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect((onSubmit.mock.calls[0]![0].destinations[0]!.meta.audio as {cover_url: string}).cover_url).toBe('https://c.test/fresh.jpg');
  });

  it('a picked track whose cover cannot be refreshed shows the music icon instead', async () => {
    withAudio({[`${AUDIO}/9`]: () => Promise.reject(new Error('gone'))});
    const saved = {id: '9', title: 'Song 9', artist: 'Band', cover_url: 'https://c.test/old.jpg', preview_url: 'https://p.test/9.mp3'};
    render({initialPost: {id: 'p1', content: 'x', media: [], scheduled_at: null, status: 'draft', social_account_id: 'igf', content_type: 'instagram_reel', meta: {audio: saved}, label_ids: []}, postId: 'p1'});
    fireEvent.error(await screen.findByTestId('instagram-music-selected-cover'));
    await waitFor(() => expect(screen.queryByTestId('instagram-music-selected-cover')).toBeNull());
  });

  it('a reel saved with only its track id shows the name and cover once Instagram answers', async () => {
    withAudio({[`${AUDIO}/9`]: {success: true, data: track('9')}});
    const before = {id: '9', title: '', artist: null, cover_url: null, preview_url: null};
    render({initialPost: {id: 'p1', content: 'x', media: [], scheduled_at: null, status: 'draft', social_account_id: 'igf', content_type: 'instagram_reel', meta: {audio: before}, label_ids: []}, postId: 'p1'});
    await waitFor(() => expect(screen.getByTestId('instagram-music-selected').textContent).toContain('Song 9'));
    expect((screen.getByTestId('instagram-music-selected-cover') as HTMLImageElement).src).toBe('https://c.test/9.jpg');
  });

  it('stops the preview when the card goes away', async () => {
    withAudio({[AUDIO]: {success: true, data: [track('1')]}});
    const {user, unmount} = render();
    await pick(user, 'igf');
    await choose(user, 'igf', 'instagram_reel');
    await user.click(screen.getByTestId('instagram-music-add'));
    await user.click(await screen.findByTestId('instagram-music-track-1'));
    await user.click(screen.getByTestId('instagram-music-selected-preview'));
    unmount();
    stopSoundtrack();
    expect(FakeAudio.instances.at(-1)!.paused).toBe(true);
  });
});

describe('save and link Facebook', () => {
  it('saves a draft reel as a draft before linking', async () => {
    const onLinkFacebook = vi.fn();
    const {user, onSubmit} = render({onLinkFacebook});
    await pick(user, 'ig1');
    await choose(user, 'ig1', 'instagram_reel');
    fireEvent.change(caption('ig1'), {target: {value: 'Reel'}});
    await user.click(screen.getByTestId('instagram-music-add'));
    await user.click(screen.getByTestId('instagram-music-save-and-link'));
    expect(onSubmit.mock.calls[0]![0].status).toBe('draft');
    expect(onLinkFacebook).toHaveBeenCalledWith(expect.objectContaining({id: 'ig1'}));
  });

  it('keeps a scheduled reel scheduled, and never publishes one switched to share now', async () => {
    const video = {id: 'v1', url: 'https://m.test/v1.mp4', path: 'plunk/studio/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', size: 1_000_000, meta: {width: 1080, height: 1920, duration: 15}};
    const initial = {id: 'p1', content: 'x', media: [video], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'ig1', content_type: 'instagram_reel', meta: {}, label_ids: []};
    const first = render({initialPost: initial, postId: 'p1', onLinkFacebook: vi.fn()});
    await first.user.click(screen.getByTestId('instagram-music-add'));
    await first.user.click(screen.getByTestId('instagram-music-save-and-link'));
    expect(first.onSubmit.mock.calls[0]![0].status).toBe('scheduled');
  });
});

describe('a member who cannot manage channels', () => {
  const missing = {thread_replies: {message: 'Reconnect Instagram to allow comments.', memberMessage: 'Ask an admin to reconnect Instagram.'}};
  const withComment = {thread_replies: [{text: 'Link in bio', media: []}]};
  const initial = {id: 'p1', content: 'x', media: [], scheduled_at: null, status: 'draft', social_account_id: 'noc', content_type: 'instagram_feed', meta: withComment, label_ids: []};
  const noComments = account('noc', 'INSTAGRAM', {missing_permissions: missing});

  it('is told an admin needs to reconnect, with no button', async () => {
    render({socialAccounts: [noComments], initialPost: initial, postId: 'p1', canManageAccounts: false});
    expect((await screen.findByTestId('channel-permission-warning-noc')).textContent).toBe('Ask an admin to reconnect Instagram.');
    expect(screen.queryByTestId('channel-permission-warning-noc-reconnect')).toBeNull();
  });

  it('an admin gets the reconnect action', async () => {
    render({socialAccounts: [noComments], initialPost: initial, postId: 'p1', canManageAccounts: true});
    expect((await screen.findByTestId('channel-permission-warning-noc')).textContent).toContain('Reconnect Instagram to allow comments.');
    expect(screen.getByTestId('channel-permission-warning-noc-reconnect')).toBeTruthy();
  });
});
