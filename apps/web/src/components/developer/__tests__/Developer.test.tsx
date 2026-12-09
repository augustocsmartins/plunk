/** The Developer tab (API keys and webhooks, TryPost `ApiKeyCreateDialogTest`, `ApiKeyDeleteTest`, `WebhookCreateDialogTest`, `WebhookDeleteTest`, `WebhookShowTest`) and the notification inbox (decision D6). */
import type {ApiKeyDto, InAppNotificationDto, WebhookDto, WebhookLogDto} from '@plunk/types';
import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {NotificationsMenu} from '../../NotificationsMenu';
import {DeveloperSettings} from '../DeveloperSettings';

// Radix measures the checkboxes; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const key = (overrides: Partial<ApiKeyDto> = {}): ApiKeyDto => ({id: 'k1', name: 'ci', prefix: 'ak_abcde', status: 'active', last_used_at: null, expires_at: null, created_at: '2030-01-01T00:00:00Z', ...overrides});
const hook = (overrides: Partial<WebhookDto> = {}): WebhookDto => ({id: 'w1', endpoint: 'https://hooks.example.com/in', events: ['post.published'], status: 'enabled', last_sent_at: null, paused_at: null, consecutive_failures: 0, created_at: '2030-01-01T00:00:00Z', updated_at: '2030-01-01T00:00:00Z', ...overrides});
const log = (overrides: Partial<WebhookLogDto> = {}): WebhookLogDto => ({id: 'l1', event_type: 'post.published', payload: {}, response_status: 200, response_body: 'ok', delivered_at: '2030-01-01T00:00:00Z', failed_at: null, attempts: 1, created_at: '2030-01-01T00:00:00Z', ...overrides});
const notice = (overrides: Partial<InAppNotificationDto> = {}): InAppNotificationDto => ({id: 'n1', type: 'post_failed', title: 'Your post failed to publish', body: 'Token expired', url: '/publish/sent?post=1', workspace_id: 'ws', read_at: null, created_at: '2030-01-01T00:00:00Z', ...overrides});

const called = (method: string, path: string) => mocks.fetch.mock.calls.some(call => call[0] === method && call[1] === path);

let state: {keys: ApiKeyDto[]; hooks: WebhookDto[]; logs: WebhookLogDto[]; notices: InAppNotificationDto[]; unread: number};

function wrapper({children}: {children: ReactNode}) {
  return <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false, dedupingInterval: 0}}>{children}</SWRConfig>;
}

beforeEach(() => {
  state = {keys: [key()], hooks: [hook()], logs: [log()], notices: [notice()], unread: 1};
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path, body) => {
    if (method === 'GET' && path === '/api-keys') return {success: true, data: state.keys, nextCursor: null};
    if (method === 'POST' && path === '/api-keys') return {success: true, data: {...key({id: 'k2', name: (body as {name: string}).name}), token: 'ak_PLAINTEXT'}};
    if (method === 'POST' && path.endsWith('/regenerate')) return {success: true, data: {...key(), token: 'ak_REGENERATED'}};
    if (method === 'DELETE') return {};
    if (method === 'GET' && path === '/social/webhooks') return {success: true, data: state.hooks, nextCursor: null};
    if (method === 'GET' && path === '/social/webhooks/w1') return {success: true, data: {...hook(), signing_secret: 'whsec_SECRET'}};
    if (method === 'POST' && path === '/social/webhooks') return {success: true, data: {...hook({id: 'w2'}), signing_secret: 'whsec_NEW'}};
    if (method === 'POST' && path.endsWith('/rotate-secret')) return {success: true, data: {...hook(), signing_secret: 'whsec_ROTATED'}};
    if (method === 'GET' && path.startsWith('/social/webhooks/w1/logs')) return {success: true, data: state.logs, nextCursor: null};
    if (method === 'GET' && path.startsWith('/users/@me/notifications/unread-count')) return {success: true, data: {count: state.unread}};
    if (method === 'GET' && path.startsWith('/users/@me/notifications')) return {success: true, data: state.notices, nextCursor: null};
    return {success: true, data: {}};
  });
});
afterEach(cleanup);

describe('API keys', () => {
  it('lists the keys with status, prefix and no key text', async () => {
    state.keys = [key(), key({id: 'k3', name: 'old', status: 'expired', expires_at: '2020-01-01T00:00:00Z'})];
    render(<DeveloperSettings canManage />, {wrapper});
    const row = await screen.findByTestId('api-key-k1');
    expect(within(row).getByText('ci')).toBeTruthy();
    expect(row.textContent).toContain('ak_abcde');
    expect(screen.getByTestId('api-key-k3').textContent).toMatch(/Expirada|Expired/);
  });

  it('creates a key and shows its text once', async () => {
    const user = userEvent.setup();
    render(<DeveloperSettings canManage />, {wrapper});
    await user.click(await screen.findByTestId('create-api-key'));
    await user.type(await screen.findByLabelText(/Nome|Name/), 'zapier');
    await user.click(screen.getByRole('button', {name: /Criar chave|Create key/}));
    expect((await screen.findByTestId('api-key-token')).textContent).toBe('ak_PLAINTEXT');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/api-keys', {name: 'zapier'});
    await user.click(screen.getByRole('button', {name: /Concluído|Done|Pronto/}));
    await waitFor(() => expect(screen.queryByTestId('api-key-token')).toBeNull());
  });

  it('revokes after a confirmation and regenerates showing the new text', async () => {
    const user = userEvent.setup();
    render(<DeveloperSettings canManage />, {wrapper});
    await user.click(await screen.findByTestId('revoke-k1'));
    await user.click(await screen.findByRole('button', {name: /^(Revogar|Revoke)$/}));
    await waitFor(() => expect(called('DELETE', '/api-keys/k1')).toBe(true));
    await user.click(await screen.findByTestId('regenerate-k1'));
    await user.click(await screen.findByRole('button', {name: /^(Gerar de novo|Regenerar|Regenerate)$/}));
    expect((await screen.findByTestId('api-key-token')).textContent).toBe('ak_REGENERATED');
  });

  it('tells a member that only admins manage keys', () => {
    render(<DeveloperSettings canManage={false} />, {wrapper});
    expect(screen.getByTestId('developer-members-only')).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe('webhooks', () => {
  it('lists with the status and the failures in a row, and shows an empty state', async () => {
    state.hooks = [hook({status: 'paused', consecutive_failures: 5})];
    render(<DeveloperSettings canManage />, {wrapper});
    const row = await screen.findByTestId('webhook-w1');
    expect(row.textContent).toContain('hooks.example.com');
    expect(row.textContent).toMatch(/Pausado|Paused/);
    expect(row.textContent).toMatch(/5/);
    cleanup();
    state.hooks = [];
    render(<DeveloperSettings canManage />, {wrapper});
    expect(await screen.findByTestId('webhooks-empty')).toBeTruthy();
  });

  it('creates with the chosen events and shows the signing secret', async () => {
    const user = userEvent.setup();
    render(<DeveloperSettings canManage />, {wrapper});
    await user.click(await screen.findByTestId('create-webhook'));
    const form = await screen.findByTestId('webhook-form');
    const submit = within(form).getAllByRole('button').find(button => /Criar webhook|Create webhook/.test(button.textContent ?? ''))!;
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(form).getByLabelText(/URL do endereço|Endpoint URL/), 'https://new.example.com/h');
    await user.click(within(form).getByTestId('event-post.failed'));
    await user.click(within(form).getByTestId('event-post.published'));
    await user.click(submit);
    expect((await screen.findByTestId('webhook-secret-value')).textContent).toBe('whsec_NEW');
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/social/webhooks', {endpoint: 'https://new.example.com/h', events: ['post.failed', 'post.published']});
  });

  it('disables, tests, reveals and rotates', async () => {
    const user = userEvent.setup();
    render(<DeveloperSettings canManage />, {wrapper});
    await user.click(await screen.findByTestId('toggle-w1'));
    expect(mocks.fetch).toHaveBeenCalledWith('PUT', '/social/webhooks/w1', {status: 'disabled'});
    await user.click(screen.getByTestId('test-w1'));
    expect((await screen.findByTestId('webhook-notice')).textContent).toMatch(/Evento de teste enviado|Test event sent/);
    await user.click(screen.getByTestId('secret-w1'));
    expect((await screen.findByTestId('webhook-secret-value')).textContent).toBe('whsec_SECRET');
    await user.click(screen.getByRole('button', {name: /Girar segredo de assinatura|Rotate signing secret/}));
    await user.click(await screen.findByRole('button', {name: /^(Girar segredo|Rotate secret)$/}));
    await waitFor(() => expect(screen.getByTestId('webhook-secret-value').textContent).toBe('whsec_ROTATED'));
  });

  it('shows the deliveries and replays one', async () => {
    const user = userEvent.setup();
    render(<DeveloperSettings canManage />, {wrapper});
    await user.click(await screen.findByTestId('logs-w1'));
    expect((await screen.findByTestId('log-l1')).textContent).toContain('post.published');
    await user.click(screen.getByTestId('replay-l1'));
    expect(called('POST', '/social/webhooks/w1/logs/l1/replay')).toBe(true);
  });

  it('deletes after a confirmation', async () => {
    const user = userEvent.setup();
    render(<DeveloperSettings canManage />, {wrapper});
    await user.click(await screen.findByTestId('delete-w1'));
    await user.click(await screen.findByRole('button', {name: /^(Excluir webhook|Delete webhook)$/}));
    await waitFor(() => expect(called('DELETE', '/social/webhooks/w1')).toBe(true));
  });
});

describe('the notification inbox', () => {
  it('counts unread notices, lists them and marks one read when it is opened', async () => {
    const user = userEvent.setup();
    render(<NotificationsMenu />, {wrapper});
    expect((await screen.findByTestId('notifications-count')).textContent).toBe('1');
    await user.click(screen.getByTestId('notifications-trigger'));
    const item = await screen.findByTestId('notification-n1');
    expect(item.textContent).toContain('Your post failed to publish');
    item.querySelector('a')!.addEventListener('click', event => event.preventDefault());
    await user.click(within(item).getByRole('link'));
    expect(called('POST', '/users/@me/notifications/n1/read')).toBe(true);
  });

  it('marks everything as read and has no count when there is nothing unread', async () => {
    const user = userEvent.setup();
    render(<NotificationsMenu />, {wrapper});
    await user.click(await screen.findByTestId('notifications-trigger'));
    await user.click(await screen.findByTestId('notifications-read-all'));
    expect(called('POST', '/users/@me/notifications/read-all')).toBe(true);
    cleanup();
    state.unread = 0;
    state.notices = [];
    render(<NotificationsMenu />, {wrapper});
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(screen.queryByTestId('notifications-count')).toBeNull();
    await userEvent.setup().click(screen.getByTestId('notifications-trigger'));
    expect(await screen.findByText(/Nenhuma notificação ainda|No notifications yet/)).toBeTruthy();
  });
});
