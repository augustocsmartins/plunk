import type {WorkflowStep} from '@plunk/db';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {InstagramExecutionDetails} from '../InstagramExecutionDetails';

import {EditStepDialog} from '../workflow-steps';

const fetch = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const ai = vi.hoisted(() => ({enabled: false}));
vi.mock('../../lib/network', () => ({network: {fetch}}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: ai.enabled}}}})}));
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { ai.enabled = false; cleanup(); fetch.mockClear(); vi.unstubAllGlobals(); });

function edit(type: WorkflowStep['type'], config: object, instagram = true) {
  render(<EditStepDialog step={{id: 'step', type, config, name: 'Step'} as WorkflowStep}
    workflowId="flow" open onOpenChange={vi.fn()} onSuccess={vi.fn()}
    instagram={instagram} />);
  return userEvent.setup();
}

async function save(config: object, user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', {name: 'Save Changes'}));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('PATCH', '/workflows/flow/steps/step', {name: 'Step', config}));
}

describe('Instagram workflow step editor', () => {
  it('edits a direct message and preserves its link buttons', async () => {
    const links = [{label: 'Open', url: 'https://example.com'}];
    const user = edit('INSTAGRAM_DM', {text: 'Before', links});
    const input = screen.getByLabelText('Message text');
    await user.clear(input);
    await user.type(input, 'After');
    await save({text: 'After', links}, user);
  });

  it('edits public variations', async () => {
    const user = edit('INSTAGRAM_PUBLIC_REPLY', {variations: ['Before']});
    const input = screen.getByLabelText('Public reply 1');
    await user.clear(input);
    await user.type(input, 'After');
    await save({variations: ['After']}, user);
  });

  it('edits the follow prompt button', async () => {
    const user = edit('INSTAGRAM_FOLLOW_GATE', {text: 'Follow first', button: {label: 'Done'}});
    const input = screen.getByLabelText('Follow button label');
    await user.clear(input);
    await user.type(input, 'I followed');
    await save({text: 'Follow first', button: {label: 'I followed'}}, user);
  });

  it('uses only Instagram events and saves the timeout of the wait branch', async () => {
    const user = edit('WAIT_FOR_EVENT', {scope: 'instagram', eventName: 'instagram.postback'});
    await user.selectOptions(screen.getByLabelText('Instagram event'), 'instagram.seen');
    await user.type(screen.getByLabelText('Timeout (seconds)'), '90');
    await save({scope: 'instagram', eventName: 'instagram.seen', timeout: 90}, user);
  });

  it('preserves the email event action and configuration', async () => {
    const user = edit('WAIT_FOR_EVENT', {eventName: 'email.open', scope: 'execution', timeout: 60}, false);
    expect(screen.queryByLabelText('Instagram event')).toBeNull();
    expect(screen.getByLabelText('Only emails from this run')).toBeTruthy();
    await save({eventName: 'email.open', scope: 'execution', timeout: 60}, user);
  });
});

// Written from scratch (stage 6, H1): variations are suggested, the person picks one and saves.
describe('Instagram automation AI variations', () => {
  it('has no suggestion control without an AI key', () => {
    edit('INSTAGRAM_PUBLIC_REPLY', {variations: ['Thanks!']});
    expect(screen.queryByRole('button', {name: 'Suggest variations'})).toBeNull();
  });

  it('adds the picked public reply as a variation and saves nothing until the person saves', async () => {
    ai.enabled = true;
    fetch.mockResolvedValueOnce({success: true, data: {suggestions: ['Sent you a DM!', 'Check your inbox']}});
    const user = edit('INSTAGRAM_PUBLIC_REPLY', {variations: ['Thanks!']});
    await user.click(screen.getByRole('button', {name: 'Suggest variations'}));
    expect(fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/automations/variations', {kind: 'public_reply', brief: 'Step', current_content: 'Thanks!', locale: 'en'});
    expect(fetch).not.toHaveBeenCalledWith('PATCH', expect.anything(), expect.anything());
    await user.click((await screen.findAllByRole('button', {name: 'Use'}))[1]!);
    await save({variations: ['Thanks!', 'Check your inbox']}, user);
  });

  it('does not drop a pick at ten variations: the control is disabled and says why', async () => {
    ai.enabled = true;
    const variations = Array.from({length: 10}, (_, index) => `Reply ${index + 1}`);
    const user = edit('INSTAGRAM_PUBLIC_REPLY', {variations});
    const button = screen.getByRole('button', {name: 'Suggest variations'}) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText('You have 10 variations, the maximum. Remove one to add a suggestion.')).toBeTruthy();
    await user.click(button);
    expect(fetch).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
    await user.click(screen.getAllByRole('button', {name: 'Remove'})[0]!);
    expect((screen.getByRole('button', {name: 'Suggest variations'}) as HTMLButtonElement).disabled).toBe(false);
  });

  it('fills the direct message text with the picked variation', async () => {
    ai.enabled = true;
    fetch.mockResolvedValueOnce({success: true, data: {suggestions: ['Hi! Here is the link']}});
    const user = edit('INSTAGRAM_DM', {text: 'Before'});
    await user.click(screen.getByRole('button', {name: 'Suggest variations'}));
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    expect((screen.getByLabelText('Message text') as HTMLTextAreaElement).value).toBe('Hi! Here is the link');
  });
});

describe('Instagram automation AI variations: the 1000-character limit', () => {
  it('never cuts a public reply: one over the limit cannot be used, and says why', async () => {
    ai.enabled = true;
    fetch.mockResolvedValueOnce({success: true, data: {suggestions: ['x'.repeat(1001)]}});
    const user = edit('INSTAGRAM_PUBLIC_REPLY', {variations: ['Thanks!']});
    await user.click(screen.getByRole('button', {name: 'Suggest variations'}));
    expect((await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('This suggestion is longer than the 1000-character limit of the message.')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Use'}));
    expect(screen.queryByLabelText('Public reply 2')).toBeNull();
  });

  const EMOJI = '\u{1F600}';
  const pick = async (user: ReturnType<typeof userEvent.setup>, suggestion: string) => {
    fetch.mockResolvedValueOnce({success: true, data: {suggestions: [suggestion]}});
    await user.click(screen.getByRole('button', {name: 'Suggest variations'}));
    return (await screen.findByRole('button', {name: 'Use'})) as HTMLButtonElement;
  };

  // The save validators measure UTF-16 units (`.length`), so the gate does too: an emoji counts as 2.
  it('measures the direct message like the save validator: 600 emoji (1200 units) are blocked, 500 (1000) are used and saved', async () => {
    ai.enabled = true;
    const user = edit('INSTAGRAM_DM', {text: 'Before'});
    expect((await pick(user, EMOJI.repeat(600))).disabled).toBe(true);
    await user.click(screen.getByRole('button', {name: 'Suggest variations'}));
    const use = await pick(user, EMOJI.repeat(500));
    expect(use.disabled).toBe(false);
    await user.click(use);
    await save({text: EMOJI.repeat(500)}, user);
  });

  it('measures a button template against 640 units: 330 emoji are blocked, 320 are used and saved', async () => {
    ai.enabled = true;
    const links = [{label: 'Open', url: 'https://example.com'}];
    const user = edit('INSTAGRAM_DM', {text: 'Before', links});
    expect((await pick(user, EMOJI.repeat(330))).disabled).toBe(true);
    const use = await pick(user, EMOJI.repeat(320));
    expect(use.disabled).toBe(false);
    await user.click(use);
    await save({text: EMOJI.repeat(320), links}, user);
  });

  it('measures a public reply like the save validator: 501 emoji are blocked, 500 are used and saved', async () => {
    ai.enabled = true;
    const user = edit('INSTAGRAM_PUBLIC_REPLY', {variations: ['Thanks!']});
    expect((await pick(user, EMOJI.repeat(501))).disabled).toBe(true);
    const use = await pick(user, EMOJI.repeat(500));
    expect(use.disabled).toBe(false);
    await user.click(use);
    await save({variations: ['Thanks!', EMOJI.repeat(500)]}, user);
  });
});

describe('Instagram execution history', () => {
  it('shows an older published run without a contact and the held send for its step', async () => {
    const result = {
      contact: null, socialAccount: {username: 'studio'}, networkUsername: 'visitor', networkUserId: '1009',
      version: {number: 1, steps: []},
      sends: [{id: 'send', status: 'SCHEDULED', reason: 'PAUSED'}],
      stepExecutions: [{id: 'result', status: 'RUNNING', step: {name: 'Old reply'}, output: {operationId: 'send'}}],
    };
    const fetchHistory = vi.fn().mockResolvedValue(result);
    render(<SWRConfig value={{provider: () => new Map(), fetcher: fetchHistory}}>
      <InstagramExecutionDetails workflowId="flow" executionId="old-run" onClose={vi.fn()} />
    </SWRConfig>);
    expect(await screen.findByText('Version 1')).toBeTruthy();
    expect(screen.getByText('@studio')).toBeTruthy();
    expect(screen.getByText('@visitor')).toBeTruthy();
    expect(screen.getByText('1009')).toBeTruthy();
    expect(screen.getByText('Old reply')).toBeTruthy();
    expect(screen.getByText('Account paused')).toBeTruthy();
    expect(screen.getByText('Held')).toBeTruthy();
    expect(fetchHistory).toHaveBeenCalledWith('/workflows/flow/executions/old-run');
  });
});
