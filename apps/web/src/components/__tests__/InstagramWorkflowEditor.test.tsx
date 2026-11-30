import type {WorkflowStep} from '@plunk/db';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {InstagramExecutionDetails} from '../InstagramExecutionDetails';

import {EditStepDialog} from '../workflow-steps';

const fetch = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock('../../lib/network', () => ({network: {fetch}}));
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { cleanup(); fetch.mockClear(); vi.unstubAllGlobals(); });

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
