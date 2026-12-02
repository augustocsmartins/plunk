import {render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {account, image} from '../../../../lib/composer/__fixtures__';
import {collageTiles, FacebookPreview} from '../previews/FacebookPreview';

vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn()}}));

const channel = account('fb1', 'FACEBOOK');
const draw = (props: Partial<Parameters<typeof FacebookPreview>[0]> = {}) => render(<FacebookPreview socialAccount={channel} content="Hello from the Page" media={[]} contentType="facebook_post" {...props} />);

// Ported from TryPost: ComposerChannelSettingsTest (the facebook preview lays several photos out as the feed collage, not stacked) and
// ComposerPreviewTest (the Facebook chrome per type).
describe('the Facebook preview', () => {
  it.each([
    [3, ['col-span-6', 'col-span-3', 'col-span-3'], 0],
    [2, ['col-span-3', 'col-span-3'], 0],
    [4, ['col-span-3', 'col-span-3', 'col-span-3', 'col-span-3'], 0],
    [7, ['col-span-3', 'col-span-3', 'col-span-2', 'col-span-2', 'col-span-2'], 2],
  ])('lays %i photos out as the feed collage, not stacked', (count, spans, more) => {
    const tiles = collageTiles(count);
    expect(tiles.map(tile => tile.span.split(' ')[0])).toEqual(spans);
    expect(tiles.at(-1)!.more).toBe(more);
    draw({media: Array.from({length: count}, (_, index) => image(`m${index}`))});
    expect(screen.getAllByTestId('preview-media-collage-tile')).toHaveLength(Math.min(count, 5));
    expect(screen.queryByTestId('preview-media-collage-more')?.textContent ?? null).toBe(more > 0 ? `+${more}` : null);
  });

  it('shows one photo on its own, without a collage', () => {
    draw({media: [image('a')]});
    expect(screen.queryByTestId('preview-media-collage')).toBeNull();
  });

  it('draws the Page name, the text, the card of the link Facebook will unfurl and the three actions', () => {
    draw({content: 'Read https://www.facebook.com/page and https://www.example.com/post today'});
    expect(screen.getByTestId('facebook-preview-name').textContent).toBe(channel.display_label);
    expect(screen.getByTestId('facebook-preview-link-card').textContent).toBe('example.com');
    expect(screen.getByTestId('facebook-preview-actions').textContent).toContain('Like');
    expect(screen.getByTestId('facebook-preview-actions').textContent).toContain('Comment');
    expect(screen.getByTestId('facebook-preview-actions').textContent).toContain('Share');
  });

  it.each([
    ['the user dropped the link preview', {content: 'See https://example.com/x', meta: {link_preview: false}}],
    ['the link is Facebook\'s own', {content: 'See https://fb.me/abc'}],
    ['the post has media', {content: 'See https://example.com/x', media: [image('a')]}],
  ])('shows no link card when %s', (_name, props) => {
    draw(props);
    expect(screen.queryByTestId('facebook-preview-link-card')).toBeNull();
  });

  it('cuts a long text at 110 characters with a more link', () => {
    draw({content: 'x'.repeat(200)});
    const text = screen.getByTestId('facebook-preview-text').textContent!;
    expect(text).toContain('x'.repeat(110));
    expect(text).not.toContain('x'.repeat(111));
    expect(text).toContain('more');
  });

  it('draws a Reel with its rail and a Story with its header', () => {
    const {unmount} = draw({contentType: 'facebook_reel', media: [image('a')]});
    expect(screen.getByTestId('facebook-reel-preview')).toBeTruthy();
    expect(screen.getAllByTestId('preview-rail-action')).toHaveLength(4);
    unmount();
    draw({contentType: 'facebook_story', media: [image('a')]});
    expect(screen.getByTestId('facebook-story-preview').textContent).toContain(channel.display_label);
  });
});
