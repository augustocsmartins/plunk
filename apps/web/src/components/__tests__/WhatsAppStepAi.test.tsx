import type {WorkflowStep} from '@plunk/db';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {EditStepDialog} from '../workflow-steps';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), ai: false}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}})}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}}}})}));
afterEach(() => {
  mocks.ai = false;
  mocks.fetch.mockReset();
  cleanup();
});

const open = ({message = 'Your order shipped'}: {message?: string} = {}) => {
  const step = {id: 'step', type: 'SEND_WHATSAPP', name: 'Order shipped', config: {message, recipient: {type: 'CONTACT'}}} as unknown as WorkflowStep;
  render(<EditStepDialog step={step} workflowId="flow" open onOpenChange={vi.fn()} onSuccess={vi.fn()} />);
  return userEvent.setup();
};

const ask = async (user: ReturnType<typeof userEvent.setup>, label: string, ...suggestions: string[]) => {
  mocks.fetch.mockResolvedValueOnce({success: true, data: {suggestions}});
  await user.click(screen.getByRole('button', {name: label}));
};
const message = () => (screen.getByLabelText('Message') as HTMLTextAreaElement).value;

// Written from scratch (stage 6, H1): opening lines, a drafted message and variations, each applied only when picked.
describe('WhatsApp step AI suggestions', () => {
  it('has no suggestion control without an AI key', () => {
    open();
    expect(screen.queryByRole('button', {name: 'Suggest opening lines'})).toBeNull();
  });

  it('adds the picked opening line before the message', async () => {
    mocks.ai = true;
    const user = open();
    await ask(user, 'Suggest opening lines', 'Good news!', 'Hi there!');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/whatsapp', {task: 'subject', brief: 'Order shipped', locale: 'en'});
    expect(message()).toBe('Your order shipped');
    await user.click((await screen.findAllByRole('button', {name: 'Use'}))[0]!);
    expect(message()).toBe('Good news!\nYour order shipped');
  });

  it('drafts a message after the existing text', async () => {
    mocks.ai = true;
    const user = open();
    await ask(user, 'Draft message', 'Your order is on its way!');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/whatsapp', {task: 'body', brief: 'Order shipped', locale: 'en'});
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    expect(message()).toBe('Your order shipped\n\nYour order is on its way!');
  });

  it('replaces the message with the picked variation and saves nothing', async () => {
    mocks.ai = true;
    const user = open();
    await ask(user, 'Suggest variations', 'It shipped!', 'On its way!');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/whatsapp', {task: 'variations', current_content: 'Your order shipped', locale: 'en'});
    await user.click((await screen.findAllByRole('button', {name: 'Use'}))[1]!);
    expect(message()).toBe('On its way!');
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('never truncates the draft: an opening line or a drafted message that would pass 4096 characters cannot be used', async () => {
    mocks.ai = true;
    const user = open({message: 'x'.repeat(4090)});
    await ask(user, 'Suggest opening lines', 'Hello there friend');
    expect((await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Adding this would pass the 4096-character limit. Shorten the message first.')).toBeTruthy();
    await user.click(screen.getByRole('button', {name: 'Use'}));
    expect(message()).toBe('x'.repeat(4090));
    await ask(user, 'Draft message', 'Another');
    expect((await screen.findAllByRole('button', {name: 'Use'})).every(button => (button as HTMLButtonElement).disabled)).toBe(true);
  });

  // The workflow schema measures UTF-16 units (`.max(4096)`), so the gate does too: an emoji counts as 2.
  it('measures the message like the save validator: 3000 emoji (6000 units) are blocked', async () => {
    mocks.ai = true;
    const user = open();
    await ask(user, 'Suggest variations', '\u{1F600}'.repeat(3000));
    expect((await screen.findByRole('button', {name: 'Use'}) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Adding this would pass the 4096-character limit. Shorten the message first.')).toBeTruthy();
  });

  it('uses and saves a suggestion of exactly 4096 units (2048 emoji)', async () => {
    mocks.ai = true;
    const user = open();
    await ask(user, 'Suggest variations', '\u{1F600}'.repeat(2048));
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    expect(message()).toBe('\u{1F600}'.repeat(2048));
    await user.click(screen.getByRole('button', {name: 'Save Changes'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('PATCH', '/workflows/flow/steps/step', {name: 'Order shipped', config: {message: '\u{1F600}'.repeat(2048), recipient: {type: 'CONTACT', phoneField: 'phone'}}}));
  });
});
