/** The AI reading of the results (stage 6, H2): hidden without an AI key, asked for by a person, suggests only. */
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../../../lib/i18n/locales/pt-BR.json';
import {ResultsAiSummary} from '../ResultsAiSummary';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), ai: true, workspace: 'studio'}));
vi.mock('../../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}}}})}));
vi.mock('../../../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: mocks.workspace}})}));

const ANSWER = {success: true, data: {summary: 'Reactions fell while engagement rose.', ideas: [{title: 'Reels about the launch', body: 'Show the making of.'}, {title: 'A Q&A story', body: 'Answer the top comments.'}]}};

beforeEach(() => {
  mocks.ai = true;
  mocks.workspace = 'studio';
  mocks.fetch.mockReset();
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

  it('has a pt-BR text for every string', () => {
    const source = readFileSync(resolve(__dirname, '../ResultsAiSummary.tsx'), 'utf8');
    const missing = [...source.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)].map(match => match[1]!.replace(/\\'/g, "'")).filter(key => !(key in ptBR));
    expect(missing).toEqual([]);
  });
});
