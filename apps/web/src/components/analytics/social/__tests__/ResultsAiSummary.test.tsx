/** The AI reading of the results (stage 6, H2): hidden without an AI key, asked for by a person, suggests only. */
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../../../lib/i18n/locales/pt-BR.json';
import {ResultsAiSummary} from '../ResultsAiSummary';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), ai: true, workspace: 'studio', toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('sonner', () => ({toast: mocks.toast}));
vi.mock('../../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}}}})}));
vi.mock('../../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: mocks.workspace}})}));

const ANSWER = {success: true, data: {summary: 'Reactions fell while engagement rose.', ideas: [{title: 'Reels about the launch', body: 'Show the making of.'}, {title: 'A Q&A story', body: 'Answer the top comments.'}]}};

beforeEach(() => {
  mocks.ai = true;
  mocks.workspace = 'studio';
  mocks.fetch.mockReset();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
});
afterEach(cleanup);

describe('ResultsAiSummary', () => {
  it('renders nothing when the server has no AI key', () => {
    mocks.ai = false;
    render(<ResultsAiSummary query="range=30d" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks only when the person clicks, for the period on screen, in the person\'s language', async () => {
    mocks.fetch.mockResolvedValue(ANSWER);
    const user = userEvent.setup();
    render(<ResultsAiSummary query="range=7d&labels=l1" />);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(screen.getByText(/Only totals and your top posts are sent to the AI/)).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    expect(await screen.findByText('Reactions fell while engagement rose.')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/insights/ai/summary?range=7d&labels=l1', {locale: 'en'});
    expect(screen.getByText('Reels about the launch')).toBeTruthy();
    expect(screen.getByText('Answer the top comments.')).toBeTruthy();
    expect(screen.getByText('AI can make mistakes. Double-check suggestions before you post.')).toBeTruthy();
  });

  it('shows the failure and keeps what was on screen', async () => {
    mocks.fetch.mockRejectedValue(new Error('There are no results in this period to summarize.'));
    const user = userEvent.setup();
    render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    expect((await screen.findByRole('alert')).textContent).toBe('There are no results in this period to summarize.');
  });

  it('drops a reading when the period or the filters change, so it never describes other numbers', async () => {
    mocks.fetch.mockResolvedValue(ANSWER);
    const user = userEvent.setup();
    const {rerender} = render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    expect(await screen.findByText('Reactions fell while engagement rose.')).toBeTruthy();
    rerender(<ResultsAiSummary query="range=30d" />);
    await waitFor(() => expect(screen.queryByText('Reactions fell while engagement rose.')).toBeNull());
  });

  it('does not bring an old reading or error back when the person returns to an earlier filter', async () => {
    mocks.fetch.mockResolvedValueOnce(ANSWER).mockRejectedValueOnce(new Error('Provider is down.'));
    const user = userEvent.setup();
    const {rerender} = render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    expect(await screen.findByText('Reactions fell while engagement rose.')).toBeTruthy();
    rerender(<ResultsAiSummary query="range=30d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    expect((await screen.findByRole('alert')).textContent).toBe('Provider is down.');
    rerender(<ResultsAiSummary query="range=7d" />);
    expect(screen.queryByText('Reactions fell while engagement rose.')).toBeNull();
    rerender(<ResultsAiSummary query="range=30d" />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it('never shows a reading under another workspace, finished or still pending', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mocks.fetch.mockResolvedValueOnce(ANSWER).mockReturnValueOnce(new Promise(done => (resolve = done)));
    const user = userEvent.setup();
    const {rerender} = render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    expect(await screen.findByText('Reactions fell while engagement rose.')).toBeTruthy();
    mocks.workspace = 'other';
    rerender(<ResultsAiSummary query="range=7d" />);
    await waitFor(() => expect(screen.queryByText('Reactions fell while engagement rose.')).toBeNull());
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    mocks.workspace = 'third';
    rerender(<ResultsAiSummary query="range=7d" />);
    resolve({success: true, data: {summary: 'Late answer for the other workspace.', ideas: []}});
    await new Promise(done => setTimeout(done, 20));
    expect(screen.queryByText('Late answer for the other workspace.')).toBeNull();
    expect(screen.getByRole('button', {name: 'Summarize with AI'}).hasAttribute('disabled')).toBe(false);
  });

  it('saves an idea only when the person clicks, as a new idea with its title and body', async () => {
    mocks.fetch.mockResolvedValueOnce(ANSWER).mockResolvedValueOnce({success: true, data: {id: 'idea-1'}});
    const user = userEvent.setup();
    render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    const saves = await screen.findAllByRole('button', {name: 'Save as idea'});
    expect(saves).toHaveLength(2);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await user.click(saves[1]!);
    await waitFor(() => expect(mocks.fetch).toHaveBeenLastCalledWith('POST', '/workspaces/studio/create/ideas', {title: 'A Q&A story', body: 'Answer the top comments.', idea_stage_id: null, media_ids: []}));
    expect(await screen.findByRole('button', {name: 'Saved'})).toBeTruthy();
    expect((screen.getByRole('button', {name: 'Saved'}) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.toast.success).toHaveBeenCalledWith('Saved as an idea');
  });

  it('cuts a long AI title to the idea title limit and sends no empty body', async () => {
    const title = 'x'.repeat(300);
    mocks.fetch.mockResolvedValueOnce({success: true, data: {summary: 'S.', ideas: [{title, body: ''}]}}).mockResolvedValueOnce({success: true, data: {id: 'idea-1'}});
    const user = userEvent.setup();
    render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    await user.click(await screen.findByRole('button', {name: 'Save as idea'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenLastCalledWith('POST', '/workspaces/studio/create/ideas', {title: 'x'.repeat(255), body: null, idea_stage_id: null, media_ids: []}));
  });

  it('shows a failed save and lets the person try again', async () => {
    mocks.fetch.mockResolvedValueOnce(ANSWER).mockRejectedValueOnce(new Error('Idea limit reached.'));
    const user = userEvent.setup();
    render(<ResultsAiSummary query="range=7d" />);
    await user.click(screen.getByRole('button', {name: 'Summarize with AI'}));
    await user.click((await screen.findAllByRole('button', {name: 'Save as idea'}))[0]!);
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Idea limit reached.'));
    expect((screen.getAllByRole('button', {name: 'Save as idea'})[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it('has a pt-BR text for every string', () => {
    const source = readFileSync(resolve(__dirname, '../ResultsAiSummary.tsx'), 'utf8');
    const missing = [...source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)].map(match => match[1]!.replace(/\\'/g, "'")).filter(key => !(key in ptBR));
    expect(missing).toEqual([]);
  });
});
