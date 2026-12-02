import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {installDomShims} from '../../__tests__/libraryFixtures';
import {TikTokPreview} from '../previews/TikTokPreview';

installDomShims();

const tt1 = account('tt1', 'TIKTOK', {display_name: 'Paulo', username: 'paulo', handle_label: '@paulo'});
const props = (overrides: Record<string, unknown> = {}): Parameters<typeof TikTokPreview>[0] => ({socialAccount: tt1, content: 'Hello', media: [image('p1')], contentType: 'tiktok_photo', meta: {}, ...overrides}) as Parameters<typeof TikTokPreview>[0];

// Ported from TryPost: resources/js/components/posts/previews/TikTokPreview.vue and the preview case of tests/Browser/ComposerChannelSettingsTest.php.
describe('the TikTok preview', () => {
  it('shows a photo on black, with no blurred fill around it, and says it is a photo', () => {
    render(<TikTokPreview {...props()} />);
    const preview = screen.getByTestId('tiktok-preview');
    expect(preview.querySelectorAll('img[aria-hidden="true"]')).toHaveLength(0);
    expect(preview.querySelectorAll('img').length).toBeGreaterThan(0);
    expect(preview.className).toContain('bg-black');
    expect(screen.getByTestId('tiktok-preview-photo').textContent).toBe('Photo');
  });

  it('does not call a video a photo', () => {
    render(<TikTokPreview {...props({media: [{id: 'v1', url: 'https://m.test/v1.mp4', type: 'video', mime_type: 'video/mp4'}], contentType: 'tiktok_video'})} />);
    expect(screen.queryByTestId('tiktok-preview-photo')).toBeNull();
  });

  it('draws the For You header, the username, the sound line and the rail', () => {
    render(<TikTokPreview {...props()} />);
    expect(screen.getByTestId('tiktok-preview-header').textContent).toContain('For You');
    expect(screen.getByTestId('tiktok-preview-sound').textContent).toBe('original sound - paulo');
    expect(screen.getAllByTestId('preview-rail-action')).toHaveLength(4);
  });

  it('cuts the caption at 80 characters and says there is more', () => {
    render(<TikTokPreview {...props({content: 'a'.repeat(100)})} />);
    expect(screen.getByTestId('tiktok-preview-caption').textContent).toBe(`${'a'.repeat(80)}… more`);
  });

  it('shows no caption line without text', () => {
    render(<TikTokPreview {...props({content: ''})} />);
    expect(screen.queryByTestId('tiktok-preview-caption')).toBeNull();
  });
});
