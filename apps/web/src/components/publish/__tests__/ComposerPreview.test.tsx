import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {playSoundtrack, stopSoundtrack} from '../../../lib/composer/reelSoundtrack';
import {account, ig1, image, renderComposer, setupDom} from './composerFixtures';
import {composerSlots} from '../composer/composerSlots';
import {InstagramPreview} from '../composer/previews/InstagramPreview';

vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();
afterEach(() => stopSoundtrack());

const reelVideo = {id: 'v1', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {width: 1080, height: 1920, duration: 12}};
const audio = {id: '77', title: 'Song', artist: 'Band', cover_url: 'c', preview_url: 'https://p.test/77.mp3', audio_volume: 40, video_volume: 20};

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

// Ported from TryPost: tests/Browser/ComposerPreviewTest.php, ComposerChannelSettingsTest.php (trial badge, soundtrack) and InstagramFirstCommentTest.php.
describe('Instagram preview', () => {
  const props = {socialAccount: ig1, content: 'Hello world', media: [image('a', {meta: {width: 1080, height: 1350}})]};

  it('draws a feed post with its username, media at its own ratio and the caption', () => {
    render(<InstagramPreview {...props} contentType="instagram_feed" />);
    expect(screen.getByTestId('instagram-preview-username').textContent).toContain('@ig1');
    expect((screen.getByTestId('instagram-feed-media') as HTMLElement).style.paddingBottom).toBe('125%');
    expect(screen.getByTestId('instagram-preview').textContent).toContain('Hello world');
    expect(screen.queryByTestId('instagram-preview-dots')).toBeNull();
  });

  it('falls back to a square when the image dimensions are unknown', () => {
    render(<InstagramPreview {...props} media={[image('a')]} contentType="instagram_feed" />);
    expect((screen.getByTestId('instagram-feed-media') as HTMLElement).style.paddingBottom).toBe('100%');
  });

  it('shows dots for a carousel and cuts a long caption with "more"', () => {
    render(<InstagramPreview {...props} content={'x'.repeat(150)} media={[image('a'), image('b'), image('c')]} contentType="instagram_feed" />);
    expect(screen.getByTestId('instagram-preview-dots').children).toHaveLength(3);
    expect(screen.getByTestId('instagram-preview').textContent).toContain('more');
  });

  it('shows the first comment under the caption, as plain text', () => {
    render(<InstagramPreview {...props} contentType="instagram_feed" meta={{thread_replies: [{text: '<b>Link</b> in bio', media: []}]}} />);
    expect(screen.getByTestId('instagram-first-comment-preview').textContent).toBe('@ig1Link in bio');
  });

  it('shows a story with its header and reply bar, and no caption', () => {
    render(<InstagramPreview {...props} contentType="instagram_story" />);
    const story = screen.getByTestId('instagram-story-preview');
    expect(story.textContent).toContain('@ig1');
    expect(story.textContent).not.toContain('Hello world');
  });

  it('shows a reel with its rail, music line, comment and trial badge', () => {
    render(<InstagramPreview {...props} media={[reelVideo]} contentType="instagram_reel" meta={{audio, trial_graduation: 'MANUAL', thread_replies: [{text: 'Comment', media: []}]}} />);
    expect(screen.getByTestId('instagram-reel-preview')).toBeTruthy();
    expect(screen.getAllByTestId('preview-rail-action')).toHaveLength(5);
    expect(screen.getByTestId('instagram-preview-audio').textContent).toBe('Song · Band');
    expect(screen.getByTestId('instagram-preview-trial').textContent).toBe('Trial');
    expect(screen.getByTestId('instagram-first-comment-preview').textContent).toContain('Comment');
  });

  it('a reel without a trial or music shows neither', () => {
    render(<InstagramPreview {...props} media={[reelVideo]} contentType="instagram_reel" meta={{trial_graduation: null}} />);
    expect(screen.queryByTestId('instagram-preview-trial')).toBeNull();
    expect(screen.queryByTestId('instagram-preview-audio')).toBeNull();
  });

  it('playing the reel video plays the picked track at the music volume, and pausing it stops the track', () => {
    FakeAudio.instances = [];
    vi.stubGlobal('Audio', FakeAudio);
    render(<InstagramPreview {...props} media={[reelVideo]} contentType="instagram_reel" meta={{audio}} />);
    const video = screen.getByTestId('preview-video') as HTMLVideoElement;
    act(() => void fireEvent.play(video));
    expect(video.volume).toBeCloseTo(0.2);
    expect(FakeAudio.instances.at(-1)).toMatchObject({src: 'https://p.test/77.mp3', paused: false, volume: 0.4});
    act(() => void fireEvent.pause(video));
    expect(FakeAudio.instances.at(-1)!.paused).toBe(true);
  });

  it('playing the picked track alone leaves the reel video still, and a video without a cover shows the video itself', () => {
    FakeAudio.instances = [];
    vi.stubGlobal('Audio', FakeAudio);
    render(<InstagramPreview {...props} media={[reelVideo]} contentType="instagram_reel" meta={{audio}} />);
    const video = screen.getByTestId('preview-video') as HTMLVideoElement;
    act(() => playSoundtrack(audio.id, audio.preview_url, 40));
    expect(FakeAudio.instances.at(-1)!.paused).toBe(false);
    expect(video.paused).toBe(true);
    expect(video.getAttribute('poster')).toBeNull();
    expect(video.getAttribute('src')).toContain('https://m.test/v1.mp4');
  });

  it('a video shows its picked cover until it plays', () => {
    render(<InstagramPreview {...props} media={[{...reelVideo, meta: {...reelVideo.meta, cover: image('cover')}}]} contentType="instagram_reel" />);
    expect(screen.getByTestId('preview-video').getAttribute('poster')).toBe('https://m.test/cover.jpg');
  });
});

describe('the preview panel', () => {
  it('lists the card of the network with its chrome, and says there is nothing to show without text or media', async () => {
    const {user} = renderComposer({slots: composerSlots(), socialAccounts: [ig1, account('ig9', 'INSTAGRAM')]});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('composer-empty-preview')).toBeTruthy();
    fireEvent.change(screen.getByTestId('composer-caption-ig1'), {target: {value: 'Typed text'}});
    expect(screen.getByTestId('composer-preview-label').textContent).toBe('Instagram preview');
    expect(screen.getByTestId('composer-preview-ig1').textContent).toContain('Typed text');
    expect(screen.getByTestId('instagram-preview')).toBeTruthy();
    await user.click(screen.getByTestId('composer-type-ig1-instagram_story'));
    expect(screen.getByTestId('instagram-story-preview')).toBeTruthy();
  });

  it('a trial reel shows its explanation under the options and its badge on the preview', async () => {
    const {user} = renderComposer({slots: composerSlots(), socialAccounts: [ig1]});
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    await user.click(screen.getByTestId('composer-type-ig1-instagram_reel'));
    fireEvent.change(screen.getByTestId('composer-caption-ig1'), {target: {value: 'Reel text'}});
    await user.click(screen.getByTestId('instagram-trial-reel-SS_PERFORMANCE'));
    await user.click(screen.getByTestId('instagram-trial-reel-check-yes'));
    expect(screen.getByTestId('instagram-trial-reel-hint').textContent).toMatch(/after 72 hours/);
    expect(screen.getByTestId('instagram-preview-trial')).toBeTruthy();
  });
});
