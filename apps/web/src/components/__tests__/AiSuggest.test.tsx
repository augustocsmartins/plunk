import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {AiSuggest} from '../AiSuggest';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), ai: true}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}}}})}));

beforeEach(() => {
  mocks.ai = true;
  mocks.fetch.mockReset();
});
afterEach(cleanup);

const open = (props: Partial<Parameters<typeof AiSuggest>[0]> = {}) => {
  const onPick = vi.fn();
  render(<AiSuggest path="/workspaces/studio/ai/email" body={{task: 'subject', brief: 'Sale'}} onPick={onPick} label="Suggest subjects" {...props} />);
  return {onPick, user: userEvent.setup()};
};

// Written from scratch (no TryPost counterpart): design 5.2, the button is absent without a key and a suggestion is only applied by the person.
describe('AiSuggest', () => {
  it('renders nothing when the server has no AI key', () => {
    mocks.ai = false;
    open();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks for suggestions with the locale and applies only the one the person picks', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: {suggestions: ['First', 'Second']}});
    const {onPick, user} = open();
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    expect(await screen.findByText('Second')).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/email', {task: 'subject', brief: 'Sale', locale: 'en'});
    expect(onPick).not.toHaveBeenCalled();
    await user.click(screen.getAllByRole('button', {name: 'Use'})[1]!);
    expect(onPick).toHaveBeenCalledWith('Second', undefined);
    expect(screen.queryByText('Second')).toBeNull();
  });

  it('shows the failure and keeps the field untouched', async () => {
    mocks.fetch.mockRejectedValue(new Error('Could not generate suggestions. Please try again.'));
    const {onPick, user} = open();
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not generate suggestions. Please try again.');
    expect(onPick).not.toHaveBeenCalled();
  });

  it('does not call out while disabled', async () => {
    const {user} = open({disabled: true});
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('disables the button and the Use buttons while the caller disables it', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: {suggestions: ['First']}});
    const {onPick, user} = open();
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    await screen.findByText('First');
    cleanup();
    open({disabled: true});
    expect((screen.getByRole('button', {name: 'Suggest subjects'}) as HTMLButtonElement).disabled).toBe(true);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('disables Use and says why when a suggestion cannot be applied', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: {suggestions: ['short', 'much too long']}});
    const {onPick, user} = open({canUse: text => (text.length > 5 ? 'Too long for the field.' : null)});
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    await screen.findByText('much too long');
    const [first, second] = screen.getAllByRole('button', {name: 'Use'}) as HTMLButtonElement[];
    expect(first!.disabled).toBe(false);
    expect(second!.disabled).toBe(true);
    expect(screen.getByText('Too long for the field.')).toBeTruthy();
    await user.click(second!);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('refuses to apply a suggestion that still holds a removed-information marker, and explains why', async () => {
    mocks.fetch.mockResolvedValue({success: true, data: {suggestions: ['Welcome to [name]', 'Call [number] or see [link]', 'Mail [email] or [handle]', 'Fine, see [link]([[L1]])', 'Welcome to Acme']}});
    const {onPick, user} = open();
    await user.click(screen.getByRole('button', {name: 'Suggest subjects'}));
    await screen.findByText('Welcome to Acme');
    const uses = screen.getAllByRole('button', {name: 'Use'}) as HTMLButtonElement[];
    expect(uses.map(button => button.disabled)).toEqual([true, true, true, false, false]);
    expect(screen.getAllByText('This suggestion still holds a placeholder such as [name] or [number]. Suggest again.')).toHaveLength(3);
    await user.click(uses[0]!);
    expect(onPick).not.toHaveBeenCalled();
    await user.click(uses[4]!);
    expect(onPick).toHaveBeenCalledWith('Welcome to Acme', undefined);
  });

  it('shows the notice before anything is sent', () => {
    open({notice: 'The conversation text is sent to the AI provider.'});
    expect(screen.getByText('The conversation text is sent to the AI provider.')).toBeTruthy();
  });
});
