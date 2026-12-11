import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {resetUploadSlots, type UploadedMedia} from '../../../lib/media/uploadClient';
import {IdeasPage} from '../../create/ideas/IdeasPage';
import {idea, ideasServer, label, renderWithSwr, routerState, stage} from './ideasHarness';
import {installDomShims} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(), directUpload: vi.fn(), toastError: vi.fn(), openPostComposer: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../lib/media/uploadClient', async importOriginal => ({...(await importOriginal<typeof import('../../../lib/media/uploadClient')>()), directUpload: mocks.directUpload}));
vi.mock('sonner', () => ({toast: {error: mocks.toastError, success: vi.fn()}}));
vi.mock('../composer/composerStore', async importOriginal => ({...(await importOriginal<typeof import('../composer/composerStore')>()), openPostComposer: mocks.openPostComposer}));
vi.mock('next/router', async () => {
  const {routerState: state} = await import('./ideasHarness');
  return {useRouter: () => state.use()};
});

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [S1, S2, L1] = [uid(1), uid(2), uid(11)];
let server: ReturnType<typeof ideasServer>;
const labelsCreated: Array<{name: string}> = [];
function seed(init: Parameters<typeof ideasServer>[0] = {}) {
  server = ideasServer({stages: [stage(S1, 'To Do'), stage(S2, 'Revisão final')], ...init});
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'POST' && path === '/workspaces/studio/labels') {
      const created = {id: uid(300 + labelsCreated.length + 1), name: (body as {name: string}).name, color: (body as {color: string}).color, postsCount: 0};
      labelsCreated.push(created);
      server.state.labels.push({id: created.id, name: created.name, color: created.color});
      return {success: true, data: created};
    }
    if (method === 'POST' && path.endsWith('/posts/ai/assist')) return {success: true, data: {content: `AI: ${(body as {mode: string}).mode}`}};
    return server.handler(method, path, body);
  });
}
const mount = (aiEnabled = false) => renderWithSwr(<IdeasPage workspaceId="studio" aiEnabled={aiEnabled} />, path => mocks.fetch('GET', path));
const png = (name: string) => new File(['x'], name, {type: 'image/png'});
const uploaded = (file: File, n: number): UploadedMedia => ({id: uid(100 + n), path: `plunk/studio/${file.name}`, url: `https://m.test/${file.name}`, type: 'image', mime_type: file.type, original_filename: file.name, size: 1, upload_token: uid(200 + n), created_at: '2030-01-01T00:00:00.000Z', meta: {width: 10, height: 10}} as UploadedMedia);

/** An upload the test finishes by hand. */
function controlled() {
  mocks.directUpload.mockReset();
  const pending: Array<{file: File; signal: AbortSignal; resolve: () => void; reject: (error: unknown) => void}> = [];
  mocks.directUpload.mockImplementation(({file, signal}: {file: File; signal: AbortSignal}) => new Promise<UploadedMedia>((resolve, reject) => {
    const n = pending.length + 1;
    pending.push({file, signal, resolve: () => resolve(uploaded(file, n)), reject});
  }));
  return pending;
}

const writes = () => server.state.requests.filter(request => request.method !== 'GET' && !request.path.endsWith('/labels') && !request.path.endsWith('/ideas/generate'));
const save = () => screen.getByTestId('idea-editor-save') as HTMLButtonElement;
const input = () => screen.getByTestId('idea-editor-file-input') as HTMLInputElement;
const tiles = () => screen.queryAllByTestId(/^idea-editor-media-item-\d+$/);

beforeEach(() => {
  installDomShims();
  resetUploadSlots();
  labelsCreated.length = 0;
  routerState.set({idea: 'new'});
  routerState.replace.mockClear();
  mocks.toastError.mockClear();
  mocks.openPostComposer.mockClear();
  seed();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/CreateIdeaEditorTest.php (the crop and the pixels of the phone layout are in the manual script).
describe('the idea editor', () => {
  it('a label created from the idea editor is selected and saved with the idea', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-editor');
    await user.click(screen.getByTestId('idea-editor-labels'));
    await user.click(await screen.findByTestId('idea-editor-label-empty-create'));
    await user.type(await screen.findByTestId('idea-editor-label-new-name'), 'Launch');
    await user.click(screen.getByTestId('submit-idea-editor-label-new'));
    await waitFor(() => expect(within(screen.getByTestId('idea-editor-labels')).getByText('Launch')).toBeTruthy());
    await user.type(screen.getByTestId('idea-editor-title'), 'Launch plan');
    await user.click(save());
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]!.body).toMatchObject({title: 'Launch plan', label_ids: [uid(301)]});
  });

  it('a new idea is saved with its stage and label and the editor returns to the board', async () => {
    const user = userEvent.setup();
    seed({labels: [label(L1, 'Launch')]});
    mount();
    await screen.findByTestId('idea-editor');
    await user.click(screen.getByTestId('idea-editor-stage'));
    await user.click(await screen.findByTestId(`idea-editor-stage-${S1}`));
    await user.click(screen.getByTestId('idea-editor-labels'));
    await user.click(await screen.findByTestId(`idea-editor-label-option-${L1}`));
    await user.keyboard('{Escape}');
    await user.type(screen.getByTestId('idea-editor-title'), 'Spring launch');
    await user.type(screen.getByTestId('idea-editor-body'), 'Details');
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{method: 'POST', path: '/workspaces/studio/create/ideas', body: {title: 'Spring launch', body: 'Details', idea_stage_id: S1, media_ids: [], label_ids: [L1]}}]));
    await waitFor(() => expect(screen.queryByTestId('idea-editor')).toBeNull());
    expect(routerState.get().idea).toBeUndefined();
    expect(await screen.findByTestId('idea-card-new-1')).toBeTruthy();
  });

  it('a column plus button opens the editor already in that stage', async () => {
    const user = userEvent.setup();
    routerState.set({});
    mount();
    await user.click(await screen.findByTestId(`ideas-column-add-${S2}`));
    await user.type(await screen.findByTestId('idea-editor-title'), 'Idea');
    expect(screen.getByTestId('idea-editor-stage').textContent).toContain('Revisão final');
    await user.click(save());
    await waitFor(() => expect(writes()[0]!.body).toMatchObject({idea_stage_id: S2}));
  });

  it('an existing idea opens in the editor and saves its changes', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Old title', body: 'Old body', ideaStageId: S1})]});
    routerState.set({idea: 'a'});
    mount();
    expect(((await screen.findByDisplayValue('Old title')) as HTMLInputElement).value).toBe('Old title');
    expect((screen.getByTestId('idea-editor-body') as HTMLTextAreaElement).value).toBe('Old body');
    expect(screen.getByText('Edit idea')).toBeTruthy();
    await user.clear(screen.getByTestId('idea-editor-title'));
    await user.type(screen.getByTestId('idea-editor-title'), 'New title');
    await user.click(save());
    await waitFor(() => expect(writes()).toEqual([{method: 'PUT', path: '/workspaces/studio/create/ideas/a', body: {title: 'New title', body: 'Old body', idea_stage_id: S1, media_ids: [], label_ids: []}}]));
    expect(await screen.findByText('New title')).toBeTruthy();
  });

  it('an empty idea is refused before it is sent', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-editor');
    await user.click(save());
    expect((await screen.findByTestId('idea-editor-error')).textContent).toBe('Add a title, some text or media to save this idea.');
    expect(writes()).toEqual([]);
  });

  it('an uploaded image blocks saving until it is ready, then the idea owns it', async () => {
    const user = userEvent.setup();
    const pending = controlled();
    mount();
    await screen.findByTestId('idea-editor');
    await user.upload(input(), [png('a.png')]);
    expect(screen.getAllByTestId('idea-editor-upload-item')).toHaveLength(1);
    expect(save().disabled).toBe(true);
    await act(async () => pending[0]!.resolve());
    await waitFor(() => expect(tiles()).toHaveLength(1));
    expect(save().disabled).toBe(false);
    await user.click(save());
    await waitFor(() => expect(writes()[0]!.body).toMatchObject({media_ids: [uid(101)]}));
  });

  it('a failed upload blocks saving until it is removed', async () => {
    const user = userEvent.setup();
    const pending = controlled();
    mount();
    await screen.findByTestId('idea-editor');
    await user.type(screen.getByTestId('idea-editor-title'), 'x');
    await user.upload(input(), [png('a.png')]);
    await act(async () => pending[0]!.reject(Object.assign(new Error('network'), {reason: 'network'})));
    await screen.findByTestId('idea-editor-upload-error');
    expect(save().disabled).toBe(true);
    await user.click(screen.getByTestId('idea-editor-upload-remove-0'));
    expect(save().disabled).toBe(false);
  });

  it('a media error from the server lands on the tile it belongs to', async () => {
    const user = userEvent.setup();
    const pending = controlled();
    mount();
    await screen.findByTestId('idea-editor');
    await user.upload(input(), [png('a.png'), png('b.png')]);
    await act(async () => pending.forEach(entry => entry.resolve()));
    await waitFor(() => expect(tiles()).toHaveLength(2));
    server.state.mediaError = {field: 'media_ids.1', message: 'This upload expired. Add the file again.'};
    await user.click(save());
    expect((await screen.findByTestId('idea-editor-media-error-1')).textContent).toBe('This upload expired. Add the file again.');
    expect(screen.queryByTestId('idea-editor-media-error-0')).toBeNull();
    expect(screen.getByTestId('idea-editor')).toBeTruthy();
  });

  it('closing the editor aborts uploads in flight', async () => {
    const user = userEvent.setup();
    const pending = controlled();
    mount();
    await screen.findByTestId('idea-editor');
    await user.upload(input(), [png('a.png')]);
    expect(pending[0]!.signal.aborted).toBe(false);
    await user.click(screen.getByTestId('idea-editor-cancel'));
    await waitFor(() => expect(screen.queryByTestId('idea-editor')).toBeNull());
    expect(pending[0]!.signal.aborted).toBe(true);
  });

  it('the dropzone and the fields are disabled while the idea saves', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-editor');
    await user.type(screen.getByTestId('idea-editor-title'), 'Saving');
    let release!: () => void;
    const inner = server.handler;
    mocks.fetch.mockImplementation(async (method, path, body) => (method === 'POST' && path.endsWith('/create/ideas') ? new Promise(resolve => (release = () => resolve(inner(method, path, body)))) : inner(method, path, body)));
    await user.click(save());
    await waitFor(() => expect((screen.getByTestId('idea-editor-dropzone') as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByTestId('idea-editor-title') as HTMLInputElement).disabled).toBe(true);
    release();
    await waitFor(() => expect(screen.queryByTestId('idea-editor')).toBeNull());
  });

  it('the dropzone opens the file dialog and the toolbar has no separate add button', async () => {
    mount();
    await screen.findByTestId('idea-editor');
    const click = vi.spyOn(input(), 'click');
    fireEvent.click(screen.getByTestId('idea-editor-dropzone'));
    expect(click).toHaveBeenCalled();
    expect(within(screen.getByTestId('idea-editor-meta')).queryByText('Add media')).toBeNull();
  });

  it('no more than ten media are taken', async () => {
    const user = userEvent.setup();
    const pending = controlled();
    mount();
    await screen.findByTestId('idea-editor');
    await user.upload(input(), Array.from({length: 12}, (_, index) => png(`f${index}.png`)));
    expect(pending.length).toBeLessThanOrEqual(10);
  });

  it('the AI assistant rewrites and extends the body without a channel', async () => {
    const user = userEvent.setup();
    mount(true);
    await screen.findByTestId('idea-editor');
    fireEvent.change(screen.getByTestId('idea-editor-body'), {target: {value: 'Original text'}});
    await user.click(screen.getByTestId('idea-editor-assistant'));
    expect(screen.getByTestId('writing-assistant-panel')).toBeTruthy();
    expect(screen.queryByTestId('writing-assistant-channel')).toBeNull();
    await user.click(screen.getByTestId('writing-assistant-mode-expand'));
    await user.click(await screen.findByTestId('writing-assistant-replace'));
    expect((screen.getByTestId('idea-editor-body') as HTMLTextAreaElement).value).toBe('AI: expand');
    const body = mocks.fetch.mock.calls.find(call => call[1].endsWith('/posts/ai/assist'))![2] as Record<string, unknown>;
    expect(body).toMatchObject({platform: null, social_account_id: null, content_type: null});
  });

  it('without AI the assistant and the generator are not offered', async () => {
    mount(false);
    await screen.findByTestId('idea-editor');
    expect(screen.queryByTestId('idea-editor-assistant')).toBeNull();
    expect(screen.queryByTestId('idea-editor-generate')).toBeNull();
  });

  it('create post closes the editor and opens the composer with the idea', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Idea', body: 'The post text', ideaStageId: S1})]});
    routerState.set({idea: 'a'});
    mount();
    await screen.findByDisplayValue('Idea');
    await user.click(screen.getByTestId('idea-editor-create-post'));
    expect(mocks.openPostComposer).toHaveBeenCalledWith({draft: {content: 'The post text', media: [], scheduled_at: null, label_ids: []}, ideaId: 'a'});
    await waitFor(() => expect(screen.queryByTestId('idea-editor')).toBeNull());
  });

  it('an idea with only an image link shows it as a preview; create post imports the link and attaches the file', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Idea', body: 'Text', ideaStageId: S1, imageUrl: 'https://img.test/cover.jpg'})]});
    server.state.ideaImage = uploaded(png('cover.jpg'), 1) as unknown as Record<string, unknown>;
    routerState.set({idea: 'a'});
    mount();
    await screen.findByDisplayValue('Idea');
    const preview = (await screen.findByTestId('idea-editor-linked-image-preview')) as HTMLImageElement;
    expect(preview.getAttribute('src')).toBe('https://img.test/cover.jpg');
    expect(preview.getAttribute('referrerpolicy')).toBe('no-referrer');
    await user.click(screen.getByTestId('idea-editor-create-post'));
    await waitFor(() => expect(mocks.openPostComposer).toHaveBeenCalled());
    expect(server.state.requests.some(request => request.method === 'POST' && request.path.endsWith('/ideas/a/image'))).toBe(true);
    const draft = (mocks.openPostComposer.mock.calls[0]![0] as {draft: {media: Array<{id: string}>}}).draft;
    expect(draft.media.map(item => item.id)).toEqual([uid(101)]);
  });

  it('a failed import of the image link does not block the post', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Idea', body: 'Text', ideaStageId: S1, imageUrl: 'https://img.test/cover.jpg'})]});
    routerState.set({idea: 'a'});
    mount();
    await screen.findByDisplayValue('Idea');
    await user.click(screen.getByTestId('idea-editor-create-post'));
    await waitFor(() => expect(mocks.openPostComposer).toHaveBeenCalledWith({draft: {content: 'Text', media: [], scheduled_at: null, label_ids: []}, ideaId: 'a'}));
  });

  it('the image link can be removed from the idea; a broken link is hidden', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Idea', body: 'Text', ideaStageId: S1, imageUrl: 'https://img.test/cover.jpg'})]});
    routerState.set({idea: 'a'});
    mount();
    await screen.findByDisplayValue('Idea');
    fireEvent.error(await screen.findByTestId('idea-editor-linked-image-preview'));
    expect(await screen.findByTestId('idea-editor-linked-image-placeholder')).toBeTruthy();
    await user.click(screen.getByTestId('idea-editor-linked-image-remove'));
    expect(screen.queryByTestId('idea-editor-linked-image')).toBeNull();
    await user.click(save());
    await waitFor(() => expect(writes().some(request => request.method === 'PUT' && (request.body as Record<string, unknown>).image_url === null)).toBe(true));
  });

  it('create email campaign saves the idea and opens the campaign form with it', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-editor');
    await user.type(screen.getByTestId('idea-editor-title'), 'Newsletter idea');
    await user.click(screen.getByTestId('idea-editor-create-campaign'));
    await waitFor(() => expect(routerState.push).toHaveBeenCalledWith('/campaigns/create?idea=new-1'));
    expect(writes()).toHaveLength(1);
  });

  it('the editor footer renders cancel, then create post, then save', async () => {
    mount();
    await screen.findByTestId('idea-editor');
    const order = within(screen.getByTestId('idea-editor-footer')).getAllByRole('button').map(button => button.getAttribute('data-testid'));
    expect(order.indexOf('idea-editor-cancel')).toBeLessThan(order.indexOf('idea-editor-create-post'));
    expect(order.indexOf('idea-editor-create-post')).toBeLessThan(order.indexOf('idea-editor-save'));
  });

  it('the stage and labels triggers share the second row, and the stage search ignores accents and matches words in any order', async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByTestId('idea-editor');
    const meta = screen.getByTestId('idea-editor-meta');
    expect(within(meta).getByTestId('idea-editor-stage')).toBeTruthy();
    expect(within(meta).getByTestId('idea-editor-labels')).toBeTruthy();
    await user.click(screen.getByTestId('idea-editor-stage'));
    await user.type(await screen.findByTestId('idea-editor-stage-search'), 'final revisao');
    expect(await screen.findByTestId(`idea-editor-stage-${S2}`)).toBeTruthy();
    expect(screen.queryByTestId(`idea-editor-stage-${S1}`)).toBeNull();
  });

  it('the idea editor label button shows the first two labels and counts the rest', async () => {
    const labels = ['a', 'b', 'c', 'd'].map(id => label(id, `Label ${id}`));
    seed({labels, ideas: [idea('x', {title: 'Tagged', labels})]});
    routerState.set({idea: 'x'});
    mount();
    await screen.findByDisplayValue('Tagged');
    const button = await screen.findByTestId('idea-editor-labels');
    await waitFor(() => expect(within(button).getByText('Label a')).toBeTruthy());
    expect(within(button).getByText('Label b')).toBeTruthy();
    expect(within(button).queryByText('Label c')).toBeNull();
    expect(screen.getByTestId('idea-editor-labels-more').textContent).toBe('+2');
  });

  it('opening and closing an idea on the board reloads only the editor', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Idea', ideaStageId: S1})]});
    routerState.set({});
    mount();
    await screen.findByTestId('idea-card-a');
    const before = server.state.pageLoads;
    await user.click(screen.getByTestId('idea-open-a'));
    await screen.findByDisplayValue('Idea');
    await user.click(screen.getByTestId('idea-editor-cancel'));
    await waitFor(() => expect(screen.queryByTestId('idea-editor')).toBeNull());
    expect(server.state.pageLoads).toBe(before);
    expect(server.state.requests.filter(request => request.path.endsWith('/ideas/a'))).toHaveLength(1);
  });

  it('saving an idea reloads the board with the change', async () => {
    const user = userEvent.setup();
    seed({ideas: [idea('a', {title: 'Before', ideaStageId: S1})]});
    routerState.set({idea: 'a'});
    mount();
    await screen.findByDisplayValue('Before');
    const before = server.state.pageLoads;
    await user.clear(screen.getByTestId('idea-editor-title'));
    await user.type(screen.getByTestId('idea-editor-title'), 'After');
    await user.click(save());
    await waitFor(() => expect(server.state.pageLoads).toBeGreaterThan(before));
    expect(await screen.findByText('After')).toBeTruthy();
  });

  it('opening and closing an idea in the gallery keeps the loaded pages', async () => {
    const user = userEvent.setup();
    seed({ideas: Array.from({length: 27}, (_, index) => idea(`i${String(index).padStart(2, '0')}`, {createdAt: `2030-01-${String(28 - index).padStart(2, '0')}T00:00:00.000Z`}))});
    routerState.set({view: 'gallery'});
    mount();
    await screen.findByTestId('ideas-gallery');
    await user.click(screen.getByTestId('ideas-gallery-more'));
    await waitFor(() => expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/)).toHaveLength(27));
    await user.click(screen.getByTestId('idea-open-i26'));
    await screen.findByTestId('idea-editor');
    await user.click(screen.getByTestId('idea-editor-cancel'));
    await waitFor(() => expect(screen.queryByTestId('idea-editor')).toBeNull());
    expect(within(screen.getByTestId('ideas-gallery')).getAllByTestId(/^idea-card-/)).toHaveLength(27);
  });
});

describe('generating ideas', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    routerState.set({});
    mount(true);
    await user.click(await screen.findByTestId('ideas-generate'));
    await user.type(await screen.findByTestId('idea-generate-business'), 'A ceramics studio');
    await user.type(screen.getByTestId('idea-generate-audience'), 'Home decor lovers');
  };

  it('generate ideas shows one idea, generates again and opens it unsaved in the new idea editor', async () => {
    const user = userEvent.setup();
    server = ideasServer();
    seed();
    server.state.generate.push({title: 'One', body: 'First body'}, {title: 'Two', body: 'Second body'});
    await open(user);
    await user.click(screen.getByTestId('idea-generate-submit'));
    expect((await screen.findByTestId('idea-generate-result-title')).textContent).toBe('One');
    await user.click(screen.getByTestId('idea-generate-again'));
    await waitFor(() => expect(screen.getByTestId('idea-generate-result-title').textContent).toBe('Two'));
    await user.click(screen.getByTestId('idea-generate-use'));
    expect(((await screen.findByTestId('idea-editor-title')) as HTMLInputElement).value).toBe('Two');
    expect((screen.getByTestId('idea-editor-body') as HTMLTextAreaElement).value).toBe('Second body');
    expect(routerState.get().idea).toBe('new');
    expect(writes()).toEqual([]);
    const sent = server.state.requests.find(request => request.path.endsWith('/ideas/generate'))!.body;
    expect(sent).toMatchObject({business: 'A ceramics studio', audience: 'Home decor lovers', locale: 'en'});
  });

  it('generate ideas shows the payment required message inline when AI is denied', async () => {
    const user = userEvent.setup();
    seed();
    server.state.generate.push(Object.assign(new Error('Your workspace needs an active plan to use AI.'), {status: 402}));
    await open(user);
    await user.click(screen.getByTestId('idea-generate-submit'));
    expect((await screen.findByTestId('idea-generate-error')).textContent).toBe('Your workspace needs an active plan to use AI.');
    expect(screen.getByTestId('idea-generate-dialog')).toBeTruthy();
  });

  it('generate ideas shows the failure inline when the provider fails and a retry recovers', async () => {
    const user = userEvent.setup();
    seed();
    server.state.generate.push(Object.assign(new Error('Could not generate ideas. Try again.'), {status: 502}), {title: 'Recovered', body: 'Body'});
    await open(user);
    await user.click(screen.getByTestId('idea-generate-submit'));
    expect((await screen.findByTestId('idea-generate-error')).textContent).toBe('Could not generate ideas. Try again.');
    await user.click(screen.getByTestId('idea-generate-submit'));
    expect((await screen.findByTestId('idea-generate-result-title')).textContent).toBe('Recovered');
    expect(screen.queryByTestId('idea-generate-error')).toBeNull();
  });

  it('the generate ideas dialog keeps its footer on screen at 390px in the form and result states', async () => {
    const user = userEvent.setup();
    seed();
    await open(user);
    const dialog = screen.getByTestId('idea-generate-dialog');
    expect(dialog.className).toMatch(/max-h-\[90dvh\]/);
    expect(dialog.className).toMatch(/overflow-y-auto/);
    expect(within(dialog).getByTestId('idea-generate-cancel')).toBeTruthy();
    await user.click(screen.getByTestId('idea-generate-submit'));
    await screen.findByTestId('idea-generate-result');
    expect(within(dialog).getByTestId('idea-generate-use')).toBeTruthy();
  });

  it('the submit waits for both answers', async () => {
    const user = userEvent.setup();
    seed();
    routerState.set({});
    mount(true);
    await user.click(await screen.findByTestId('ideas-generate'));
    expect((await screen.findByTestId('idea-generate-submit') as HTMLButtonElement).disabled).toBe(true);
  });
});
