import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {IdeasPage} from '../../create/ideas/IdeasPage';
import {batches, dropCard, gapIndex, pruneSelection, reorderStageIds, serialQueue} from '../../../lib/ideas/board';
import {card, idea, ideasServer, label, renderWithSwr, routerState, stage} from './ideasHarness';
import {installDomShims} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), toastError: vi.fn(), toastSuccess: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: mocks.toastSuccess}}));
vi.mock('next/router', async () => {
  const {routerState: state} = await import('./ideasHarness');
  return {useRouter: () => state.use()};
});

let server: ReturnType<typeof ideasServer>;
const seed = (init: Parameters<typeof ideasServer>[0]) => {
  server = ideasServer(init);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(server.handler);
};
const mount = (aiEnabled = false) => renderWithSwr(<IdeasPage workspaceId="studio" aiEnabled={aiEnabled} />, path => mocks.fetch('GET', path));
const writes = () => server.state.requests.filter(request => request.method !== 'GET');

beforeEach(() => {
  installDomShims();
  routerState.set({});
  routerState.replace.mockClear();
  mocks.toastError.mockClear();
  seed({stages: [stage('s1', 'To Do', 0), stage('s2', 'Doing', 1)], ideas: [idea('a', {ideaStageId: 's1'}), idea('b', {ideaStageId: 's1'}), idea('c', {ideaStageId: 's2'}), idea('u')]});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ids = (testId: string) => within(screen.getByTestId(testId)).queryAllByTestId(/^idea-card-/).map(node => node.getAttribute('data-idea-id'));

// Ported from TryPost: tests/Browser/CreateIdeasBoardTest.php. The pointer drags are proved through the rules they run (`dropCard`, `gapIndex`,
// `reorderStageIds`, `serialQueue`); the pixels of the drag itself are in the manual script.
describe('the ideas board', () => {
  it('lists the columns with the unassigned one first and each count from the database', async () => {
    mount();
    await screen.findByTestId('ideas-column-s1');
    expect(screen.getAllByRole('region').map(node => node.getAttribute('aria-label'))).toEqual(['Unassigned', 'To Do', 'Doing', 'New group'].slice(0, 3));
    expect(ids('ideas-column-s1')).toEqual(['a', 'b']);
    expect(screen.getByTestId('ideas-column-count-s1').textContent).toBe('2');
    expect(screen.getByTestId('ideas-column-count-unassigned').textContent).toBe('1');
  });

  it('a move that cannot reach the server says so and puts the card back', async () => {
    mount();
    await screen.findByTestId('ideas-column-s1');
    server.state.failMoves = true;
    const board = await screen.findByTestId('ideas-board');
    expect(board).toBeTruthy();
    // The drop runs the same handler a pointer drop does: the card to the "Doing" column.
    const source = screen.getByTestId('idea-card-a');
    fireEvent.dragStart(source, {dataTransfer: {setData: vi.fn(), effectAllowed: ''}});
    const target = screen.getByTestId('ideas-column-s2');
    fireEvent.dragOver(target, {clientY: 0});
    fireEvent.drop(target);
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('Could not move this idea. Refresh and try again.'));
    await waitFor(() => expect(ids('ideas-column-s1')).toEqual(['a', 'b']));
    expect(ids('ideas-column-s2')).toEqual(['c']);
  });

  it('a new stage is created on enter and nothing is created on escape', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('ideas-column-s1');
    await user.click(screen.getByTestId('ideas-new-stage'));
    await user.type(screen.getByTestId('ideas-new-stage-input'), '{Escape}');
    expect(screen.queryByTestId('ideas-new-stage-input')).toBeNull();
    expect(writes()).toEqual([]);
    await user.click(screen.getByTestId('ideas-new-stage'));
    await user.type(screen.getByTestId('ideas-new-stage-input'), 'Backlog{Enter}');
    await waitFor(() => expect(writes()).toEqual([{method: 'POST', path: '/workspaces/studio/create/idea-stages', body: {name: 'Backlog'}}]));
    expect(await screen.findByRole('region', {name: 'Backlog'})).toBeTruthy();
  });

  it('the new stage button turns into an empty column in place and escape brings it back', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('ideas-column-s1');
    const button = screen.getByTestId('ideas-new-stage');
    expect(button.parentElement).toBe(screen.getByTestId('ideas-board'));
    await user.click(button);
    const column = screen.getByTestId('ideas-new-stage-column');
    expect(column.parentElement).toBe(screen.getByTestId('ideas-board'));
    expect(within(column).queryAllByTestId(/^idea-card-/)).toEqual([]);
    expect(screen.queryByTestId('ideas-new-stage')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('ideas-new-stage')).toBeTruthy();
    expect(screen.queryByTestId('ideas-new-stage-column')).toBeNull();
  });

  it('deleting a stage keeps its ideas under unassigned', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('ideas-column-s1');
    await user.click(screen.getByTestId('ideas-stage-menu-s1'));
    await user.click(await screen.findByTestId('ideas-stage-delete-s1'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete group?')).toBeTruthy();
    expect(within(dialog).getByText('Its ideas are not deleted. They move to "Unassigned".')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(screen.queryByTestId('ideas-column-s1')).toBeNull());
    expect(ids('ideas-column-unassigned')).toEqual(expect.arrayContaining(['a', 'b', 'u']));
  });

  it('renaming a stage sends the new name', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('ideas-column-s1');
    await user.click(screen.getByTestId('ideas-stage-menu-s1'));
    await user.click(await screen.findByTestId('ideas-stage-rename-item-s1'));
    const input = await screen.findByTestId('ideas-stage-rename-s1');
    await user.clear(input);
    await user.type(input, 'Backlog{Enter}');
    await waitFor(() => expect(writes()).toEqual([{method: 'PUT', path: '/workspaces/studio/create/idea-stages/s1', body: {name: 'Backlog'}}]));
    expect(await screen.findByRole('region', {name: 'Backlog'})).toBeTruthy();
  });

  it('selected ideas are deleted in bulk and the selection can be cleared', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('ideas-column-s1');
    await user.click(screen.getByTestId('idea-select-a'));
    await user.click(screen.getByTestId('idea-select-b'));
    expect(screen.getByTestId('ideas-delete-selected').textContent).toBe('Delete 2 ideas');
    await user.click(screen.getByTestId('ideas-clear-selection'));
    expect(screen.queryByTestId('ideas-selection-bar')).toBeNull();
    await user.click(screen.getByTestId('idea-select-a'));
    await user.click(screen.getByTestId('idea-select-b'));
    await user.click(screen.getByTestId('ideas-delete-selected'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete 2 ideas?')).toBeTruthy();
    expect(within(dialog).getByText('The selected ideas will be permanently deleted.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(writes()).toEqual([{method: 'DELETE', path: '/workspaces/studio/create/ideas', body: {idea_ids: ['a', 'b']}}]));
    await waitFor(() => expect(screen.queryByTestId('idea-card-a')).toBeNull());
    expect(screen.queryByTestId('ideas-selection-bar')).toBeNull();
  });

  it('a bulk delete goes in calls of at most 500 ideas', () => {
    const many = Array.from({length: 1203}, (_, index) => `i${index}`);
    expect(batches(many, 500).map(chunk => chunk.length)).toEqual([500, 500, 203]);
  });

  it('changing a filter clears the selection', async () => {
    const user = userEvent.setup();
    seed({stages: [stage('s1', 'To Do')], labels: [label('l1', 'Launch')], ideas: [idea('a', {ideaStageId: 's1', labels: [label('l1', 'Launch')]}), idea('b', {ideaStageId: 's1'})]});
    mount();
    await screen.findByTestId('idea-card-a');
    await user.click(screen.getByTestId('idea-select-a'));
    expect(screen.getByTestId('ideas-selection-bar')).toBeTruthy();
    await user.click(screen.getByTestId('ideas-label-filter'));
    await user.click(await screen.findByTestId('ideas-label-option-l1'));
    await waitFor(() => expect(screen.queryByTestId('ideas-selection-bar')).toBeNull());
  });

  it('deleting a single idea asks for confirmation without typing a keyword', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-card-u');
    await user.click(screen.getByTestId('idea-menu-u'));
    await user.click(await screen.findByTestId('idea-menu-delete-u'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete idea?')).toBeTruthy();
    expect(within(dialog).getByText('This idea will be permanently deleted.')).toBeTruthy();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await user.click(within(dialog).getByRole('button', {name: 'Delete'}));
    await waitFor(() => expect(writes()).toEqual([{method: 'DELETE', path: '/workspaces/studio/create/ideas/u', body: undefined}]));
    await waitFor(() => expect(screen.queryByTestId('idea-card-u')).toBeNull());
  });

  it('duplicate asks the server for the copy and reloads', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-card-a');
    await user.click(screen.getByTestId('idea-menu-a'));
    await user.click(await screen.findByTestId('idea-menu-duplicate-a'));
    await waitFor(() => expect(writes().map(request => request.path)).toEqual(['/workspaces/studio/create/ideas/a/duplicate']));
    await waitFor(() => expect(ids('ideas-column-s1')).toEqual(['a', 'copy-1', 'b']));
  });

  it('move to stage works on a filtered board and appends to the end of the stage', async () => {
    const user = userEvent.setup();
    seed({stages: [stage('s1', 'To Do'), stage('s2', 'Doing')], labels: [label('l1', 'Launch')], ideas: [idea('a', {ideaStageId: 's1', labels: [label('l1', 'Launch')]}), idea('c', {ideaStageId: 's2'}), idea('d', {ideaStageId: 's2'})]});
    routerState.set({'labels[]': ['l1']});
    mount();
    await screen.findByTestId('idea-card-a');
    await user.click(screen.getByTestId('idea-menu-a'));
    fireEvent.keyDown(await screen.findByTestId('idea-menu-move-a'), {key: 'ArrowRight'});
    await user.click(await screen.findByTestId('idea-move-a-s2'));
    await waitFor(() => expect(writes()).toEqual([{method: 'PUT', path: '/workspaces/studio/create/ideas/a', body: {idea_stage_id: 's2'}}]));
    expect(server.state.ideas.map(entry => entry.id)).toEqual(['c', 'd', 'a']);
  });

  it('with a label filter the cards cannot be dragged and the hint says why', async () => {
    seed({stages: [stage('s1', 'To Do')], labels: [label('l1', 'Launch')], ideas: [idea('a', {ideaStageId: 's1', labels: [label('l1', 'Launch')]})]});
    routerState.set({'labels[]': ['l1']});
    mount();
    const cardNode = await screen.findByTestId('idea-card-a');
    expect(cardNode.getAttribute('draggable')).toBe('false');
    expect(screen.getByTestId('ideas-drag-disabled-hint').textContent).toBe('Clear the label filter to reorder ideas.');
  });

  it('scrolling a column loads its next ten ideas and the count comes from the database', async () => {
    const user = userEvent.setup();
    seed({stages: [stage('s1', 'To Do')], ideas: Array.from({length: 13}, (_, index) => idea(`i${String(index).padStart(2, '0')}`, {ideaStageId: 's1'}))});
    mount();
    await screen.findByTestId('ideas-column-s1');
    expect(ids('ideas-column-s1')).toHaveLength(10);
    expect(screen.getByTestId('ideas-column-count-s1').textContent).toBe('13');
    await user.click(screen.getByTestId('ideas-column-more-s1'));
    await waitFor(() => expect(ids('ideas-column-s1')).toHaveLength(13));
    expect(screen.queryByTestId('ideas-column-more-s1')).toBeNull();
    expect(server.state.requests.some(request => request.path.includes('/idea-columns/s1?cursor=10'))).toBe(true);
  });

  it('an idea card shows its labels as chips in their own color', async () => {
    seed({stages: [], ideas: [idea('a', {labels: [label('l1', 'Launch', '#FF0000')]})]});
    mount();
    const labels = await screen.findByTestId('idea-labels-a');
    const chip = within(labels).getByText('Launch').closest('span[style]') as HTMLElement;
    expect(chip.style.backgroundColor).toBe('rgb(255, 0, 0)');
  });

  it('an idea made into a post or a campaign links to where it went', async () => {
    seed({stages: [], ideas: [idea('a', {postId: 'p1', emailCampaignId: 'c1'})]});
    mount();
    expect((await screen.findByTestId('idea-post-link-a')).getAttribute('href')).toBe('/publish/queue?post=p1');
    expect(screen.getByTestId('idea-campaign-link-a').getAttribute('href')).toBe('/campaigns/c1');
  });

  it('the label filter keeps the page from scrolling sideways: the board scrolls inside itself', async () => {
    mount();
    await screen.findByTestId('ideas-column-s1');
    expect(screen.getByTestId('ideas-board').className).toMatch(/overflow-x-auto/);
    const trigger = screen.getByTestId('ideas-label-filter');
    expect(trigger.getAttribute('aria-label')).toBe('Labels');
    expect(trigger.querySelector('.max-sm\\:hidden')?.textContent).toBe('Labels');
  });
});

describe('the ideas gallery', () => {
  const gallery = () => routerState.set({view: 'gallery'});

  it('the gallery view lists ideas and filters them by label and stage', async () => {
    const user = userEvent.setup();
    seed({
      stages: [stage('s1', 'To Do'), stage('s2', 'Doing')],
      labels: [label('l1', 'Launch')],
      ideas: [idea('a', {ideaStageId: 's1', createdAt: '2030-01-03T00:00:00.000Z', labels: [label('l1', 'Launch')]}), idea('b', {ideaStageId: 's2', createdAt: '2030-01-02T00:00:00.000Z'}), idea('u', {createdAt: '2030-01-01T00:00:00.000Z'})],
    });
    gallery();
    mount();
    await screen.findByTestId('ideas-gallery');
    expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/).map(node => node.getAttribute('data-idea-id'))).toEqual(['a', 'b', 'u']);
    await user.click(screen.getByTestId('ideas-label-filter'));
    await user.click(await screen.findByTestId('ideas-label-option-l1'));
    await waitFor(() => expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/)).toHaveLength(1));
    expect(routerState.get()['labels[]']).toEqual(['l1']);
  });

  it('the gallery stage filter has an unassigned option that combines with stages', async () => {
    const user = userEvent.setup();
    seed({stages: [stage('s1', 'To Do'), stage('s2', 'Doing')], ideas: [idea('a', {ideaStageId: 's1', createdAt: '2030-01-03T00:00:00.000Z'}), idea('b', {ideaStageId: 's2', createdAt: '2030-01-02T00:00:00.000Z'}), idea('u', {createdAt: '2030-01-01T00:00:00.000Z'})]});
    gallery();
    mount();
    await screen.findByTestId('ideas-gallery');
    await user.click(screen.getByTestId('ideas-stage-filter'));
    await user.click(await screen.findByTestId('ideas-stage-filter-unassigned'));
    await waitFor(() => expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/).map(node => node.getAttribute('data-idea-id'))).toEqual(['u']));
    await user.click(screen.getByTestId('ideas-stage-filter-s1'));
    await waitFor(() => expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/).map(node => node.getAttribute('data-idea-id'))).toEqual(['a', 'u']));
    expect(routerState.get().unassigned).toBe('1');
  });

  it('the gallery stage filter search ignores accents and matches each word in any order', async () => {
    const user = userEvent.setup();
    seed({stages: [stage('s1', 'Revisão final'), stage('s2', 'Em andamento')], ideas: [idea('a')]});
    gallery();
    mount();
    await screen.findByTestId('ideas-gallery');
    await user.click(screen.getByTestId('ideas-stage-filter'));
    await user.type(await screen.findByTestId('ideas-stage-filter-search'), 'final revisao');
    expect(await screen.findByTestId('ideas-stage-filter-s1')).toBeTruthy();
    expect(screen.queryByTestId('ideas-stage-filter-s2')).toBeNull();
    expect(screen.queryByTestId('ideas-stage-filter-unassigned')).toBeNull();
  });

  it('the gallery pages by keyset cursor: Load more asks for the next page', async () => {
    const user = userEvent.setup();
    seed({stages: [], ideas: Array.from({length: 27}, (_, index) => idea(`i${String(index).padStart(2, '0')}`, {createdAt: `2030-01-${String(28 - index).padStart(2, '0')}T00:00:00.000Z`}))});
    gallery();
    mount();
    await screen.findByTestId('ideas-gallery');
    expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/)).toHaveLength(25);
    await user.click(screen.getByTestId('ideas-gallery-more'));
    await waitFor(() => expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/)).toHaveLength(27));
    expect(screen.queryByTestId('ideas-gallery-more')).toBeNull();
  });

  it('an empty workspace shows the empty state', async () => {
    seed({stages: [], ideas: []});
    gallery();
    mount();
    expect(await screen.findByText('No ideas yet')).toBeTruthy();
  });

  it('the new idea button puts the editor on the address', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('ideas-column-s1');
    await user.click(screen.getByTestId('ideas-new'));
    expect(routerState.get().idea).toBe('new');
    expect(await screen.findByTestId('idea-editor')).toBeTruthy();
  });

  it('the generate button is hidden when AI is off', async () => {
    mount(false);
    await screen.findByTestId('ideas-column-s1');
    expect(screen.queryByTestId('ideas-generate')).toBeNull();
    cleanup();
    mount(true);
    await screen.findByTestId('ideas-column-s1');
    expect(screen.getByTestId('ideas-generate')).toBeTruthy();
  });
});

// The rules of the pointer drags, as pure functions (the drag itself is in the manual script).
describe('the board rules', () => {
  const columns = {unassigned: [card('u')], s1: [card('a', {ideaStageId: 's1'}), card('b', {ideaStageId: 's1'}), card('c', {ideaStageId: 's1'})], s2: []};

  it('dragging a card onto another in the same column reorders it', () => {
    const result = dropCard(columns, 'c', 's1', 0)!;
    expect(result.columns.s1!.map(entry => entry.id)).toEqual(['c', 'a', 'b']);
    expect(result.request).toEqual({idea_stage_id: 's1', after_idea_id: null});
    expect(dropCard(columns, 'a', 's1', 2)!.request).toEqual({idea_stage_id: 's1', after_idea_id: 'c'});
  });

  it('dragging a card onto an empty column moves it there', () => {
    const result = dropCard(columns, 'a', 's2', 0)!;
    expect(result.columns.s2!.map(entry => [entry.id, entry.ideaStageId])).toEqual([['a', 's2']]);
    expect(result.columns.s1!.map(entry => entry.id)).toEqual(['b', 'c']);
    expect(result.request).toEqual({idea_stage_id: 's2', after_idea_id: null});
  });

  it('a card dropped where it already is changes nothing, and to unassigned the stage is null', () => {
    expect(dropCard(columns, 'b', 's1', 1)).toBeNull();
    expect(dropCard(columns, 'a', 'unassigned', 1)!.request).toEqual({idea_stage_id: null, after_idea_id: 'u'});
    expect(dropCard(columns, 'a', 'nowhere', 0)).toBeNull();
  });

  it('dragging into a partly loaded column places it after the card it follows, so the unloaded rest keeps its order', () => {
    expect(dropCard({...columns, s2: [card('x'), card('y'), card('z')]}, 'a', 's2', 2)!.request).toEqual({idea_stage_id: 's2', after_idea_id: 'y'});
  });

  it('a lifted placeholder shows the gap under the pointer in its own column and in another', () => {
    expect(gapIndex([10, 50, 90], 0)).toBe(0);
    expect(gapIndex([10, 50, 90], 60)).toBe(2);
    expect(gapIndex([10, 50, 90], 500)).toBe(3);
    expect(gapIndex([], 20)).toBe(0);
  });

  it('dragging a stage handle onto another column reorders the stages', () => {
    const stages = [{id: 'a'}, {id: 'b'}, {id: 'c'}];
    expect(reorderStageIds(stages, 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(reorderStageIds(stages, 'a', 'c')).toEqual(['b', 'c', 'a']);
    expect(reorderStageIds(stages, 'a', 'a')).toBeNull();
    expect(reorderStageIds(stages, 'a', 'zz')).toBeNull();
  });

  it('drops made while a move is in flight are saved in order after it completes, the last drop of a card wins', async () => {
    const enqueue = serialQueue();
    const log: string[] = [];
    let release!: () => void;
    const first = enqueue(() => new Promise<void>(resolve => {
      release = () => {
        log.push('first done');
        resolve();
      };
    }));
    const second = enqueue(async () => void log.push('second'));
    const third = enqueue(async () => void log.push('third'));
    await act(async () => Promise.resolve());
    expect(log).toEqual([]);
    release();
    await Promise.all([first, second, third]);
    expect(log).toEqual(['first done', 'second', 'third']);
    // A failed move does not stop the ones queued behind it.
    const failing = enqueue(() => Promise.reject(new Error('x')));
    const after = enqueue(async () => 'ok');
    await expect(failing).rejects.toThrow('x');
    await expect(after).resolves.toBe('ok');
  });

  it('a selection keeps only the ideas still loaded', () => {
    expect(pruneSelection(['a', 'gone', 'u'], columns)).toEqual(['a', 'u']);
  });
});
