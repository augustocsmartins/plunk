import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import Inbox from '../../pages/inbox';
import {SocialChannelsSettings} from '../SocialChannelsSettings';

const mocks = vi.hoisted(() => ({workspace: 'studio', fetch: vi.fn()}));
vi.mock('../DashboardLayout', () => ({DashboardLayout: ({children}: {children: ReactNode}) => children}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('next/router', () => ({useRouter: () => ({isReady: false, query: {}})}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {socialChannels: {enabled: true}}}})}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({
  useActiveWorkspace: () => ({activeWorkspace: {id: mocks.workspace}}),
}));

const channels = '/workspaces/studio/social-channels';
const inbox = `${channels}/instagram/inbox`;
const contact = {id: '123', username: 'visitor'};
const thread = {id: 'thread', contact, messages: [], sendsToReview: [], windowOpen: true};
const conversations = [
  {id: 'thread', contact, detailsUnavailable: false, updatedTime: null, lastMessage: null},
  {id: 'missing', contact: null, detailsUnavailable: true, updatedTime: null, lastMessage: null},
];

beforeEach(() => {
  mocks.workspace = 'studio';
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path) => {
    if (path === channels) return {data: [{id: 'instagram', username: 'studio', platform: 'INSTAGRAM', status: 'CONNECTED', automation: {mode: 'ACTIVE'}}]};
    if (path === '/workspaces/other/social-channels') return {data: []};
    if (path === inbox) return {data: {conversations, nextCursor: null}};
    if (path === `${inbox}/thread`) return {data: thread};
    if (method === 'POST') return {data: {status: 'UNCERTAIN'}};
    throw new Error(`Unexpected ${method} ${path}`);
  });
});
afterEach(cleanup);

function open() {
  const provider = () => new Map();
  const view = () => <SWRConfig value={{provider, fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}><Inbox /></SWRConfig>;
  const result = render(view());
  return {user: userEvent.setup(), rerender: () => result.rerender(view())};
}

describe('Instagram inbox', () => {
  it('opens incomplete conversations and clears workspace-scoped data immediately on switch', async () => {
    const {user, rerender} = open();
    await user.selectOptions(await screen.findByLabelText('Instagram account'), 'instagram');
    await user.click(await screen.findByRole('button', {name: 'Conversation details unavailable'}));
    expect(screen.queryByLabelText('Reply on Instagram')).toBeNull();
    mocks.workspace = 'other';
    rerender();
    expect(screen.queryByRole('button', {name: '@visitor'})).toBeNull();
    expect(await screen.findByText('No active Instagram accounts')).toBeTruthy();
  });

  it('sends with Enter, adds a line with Shift+Enter and never resubmits an uncertain send', async () => {
    const {user} = open();
    await user.selectOptions(await screen.findByLabelText('Instagram account'), 'instagram');
    await user.click(await screen.findByRole('button', {name: '@visitor'}));
    const input = await screen.findByLabelText('Reply on Instagram');
    await user.type(input, 'First{Shift>}{Enter}{/Shift}Second{Enter}');
    expect(await screen.findByText('Delivery could not be confirmed.')).toBeTruthy();
    expect(mocks.fetch.mock.calls.filter(([method]) => method === 'POST')).toEqual([
      ['POST', `${inbox}/thread/messages`, {text: 'First\nSecond'}, {'Idempotency-Key': expect.any(String)}],
    ]);
  });

  it('keeps the draft after a confirmed refusal', async () => {
    const original = mocks.fetch.getMockImplementation()!;
    mocks.fetch.mockImplementation((method, path) => method === 'POST'
      ? Promise.reject(Object.assign(new Error('Refused'), {status: 409, reason: 'THREAD_REFUSED'}))
      : original(method, path));
    const {user} = open();
    await user.selectOptions(await screen.findByLabelText('Instagram account'), 'instagram');
    await user.click(await screen.findByRole('button', {name: '@visitor'}));
    await user.type(await screen.findByLabelText('Reply on Instagram'), 'Keep this{Enter}');
    await waitFor(() => expect((screen.getByLabelText('Reply on Instagram') as HTMLTextAreaElement).value).toBe('Keep this'));
    expect(await screen.findByText('Instagram refused the reply.')).toBeTruthy();
  });
});

describe('Instagram workspace selection', () => {
  it('activates the selected account through the workspace-scoped setting', async () => {
    let mode = 'OFF';
    mocks.fetch.mockImplementation(async (method, path, body) => {
      if (method === 'PUT' && path === channels + '/instagram/automation') {
        mode = body.mode;
        return {success: true};
      }
      if (method === 'GET' && path === channels) return {data: [{
        id: 'instagram', username: 'studio', platform: 'INSTAGRAM', status: 'CONNECTED',
        capabilities: {webhooks: true}, automation: {mode, available: true, draining: false},
      }]};
      throw new Error('Unexpected request');
    });

    render(<SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path)}}>
      <SocialChannelsSettings workspaceId="studio" canManage />
    </SWRConfig>);
    const select = await screen.findByRole<HTMLSelectElement>('combobox', {name: 'Instagram automation'});
    expect(select.value).toBe('OFF');
    await userEvent.setup().selectOptions(select, 'ACTIVE');
    await waitFor(() => expect(select.value).toBe('ACTIVE'));
    expect(mocks.fetch).toHaveBeenCalledWith('PUT', channels + '/instagram/automation', {mode: 'ACTIVE'});
  });
});
