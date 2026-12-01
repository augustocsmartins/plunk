import {screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {composerSlots} from '../composer/composerSlots';
import {ig1, image, renderComposer, setupDom} from './composerFixtures';

vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const slots = composerSlots();
const wide = {id: 'reel-1', url: 'https://cdn.test/reel.mp4', path: 'uploads/reel.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'reel.mp4', size: 1024, meta: {width: 2200, height: 200, duration: 10}};
const edit = (media: unknown[], contentType: string) => renderComposer({slots, socialAccounts: [ig1], postId: 'p1', initialPost: {id: 'p1', content: 'Caption', media: media as never[], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom', social_account_id: 'ig1', content_type: contentType, meta: {}, label_ids: []}});
const issues = () => screen.getByTestId('composer-ig1-issues');

// Ported from TryPost: tests/Browser/ChannelMediaIssueTest.php (the messages; the inline warning cards are drawn as the card's list of issues).
describe('media issues of a channel', () => {
  it('a media ratio warning names the destination with the message the rules return', () => {
    edit([wide], 'instagram_reel');
    expect(issues().textContent).toMatch(/Aspect ratio 11\.00 is too wide for .*Reel.* \(max 10\.00\)\./);
  });

  it('an Instagram feed post without media says so once, in the card of its channel', () => {
    edit([], 'instagram_feed');
    expect([...issues().querySelectorAll('li')].filter(item => item.textContent === 'Please include an image or video.')).toHaveLength(1);
    expect(screen.getByTestId('composer-submit').getAttribute('aria-disabled')).toBe('true');
  });

  it('a supported Instagram image keeps its own aspect and can publish', () => {
    edit([image('a', {path: 'plunk/studio/a.jpg', size: 1000, meta: {width: 1080, height: 1350}})], 'instagram_feed');
    expect(screen.queryByTestId('composer-ig1-issues')).toBeNull();
    expect(screen.getByTestId('composer-submit').getAttribute('aria-disabled')).toBeNull();
  });
});
