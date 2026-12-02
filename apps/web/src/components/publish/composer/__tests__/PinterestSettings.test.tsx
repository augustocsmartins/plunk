import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {account} from '../../../../lib/composer/__fixtures__';
import ptBR from '../../../../lib/i18n/locales/pt-BR.json';
import {renderComposer, setupDom} from '../../__tests__/composerFixtures';
import {composerSlots} from '../composerSlots';

vi.mock('../../../../../../../packages/shared/dist/post-networks-enabled.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../../../../../../packages/shared/dist/post-networks-enabled.js')>();
  return {...original, NETWORKS_ENABLED: {...original.NETWORKS_ENABLED, PINTEREST: true}};
});
vi.mock('../../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

const boards = vi.hoisted(() => ({
  state: {boards: [] as Array<{id: string; name: string; coverUrl: string | null}>, truncated: false, isLoading: false, error: undefined as unknown},
  refresh: vi.fn(),
  create: vi.fn(),
  asked: [] as string[],
}));
vi.mock('../../../../lib/hooks/usePinterestBoards', () => ({
  usePinterestBoards: (workspaceId: string, accountId: string) => {
    boards.asked.push(`${workspaceId}/${accountId}`);
    return {...boards.state, refresh: boards.refresh, create: boards.create};
  },
}));

setupDom();

const BOARDS = [
  {id: 'b1', name: 'Dísney Trips', coverUrl: 'https://img.test/b1.jpg'},
  {id: 'b2', name: 'Recipes', coverUrl: null},
];
const pn1 = account('pn1', 'PINTEREST', {display_name: 'Pin One', username: 'pinone', max_content_length: 800, content_types: ['pinterest_pin', 'pinterest_video_pin', 'pinterest_carousel']});
const pn2 = account('pn2', 'PINTEREST', {display_name: 'Pin Two', username: 'pintwo', max_content_length: 800, content_types: ['pinterest_pin', 'pinterest_video_pin', 'pinterest_carousel']});
const image = (id: string) => ({id, path: `medias/${id}.jpg`, url: `https://m.test/${id}.jpg`, type: 'image' as const, mime_type: 'image/jpeg', original_filename: `${id}.jpg`, meta: {width: 1000, height: 1500}});
const video = {id: 'v1', path: 'medias/v1.mp4', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {width: 1080, height: 1920, duration: 20}};
const draft = (overrides: Record<string, unknown> = {}) => ({id: 'p1', content: 'A pin about trips', media: [image('i1')], scheduled_at: '2030-06-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'pn1', content_type: 'pinterest_pin', meta: {}, label_ids: [], ...overrides});
const render = (initialPost = draft(), accounts = [pn1]) => renderComposer({slots: composerSlots(), socialAccounts: accounts, initialPost, postId: 'p1'});
const field = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const submitted = async (view: ReturnType<typeof render>) => {
  await view.user.click(screen.getByTestId('composer-submit'));
  if (view.onSubmit.mock.calls.length === 0) throw new Error(`blocked: ${screen.queryByTestId('composer-pn1-issues')?.textContent}`);
  return view.onSubmit.mock.calls[0]![0].destinations[0]!;
};

function reset(state: Partial<typeof boards.state> = {}) {
  boards.state = {boards: BOARDS, truncated: false, isLoading: false, error: undefined, ...state};
  boards.refresh.mockReset().mockResolvedValue(undefined);
  boards.create.mockReset().mockResolvedValue({id: 'b3', name: 'New one', coverUrl: null});
  boards.asked.length = 0;
}

// Ported from TryPost: tests/Browser/ComposerChannelSettingsTest.php (the Pinterest cases) and PinterestSettings.vue / PinterestBoardPicker.vue.
describe('the Pinterest options panel', () => {
  it('shows the title, link and board rows, with the board of the pin picked by its name', () => {
    reset();
    render(draft({meta: {board_id: 'b1', title: 'Trip', link: 'https://example.com'}}));
    expect(field('pinterest-title').value).toBe('Trip');
    expect(field('pinterest-link').value).toBe('https://example.com');
    expect(within(screen.getByTestId('pinterest-board-trigger')).getByTestId('pinterest-board-selected').textContent).toBe('Dísney Trips');
    expect(boards.asked).toContain('studio/pn1');
  });

  it('saves the title, the link and the board as picked, and a blank field as no value', async () => {
    reset();
    const view = render(draft({meta: {title: 'Old title', link: 'https://old.example.com'}}));
    fireEvent.change(field('pinterest-title'), {target: {value: 'My pin'}});
    fireEvent.change(field('pinterest-link'), {target: {value: 'https://example.com/page'}});
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.click(await screen.findByTestId('pinterest-board-option-b2'));
    const destination = await submitted(view);
    expect(destination.meta).toMatchObject({title: 'My pin', link: 'https://example.com/page', board_id: 'b2'});
  });

  it('keeps a blank title and link as null', async () => {
    reset();
    const view = render(draft({meta: {board_id: 'b1', title: 'x', link: 'https://example.com'}}));
    fireEvent.change(field('pinterest-title'), {target: {value: '   '}});
    fireEvent.change(field('pinterest-link'), {target: {value: ''}});
    const destination = await submitted(view);
    expect(destination.meta).toMatchObject({board_id: 'b1', title: null, link: null});
  });

  it('blocks a pin without a board and says why, then lets it go once a board is picked', async () => {
    reset();
    const view = render();
    expect(await within(screen.getByTestId('composer-pn1-issues')).findByText('Select a Pinterest board to publish this post.')).toBeTruthy();
    expect(screen.getByTestId('composer-submit').getAttribute('aria-disabled')).toBe('true');
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.click(await screen.findByTestId('pinterest-board-option-b1'));
    await waitFor(() => expect(screen.getByTestId('composer-submit').getAttribute('aria-disabled')).not.toBe('true'));
  });

  it('refuses a title of more than 100 characters and a link that is not http or https', async () => {
    reset();
    render(draft({meta: {board_id: 'b1'}}));
    fireEvent.change(field('pinterest-title'), {target: {value: 'x'.repeat(101)}});
    await within(screen.getByTestId('composer-pn1-issues')).findByText('Title may not be longer than 100 characters.');
    fireEvent.change(field('pinterest-title'), {target: {value: 'ok'}});
    fireEvent.change(field('pinterest-link'), {target: {value: 'ftp://example.com'}});
    await within(screen.getByTestId('composer-pn1-issues')).findByText('Enter a valid destination link (http or https).');
  });

  it('takes the pin type from the media: a video pin for a video, a carousel for several images, a pin otherwise', async () => {
    reset();
    const kinds: Array<[unknown[], string]> = [[[video], 'pinterest_video_pin'], [[image('a'), image('b')], 'pinterest_carousel'], [[image('a')], 'pinterest_pin']];
    for (const [media, type] of kinds) {
      reset();
      const view = render(draft({media, content_type: 'pinterest_pin', meta: {board_id: 'b1'}}));
      expect((await submitted(view)).content_type).toBe(type);
      view.unmount();
    }
  });

  it('keeps the boards of two Pinterest accounts in one card apart', () => {
    reset();
    render(draft(), [pn1, pn2]);
    expect(boards.asked.every(asked => asked === 'studio/pn1')).toBe(true);
  });
});

describe('the board picker', () => {
  it('searches without caring for case or accents', async () => {
    reset();
    const view = render(draft({meta: {board_id: 'b1'}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.type(await screen.findByTestId('pinterest-board-search'), 'disney');
    expect(screen.getByTestId('pinterest-board-option-b1')).toBeTruthy();
    expect(screen.queryByTestId('pinterest-board-option-b2')).toBeNull();
    await view.user.clear(screen.getByTestId('pinterest-board-search'));
    await view.user.type(screen.getByTestId('pinterest-board-search'), 'zzz');
    expect((await screen.findByTestId('pinterest-boards-empty')).textContent).toBe('No board matches your search.');
  });

  it('says when the account has no board yet', async () => {
    reset({boards: []});
    const view = render(draft({meta: {board_id: ''}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    expect((await screen.findByTestId('pinterest-boards-empty')).textContent).toBe('No boards yet. Create one below.');
  });

  it('refreshes the list from Pinterest and shows the failure when it cannot', async () => {
    reset();
    const view = render(draft({meta: {board_id: 'b1'}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.click(await screen.findByTestId('pinterest-boards-refresh'));
    expect(boards.refresh).toHaveBeenCalledTimes(1);
    boards.refresh.mockRejectedValueOnce(new Error('Pinterest is receiving too many requests. Try again in a minute.'));
    await view.user.click(screen.getByTestId('pinterest-boards-refresh'));
    expect((await screen.findByTestId('pinterest-boards-error')).textContent).toBe('Pinterest is receiving too many requests. Try again in a minute.');
  });

  it('creates a board and pins to it', async () => {
    reset();
    const view = render(draft({meta: {board_id: 'b1'}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.type(await screen.findByTestId('pinterest-board-new-name'), 'New one');
    await view.user.click(screen.getByTestId('pinterest-board-create'));
    expect(boards.create).toHaveBeenCalledWith('New one');
    expect((await submitted(view)).meta).toMatchObject({board_id: 'b3'});
  });

  it('shows why a board could not be created and keeps the picker open', async () => {
    reset();
    boards.create.mockRejectedValue(new Error('Enter a board name of up to 50 characters.'));
    const view = render(draft({meta: {board_id: 'b1'}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.type(await screen.findByTestId('pinterest-board-new-name'), 'x');
    await view.user.click(screen.getByTestId('pinterest-board-create'));
    expect((await screen.findByTestId('pinterest-board-create-error')).textContent).toBe('Enter a board name of up to 50 characters.');
    expect(screen.getByTestId('pinterest-board-picker')).toBeTruthy();
  });

  it('does not create a board from a blank name', async () => {
    reset();
    const view = render(draft({meta: {board_id: 'b1'}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    await view.user.click(await screen.findByTestId('pinterest-board-create'));
    expect(boards.create).not.toHaveBeenCalled();
  });

  it('says some boards could not be loaded when Pinterest cut the list', async () => {
    reset({truncated: true});
    const view = render(draft({meta: {board_id: 'b1'}}));
    await view.user.click(screen.getByTestId('pinterest-board-trigger'));
    expect(await screen.findByText('Some boards could not be loaded. If yours is missing, open Pinterest and try again.')).toBeTruthy();
  });
});

describe('the Pinterest preview', () => {
  it('draws the pin with its link host, title, description, Save pill and account', () => {
    reset();
    render(draft({content: 'A pin about trips', meta: {board_id: 'b1', title: 'Trip', link: 'https://www.example.com/blog/trip'}}));
    const card = screen.getByTestId('pinterest-preview');
    expect(within(card).getByTestId('pinterest-preview-link').textContent).toBe('example.com');
    expect(within(card).getByTestId('pinterest-preview-title').textContent).toBe('Trip');
    expect(within(card).getByTestId('pinterest-preview-description').textContent).toBe('A pin about trips');
    expect(within(card).getByTestId('pinterest-preview-save').textContent).toBe('Save');
    expect(within(card).getByTestId('pinterest-preview-media').className).toContain('aspect-[2/3]');
    expect(within(card).getByText('PINTEREST pn1')).toBeTruthy();
  });

  it('leaves out what the pin does not have', () => {
    reset();
    render(draft({content: '', meta: {board_id: 'b1'}}));
    const card = screen.getByTestId('pinterest-preview');
    expect(within(card).queryByTestId('pinterest-preview-link')).toBeNull();
    expect(within(card).queryByTestId('pinterest-preview-title')).toBeNull();
    expect(within(card).queryByTestId('pinterest-preview-description')).toBeNull();
  });

  it('has a Portuguese text for every new label', () => {
    for (const key of ['Add a title for your Pin', 'Destination link (https://...)', 'Pinning to', 'Select a board', 'Create board']) expect((ptBR as Record<string, string>)[key], key).toBeTruthy();
  });
});
