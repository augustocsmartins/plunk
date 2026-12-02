import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {InstagramPreview} from '../previews/InstagramPreview';
import {ThreadRepliesPreview} from '../previews/ThreadRepliesPreview';
import {ThreadsPreview} from '../previews/ThreadsPreview';

const th = account('th1', 'THREADS', {username: 'threadsone'});
const ig = account('ig1', 'INSTAGRAM');

// Ported from TryPost: tests/Feature/ThreadRepliesPreviewTest.php and ThreadsPreview.vue / ThreadsPreviewPoll.vue (the Threads and Instagram cases).
describe('the thread of replies in the preview', () => {
  it('previews the replies with the network sanitizer', () => {
    render(<ThreadsPreview socialAccount={th} content="Root" media={[]} contentType="threads_post" meta={{thread_replies: ['<p>Reply <b>one</b> &amp; more</p>', {text: 'Reply two', media: [image('r1')]}]}} />);
    expect(screen.getByTestId('preview-thread-reply-0-text').textContent).toBe('Reply one & more');
    expect(screen.getByTestId('preview-thread-reply-1').querySelectorAll('img')).toHaveLength(1);
  });

  it('shows the first comment of an Instagram feed post as the plain text Instagram receives, and none on a story', () => {
    const {unmount} = render(<InstagramPreview socialAccount={ig} content="Caption" media={[image('a')]} contentType="instagram_feed" meta={{thread_replies: ['<b>Link</b> in bio']}} />);
    expect(screen.getByTestId('instagram-first-comment-preview').textContent).toContain('Link in bio');
    unmount();
    render(<InstagramPreview socialAccount={ig} content="Caption" media={[image('a')]} contentType="instagram_story" meta={{thread_replies: ['Link in bio']}} />);
    expect(screen.queryByTestId('instagram-first-comment-preview')).toBeNull();
  });

  it('draws no thread for a network that cannot chain', () => {
    for (const [platform, type] of [['INSTAGRAM', 'instagram_feed'], ['FACEBOOK', 'facebook_post'], ['TIKTOK', 'tiktok_video'], ['TELEGRAM', 'telegram_post']] as const) {
      const {container, unmount} = render(<ThreadRepliesPreview socialAccount={account('x', platform)} contentType={type} meta={{thread_replies: ['Second']}} />);
      expect(container.querySelector('[data-testid="preview-thread-replies"]'), platform).toBeNull();
      unmount();
    }
  });

  it('omits the replies of a post type that takes none (a ghost post)', () => {
    render(<ThreadsPreview socialAccount={th} content="Root" media={[]} contentType="threads_ghost_post" meta={{thread_replies: ['Second']}} />);
    expect(screen.queryByTestId('preview-thread-replies')).toBeNull();
  });

  it('shows only the choices of a Threads poll, on the post and on a reply', () => {
    render(<ThreadsPreview socialAccount={th} content="Tabs or spaces?" media={[]} contentType="threads_poll" meta={{poll: {options: ['Tabs', 'Spaces'], duration_minutes: 60, multiple: true}, thread_replies: [{text: 'Pick one', media: [], poll: {options: ['Red', 'Blue']}}]}} />);
    const polls = screen.getAllByTestId('threads-preview-poll');
    expect(polls.map(poll => poll.textContent)).toEqual(['TabsSpaces', 'RedBlue']);
    expect(within(screen.getByTestId('preview-thread-reply-0')).getByTestId('threads-preview-poll')).toBe(polls[1]);
  });

  it('draws a ghost post as a dashed bubble without media or link actions, and says it disappears', () => {
    render(<ThreadsPreview socialAccount={th} content="Gone soon" media={[image('a')]} contentType="threads_ghost_post" meta={{}} />);
    expect(screen.getByTestId('threads-ghost-bubble').textContent).toBe('Gone soon');
    expect(screen.queryByTestId('threads-preview-media')).toBeNull();
    expect(screen.getByTestId('threads-ghost-expiry').textContent).toBe('Disappears in 24 hours');
  });

  it('draws a post with its username, text, media and actions', () => {
    render(<ThreadsPreview socialAccount={th} content="Hello #threads" media={[image('a')]} contentType="threads_post" meta={{}} />);
    expect(screen.getByTestId('threads-preview').textContent).toContain('threadsone');
    expect(screen.getByTestId('threads-preview-text').textContent).toBe('Hello #threads');
    expect(screen.getByTestId('threads-preview-media')).toBeTruthy();
    expect(screen.getByTestId('threads-preview-actions')).toBeTruthy();
  });
});
