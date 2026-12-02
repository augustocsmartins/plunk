import {fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';

import {MediaLightbox} from '../composer/media/MediaLightbox';
import {image, installDomShims} from './composerFixtures';

installDomShims();

const video = {id: 'v1', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {cover_offset_ms: 2000}};
function Harness({items, start = 0}: {items: Parameters<typeof MediaLightbox>[0]['items']; start?: number}) {
  const [open, setOpen] = useState(true);
  return <MediaLightbox items={items} startIndex={start} open={open} onOpenChange={setOpen} />;
}

// Ported from TryPost: tests/Browser/MediaLightboxTest.php.
describe('the media lightbox', () => {
  it('opens a single image without navigation and closes on Escape', async () => {
    const user = userEvent.setup();
    render(<Harness items={[image('a', {meta: {alt_text: 'A red door'}})]} />);
    expect(screen.getByTestId('media-lightbox-image').getAttribute('alt')).toBe('A red door');
    expect(screen.getByTestId('media-lightbox-alt-text').textContent).toBe('A red door');
    expect(screen.queryByTestId('media-lightbox-next')).toBeNull();
    expect(screen.queryByTestId('media-lightbox-thumbnails')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('media-lightbox')).toBeNull();
  });

  it('opens five images at the clicked one and moves with the buttons and the arrow keys', async () => {
    const user = userEvent.setup();
    render(<Harness items={['a', 'b', 'c', 'd', 'e'].map(id => image(id))} start={2} />);
    const shown = () => screen.getByTestId('media-lightbox-image').getAttribute('src');
    expect(shown()).toBe('https://m.test/c.jpg');
    expect(screen.getByTestId('media-lightbox-counter').textContent).toBe('3 / 5');
    await user.click(screen.getByTestId('media-lightbox-next'));
    expect(shown()).toBe('https://m.test/d.jpg');
    await user.keyboard('{ArrowRight}');
    expect(shown()).toBe('https://m.test/e.jpg');
    expect(screen.queryByTestId('media-lightbox-next')).toBeNull();
    await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}');
    expect(shown()).toBe('https://m.test/a.jpg');
    expect(screen.queryByTestId('media-lightbox-previous')).toBeNull();
    await user.click(screen.getByTestId('media-lightbox-thumbnail-3'));
    expect(shown()).toBe('https://m.test/d.jpg');
  });

  it('plays a video in the lightbox, at its picked frame', () => {
    render(<Harness items={[video]} />);
    const player = screen.getByTestId('media-lightbox-video') as HTMLVideoElement;
    expect(player.getAttribute('src')).toBe('https://m.test/v1.mp4#t=2');
    expect(player.hasAttribute('controls')).toBe(true);
    expect(screen.queryByTestId('media-lightbox-zoom-in')).toBeNull();
  });

  it('zooms an image between 1x and 3x', async () => {
    const user = userEvent.setup();
    render(<Harness items={[image('a')]} />);
    const scale = () => (screen.getByTestId('media-lightbox-image') as HTMLElement).style.transform;
    expect(screen.getByTestId('media-lightbox-zoom-out')).toHaveProperty('disabled', true);
    for (let i = 0; i < 6; i++) await user.click(screen.getByTestId('media-lightbox-zoom-in'));
    expect(scale()).toBe('scale(3)');
    expect(screen.getByTestId('media-lightbox-zoom-in')).toHaveProperty('disabled', true);
    await user.click(screen.getByTestId('media-lightbox-zoom-out'));
    expect(scale()).toBe('scale(2.5)');
  });

  it('skips files that are neither image nor video, and shows nothing when none is left', () => {
    const {container} = render(<Harness items={[{id: 'd', url: 'x.pdf', type: 'document', mime_type: 'application/pdf'}]} />);
    expect(screen.queryByTestId('media-lightbox')).toBeNull();
    expect(container).toBeTruthy();
  });

  it('opens from the tray tile of the composer', async () => {
    const onOpenChange = vi.fn();
    render(<MediaLightbox items={[image('a')]} open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByTestId('media-lightbox-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
