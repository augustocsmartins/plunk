import {fireEvent, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {account} from '../../../../lib/composer/__fixtures__';
import {renderComposer, setupDom} from '../../__tests__/composerFixtures';
import ptBR from '../../../../lib/i18n/locales/pt-BR.json';
import {CATEGORY_OPTIONS} from '../../../../lib/composer/youtubeSettings';
import {composerSlots} from '../composerSlots';

vi.mock('../../../../../../../packages/shared/dist/post-networks-enabled.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../../../../../packages/shared/dist/post-networks-enabled.js')>();
  return {...original, NETWORKS_ENABLED: {...original.NETWORKS_ENABLED, YOUTUBE: true}};
});
vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const yt1 = account('yt1', 'YOUTUBE', {display_name: 'Channel One', username: 'channelone', max_content_length: 5000, content_types: ['youtube_short', 'youtube_video']});
const video = {id: 'v1', path: 'medias/v1.mp4', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {width: 1920, height: 1080, duration: 20}};
const draft = (overrides: Record<string, unknown> = {}) => ({id: 'p1', content: 'Short title. More text', media: [video], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'yt1', content_type: 'youtube_video', meta: {}, label_ids: [], ...overrides});
const render = (initialPost = draft()) => renderComposer({slots: composerSlots(), socialAccounts: [yt1], initialPost, postId: 'p1'});
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const submitted = async (view: ReturnType<typeof render>) => {
  await view.user.click(screen.getByTestId('composer-submit'));
  if (view.onSubmit.mock.calls.length === 0) throw new Error(`blocked: ${screen.queryByTestId('composer-yt1-issues')?.textContent}`);
  return view.onSubmit.mock.calls[0]![0].destinations[0]!;
};
const pick = async (view: ReturnType<typeof render>, trigger: string, option: string) => {
  await view.user.click(screen.getByTestId(trigger));
  await view.user.click(await screen.findByTestId(option));
};

describe('the YouTube options panel', () => {
  it('shows the defaults of an untouched video: the first line as the title, People & Blogs, public, the standard license, the switches', () => {
    render();
    expect(field('youtube-title').value).toBe('Short title. More text');
    expect(screen.getByTestId('youtube-category').textContent).toBe('People & Blogs');
    expect(screen.getByTestId('youtube-privacy').textContent).toBe('Public');
    expect(screen.getByTestId('youtube-license').textContent).toBe('Standard YouTube License');
    expect(screen.getByTestId('youtube-notify-subscribers').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('youtube-embeddable').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('youtube-made-for-kids').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('youtube-ai-generated').getAttribute('aria-checked')).toBe('false');
  });

  it('follows the caption for the title until a title is typed', async () => {
    render(draft({content: 'First line\nSecond line'}));
    expect(field('youtube-title').value).toBe('First line');
    fireEvent.change(screen.getByTestId('composer-caption-yt1'), {target: {value: 'Another first line'}});
    expect(field('youtube-title').value).toBe('Another first line');
    fireEvent.change(field('youtube-title'), {target: {value: 'My own title'}});
    fireEvent.change(screen.getByTestId('composer-caption-yt1'), {target: {value: 'Third'}});
    expect(field('youtube-title').value).toBe('My own title');
    expect(screen.getByTestId('youtube-preview-title').textContent).toBe('My own title');
  });

  it('saves the title, category, visibility, license, the switches and the AI label as typed and chosen', async () => {
    const view = render();
    fireEvent.change(field('youtube-title'), {target: {value: 'My explicit title'}});
    await pick(view, 'youtube-category', 'youtube-category-27');
    await pick(view, 'youtube-privacy', 'youtube-privacy-unlisted');
    await pick(view, 'youtube-license', 'youtube-license-creativeCommon');
    await view.user.click(screen.getByTestId('youtube-notify-subscribers'));
    await view.user.click(screen.getByTestId('youtube-embeddable'));
    await view.user.click(screen.getByTestId('youtube-made-for-kids'));
    await view.user.click(screen.getByTestId('youtube-ai-generated'));
    const destination = await submitted(view);
    expect(destination.meta).toMatchObject({title: 'My explicit title', category_id: '27', privacy_status: 'unlisted', license: 'creativeCommon', notify_subscribers: false, embeddable: false, made_for_kids: true, is_ai_generated: true});
  });

  it('lists the fifteen categories in YouTube\'s order', async () => {
    const view = render();
    await view.user.click(screen.getByTestId('youtube-category'));
    const options = (await screen.findAllByRole('option')).map(option => option.textContent);
    expect(options).toHaveLength(15);
    expect(options[0]).toBe('Autos & Vehicles');
    expect(options[10]).toBe('People & Blogs');
  });

  it('refuses a title with angle brackets and says why', async () => {
    const view = render();
    fireEvent.change(field('youtube-title'), {target: {value: 'a <b> title'}});
    await within(screen.getByTestId('composer-yt1-issues')).findByText('The YouTube title cannot contain < or >.');
    expect(screen.getByTestId('composer-submit').getAttribute('aria-disabled')).toBe('true');
    expect(view.onSubmit).not.toHaveBeenCalled();
  });

  it('closes a reopened video without an unsaved change', async () => {
    const view = render(draft({meta: {title: 'Kept', category_id: '27'}}));
    await view.user.click(screen.getByTestId('composer-close'));
    expect(view.onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('composer-unsaved-dialog')).toBeNull();
  });
});

describe('the YouTube preview', () => {
  it('draws a Short on the vertical card with its rail and the Subscribe pill', () => {
    render(draft({content_type: 'youtube_short'}));
    const card = screen.getByTestId('youtube-preview');
    expect(within(card).getByTestId('youtube-preview-subscribe').textContent).toBe('Subscribe');
    expect(within(card).getAllByTestId('preview-rail-action').map(action => action.textContent)).toEqual(['Like', 'Dislike', 'Comment', 'Share']);
    expect(screen.queryByTestId('youtube-preview-player')).toBeNull();
  });

  it('draws a normal video as the 16:9 player with its title and channel under it', () => {
    render();
    const card = screen.getByTestId('youtube-preview');
    expect(within(card).getByTestId('youtube-preview-player').className).toContain('aspect-video');
    expect(within(card).getByTestId('youtube-preview-title').textContent).toBe('Short title. More text');
    expect(within(card).getByTestId('youtube-preview-subscribe')).toBeTruthy();
  });
});

describe('the Portuguese labels of the YouTube panel', () => {
  it('has a translation for every category and option', () => {
    const labels = ptBR as Record<string, string>;
    for (const option of CATEGORY_OPTIONS) expect(labels[option.label], option.label).toMatch(/\S/);
    for (const key of ['Public', 'Unlisted', 'Private', 'Standard YouTube License', 'Creative Commons - Attribution', 'Notify subscribers', 'Allow embedding', 'Made for kids', 'License', 'Category', '{used} / {limit} bytes']) expect(labels[key], key).toMatch(/\S/);
  });
});
