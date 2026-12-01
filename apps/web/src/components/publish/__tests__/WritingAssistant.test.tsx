import {fireEvent, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {composerSlots} from '../composer/composerSlots';
import {ig1, ig2, renderComposer, setupDom} from './composerFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

type Body = {mode: string; prompt?: string; current_content?: string; previous_content?: string; platform: string | null; social_account_id: string | null; content_type: string | null; locale: string};
/** The assistant endpoint: answers are queued, each request is kept. */
function assistant(answers: Array<string | Error>) {
  const calls: Body[] = [];
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (_method: string, path: string, body: Body) => {
    expect(path).toBe('/workspaces/studio/posts/ai/assist');
    calls.push(body);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return {success: true, data: {content: next ?? ''}};
  });
  return calls;
}

const caption = () => screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement;
const open = async (content = '', props: Parameters<typeof renderComposer>[0] = {}) => {
  const view = renderComposer({slots: composerSlots(), socialAccounts: [ig1, ig2], aiEnabled: true, ...props});
  await view.user.click(screen.getByTestId('composer-add-account'));
  await view.user.click(screen.getByTestId('composer-account-option-ig1'));
  await view.user.keyboard('{Escape}');
  if (content) fireEvent.change(caption(), {target: {value: content}});
  await view.user.click(screen.getByTestId('composer-ai-assistant'));
  return view;
};

beforeEach(() => void window.localStorage.clear());

// Ported from TryPost: tests/Browser/WritingAssistantTest.php (the X cases wait for stage 5) and the panel's own behavior.
describe('the writing assistant', () => {
  it('the assistant shows its disclaimer and disables rewrites without text', async () => {
    assistant([]);
    await open();
    expect(screen.getByTestId('writing-assistant-panel')).toBeTruthy();
    expect(screen.getByTestId('writing-assistant-disclaimer').textContent).toBe('AI can make mistakes. Double-check suggestions before you post.');
    for (const mode of ['rephrase', 'shorten', 'expand', 'more_casual', 'more_formal']) expect((screen.getByTestId(`writing-assistant-mode-${mode}`) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('writing-assistant-mode-generate') as HTMLButtonElement).disabled).toBe(false);
  });

  it('the assistant buttons do not exist when the server has no AI key', async () => {
    assistant([]);
    renderComposer({slots: composerSlots(), socialAccounts: [ig1], aiEnabled: false});
    expect(screen.queryByTestId('composer-ai-assistant')).toBeNull();
    expect(screen.queryByTestId('composer-assistant-panel')).toBeNull();
  });

  it('generate needs four words, regenerates and inserts after the existing text', async () => {
    const calls = assistant(['First idea', 'Second idea']);
    const {user} = await open('Existing line');
    await user.click(screen.getByTestId('writing-assistant-mode-generate'));
    await user.type(screen.getByTestId('writing-assistant-prompt'), 'new');
    expect((screen.getByTestId('writing-assistant-generate') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('writing-assistant-prompt-hint').textContent).toBe('Use at least 4 words.');
    await user.type(screen.getByTestId('writing-assistant-prompt'), ' summer collection launch');
    expect((screen.getByTestId('writing-assistant-generate') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId('writing-assistant-prompt-hint')).toBeNull();
    await user.click(screen.getByTestId('writing-assistant-generate'));
    await waitFor(() => expect(screen.getByTestId('writing-assistant-suggestion').textContent).toBe('First idea'));
    await user.click(screen.getByTestId('writing-assistant-regenerate'));
    await waitFor(() => expect(screen.getByTestId('writing-assistant-suggestion').textContent).toBe('Second idea'));
    await user.click(screen.getByTestId('writing-assistant-insert'));
    expect(caption().value).toBe('Existing line\n\nSecond idea');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({mode: 'generate', prompt: 'new summer collection launch', platform: 'INSTAGRAM', social_account_id: 'ig1', content_type: 'instagram_feed'});
    expect(calls[1]).toMatchObject({mode: 'regenerate', prompt: 'new summer collection launch', previous_content: 'First idea'});
  });

  it('a rewrite replaces the text and offers no regenerate', async () => {
    const calls = assistant(['Hi everyone']);
    const {user} = await open('Hello world');
    await user.click(screen.getByTestId('writing-assistant-mode-rephrase'));
    await waitFor(() => expect(screen.getByTestId('writing-assistant-replace')).toBeTruthy());
    expect(screen.queryByTestId('writing-assistant-regenerate')).toBeNull();
    await user.click(screen.getByTestId('writing-assistant-replace'));
    expect(caption().value).toBe('Hi everyone');
    expect(calls[0]).toMatchObject({mode: 'rephrase', current_content: 'Hello world'});
  });

  it('shorten is a rewrite that replaces the text', async () => {
    const calls = assistant(['Short']);
    const {user} = await open('A much longer line of text');
    await user.click(screen.getByTestId('writing-assistant-mode-shorten'));
    await user.click(await screen.findByTestId('writing-assistant-replace'));
    expect(caption().value).toBe('Short');
    expect(calls[0]!.mode).toBe('shorten');
  });

  it('the suggestion is never applied until the user accepts it, and Back drops it', async () => {
    assistant(['Maybe this']);
    const {user} = await open('Hello world');
    await user.click(screen.getByTestId('writing-assistant-mode-expand'));
    await screen.findByTestId('writing-assistant-suggestion');
    expect(caption().value).toBe('Hello world');
    await user.click(screen.getByTestId('writing-assistant-back'));
    expect(screen.getByTestId('writing-assistant-mode-expand')).toBeTruthy();
    expect(caption().value).toBe('Hello world');
  });

  it('a failure shows the server message, or the generic one, and the panel stays usable', async () => {
    assistant([new Error('Could not generate a suggestion. Please try again.'), new Error('')]);
    const {user} = await open('Hello world');
    await user.click(screen.getByTestId('writing-assistant-mode-rephrase'));
    expect((await screen.findByTestId('writing-assistant-error')).textContent).toBe('Could not generate a suggestion. Please try again.');
    await user.click(screen.getByTestId('writing-assistant-mode-rephrase'));
    await waitFor(() => expect(screen.getByTestId('writing-assistant-error').textContent).toBe('Could not generate a suggestion. Please try again.'));
    expect((screen.getByTestId('writing-assistant-mode-rephrase') as HTMLButtonElement).disabled).toBe(false);
  });

  it('the prompt counter follows the typing and turns red past the limit', async () => {
    assistant([]);
    const {user} = await open();
    await user.click(screen.getByTestId('writing-assistant-mode-generate'));
    expect(screen.getByTestId('writing-assistant-prompt-count').textContent).toBe('0/10,000');
    fireEvent.change(screen.getByTestId('writing-assistant-prompt'), {target: {value: `${'word '.repeat(2001)}`}});
    expect(screen.getByTestId('writing-assistant-prompt-count').className).toContain('text-red-600');
    expect((screen.getByTestId('writing-assistant-generate') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the channel line shows the network and its character limit', async () => {
    assistant([]);
    await open();
    expect(screen.getByTestId('writing-assistant-channel').textContent).toBe('Tailored for Instagram · up to 2,200 characters');
  });

  it('closing and reopening the panel starts over and a pending suggestion never reaches the text', async () => {
    assistant(['Pending']);
    const {user} = await open('Hello world');
    await user.click(screen.getByTestId('writing-assistant-mode-rephrase'));
    await screen.findByTestId('writing-assistant-suggestion');
    await user.click(screen.getByTestId('composer-preview-toggle'));
    await user.click(screen.getByTestId('composer-ai-assistant'));
    expect(screen.queryByTestId('writing-assistant-suggestion')).toBeNull();
    expect(screen.getByTestId('writing-assistant-mode-rephrase')).toBeTruthy();
    expect(caption().value).toBe('Hello world');
  });
});
