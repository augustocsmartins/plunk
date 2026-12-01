import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import ptBR from '../../lib/i18n/locales/pt-BR.json';
import InstagramWorkflowPage from '../../pages/workflows/new-instagram';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  router: {isReady: true, query: {} as Record<string, string>, replace: vi.fn()},
  portuguese: false,
}));

vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('../DashboardLayout', () => ({DashboardLayout: ({children}: {children: ReactNode}) => children}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({
  useActiveWorkspace: () => ({activeWorkspace: {id: 'studio'}}),
}));
vi.mock('../../lib/hooks/useConfig', () => ({
  useConfig: () => ({data: {features: {socialChannels: {enabled: true}}}}),
}));
vi.mock('../../lib/i18n', async importOriginal => {
  const original = await importOriginal<typeof import('../../lib/i18n')>();
  const dictionary = (await import('../../lib/i18n/locales/pt-BR.json')).default as Record<string, string>;
  const t: typeof original.t = (source, vars) =>
    mocks.portuguese ? original.t(dictionary[source] ?? source, vars) : original.t(source, vars);
  return {...original, t};
});

const accountId = '00000000-0000-4000-8000-000000000001';
const channelsPath = '/workspaces/studio/social-channels';
const mediaPath = `${channelsPath}/${accountId}/media`;
const triggerConfig = {
  socialAccountId: accountId,
  sources: ['COMMENT'],
  commentScope: {type: 'ANY'},
  match: {mode: 'WHOLE_WORD', keywords: ['LINK']},
};

function open() {
  render(
    <SWRConfig value={{provider: () => new Map(), fetcher: (path: string) => mocks.fetch('GET', path), shouldRetryOnError: false}}>
      <InstagramWorkflowPage />
    </SWRConfig>,
  );
}

function existingDraft() {
  const steps = [
    {id: 'trigger', type: 'TRIGGER', config: triggerConfig, outgoingTransitions: [{toStepId: 'dm', condition: null}]},
    {id: 'dm', type: 'INSTAGRAM_DM', config: {text: 'Here is the link!'}, outgoingTransitions: []},
  ];
  return {id: 'draft', name: 'Comment LINK', triggerType: 'INSTAGRAM', enabled: true, publishedVersionId: 'v1', triggerConfig, steps};
}

beforeEach(() => {
  mocks.portuguese = false;
  mocks.router.query = {};
  mocks.router.replace.mockReset();
  mocks.router.replace.mockResolvedValue(true);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(async (method, path) => {
    if (method === 'GET' && path === channelsPath) return {data: [
      {id: accountId, platform: 'INSTAGRAM', status: 'CONNECTED', username: 'studio'},
    ]};
    if (method === 'GET' && path === mediaPath) return {data: {data: [{id: '111', caption: 'First post'}], nextCursor: 'next'}};
    if (method === 'GET' && path === mediaPath + '?after=next') return {data: {data: [{id: '222', caption: 'Second Reel'}], nextCursor: null}};
    if (method === 'GET' && path === '/workflows/draft') return existingDraft();
    if (method === 'POST' && path === '/workflows/instagram') return {...existingDraft(), enabled: false, publishedVersionId: null};
    if (method === 'PATCH' && path === '/workflows/draft/instagram') return existingDraft();
    if (method === 'POST' && path === '/workflows/draft/publish') return {id: 'v2'};
    if (method === 'PATCH' && path === '/workflows/draft') return {...existingDraft(), enabled: false};
    if (method === 'POST' && path === '/workflows/draft/duplicate') return {...existingDraft(), id: 'copy', enabled: false, publishedVersionId: null};
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
});

afterEach(cleanup);

describe('Instagram workflow form', () => {
  it('saves the selected Reel, public reply, opening, follow gate, links and follow-up as one graph', async () => {
    open();
    const user = userEvent.setup();
    await screen.findByRole('option', {name: '@studio'});
    await user.selectOptions(screen.getByLabelText('Instagram account'), accountId);
    await user.selectOptions(screen.getByLabelText('Comment scope'), 'POST');
    await user.click(await screen.findByRole('button', {name: 'Load more posts'}));
    await user.selectOptions(screen.getByLabelText('Post or Reel'), await screen.findByRole('option', {name: 'Second Reel'}));
    await user.click(screen.getByLabelText('Direct messages'));
    await user.click(screen.getByLabelText('Story replies'));
    await user.click(screen.getByLabelText('Reply publicly'));
    await user.type(screen.getByLabelText('Public reply 1'), 'Check your DMs');
    await user.click(screen.getByLabelText('Send an opening DM'));
    await user.type(screen.getByLabelText('Opening message'), 'Would you like the link?');
    await user.type(screen.getByLabelText('Opening button label'), 'Send link');
    await user.click(screen.getByLabelText('Require a follow'));
    await user.type(screen.getByLabelText('Follow prompt'), 'Follow us first');
    await user.type(screen.getByLabelText('Follow button label'), 'I followed');
    await user.type(screen.getByLabelText('Link message'), 'Here is the link!');
    await user.click(screen.getByRole('button', {name: 'Add link button'}));
    await user.type(screen.getByLabelText('Link URL 1'), 'https://example.com');
    await user.type(screen.getByLabelText('Link button label 1'), 'Open link');
    await user.click(screen.getByLabelText('Send a follow-up'));
    await user.type(screen.getByLabelText('Follow-up message'), 'Thank you!');
    const preview = within(screen.getByRole('region', {name: 'Message preview'}));
    expect(preview.getByText('Send link')).toBeTruthy();
    expect(preview.getByText('I followed')).toBeTruthy();
    expect(preview.getByText('Open link')).toBeTruthy();

    await user.click(screen.getByRole('button', {name: 'Save draft'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workflows/instagram', expect.objectContaining({
      name: 'Comment LINK',
      triggerConfig: {...triggerConfig, sources: ['COMMENT', 'DM', 'STORY_REPLY'], commentScope: {type: 'POST', mediaId: '222'}},
      steps: [
        expect.objectContaining({type: 'INSTAGRAM_PUBLIC_REPLY'}),
        expect.objectContaining({type: 'INSTAGRAM_DM', config: {text: 'Would you like the link?', button: {label: 'Send link'}}}),
        expect.objectContaining({type: 'WAIT_FOR_EVENT', config: {scope: 'instagram', eventName: 'instagram.postback'}}),
        expect.objectContaining({type: 'INSTAGRAM_FOLLOW_GATE'}),
        expect.objectContaining({type: 'INSTAGRAM_DM', config: {text: 'Here is the link!', links: [{label: 'Open link', url: 'https://example.com'}]}}),
        expect.objectContaining({type: 'DELAY', config: {mode: 'duration', amount: 0, unit: 'minutes'}}),
        expect.objectContaining({type: 'INSTAGRAM_DM', config: {text: 'Thank you!'}}),
      ],
    })));
    expect((await screen.findByRole('link', {name: 'Open in editor'})).getAttribute('href')).toBe('/workflows/draft');
  });

  it.each([['ANY', 'Any post'], ['NEXT_REEL', 'Next Reel']])('saves %s without requesting media', async (scope, label) => {
    open();
    const user = userEvent.setup();
    await screen.findByRole('option', {name: '@studio'});
    await user.selectOptions(screen.getByLabelText('Instagram account'), accountId);
    await user.selectOptions(screen.getByLabelText('Comment scope'), label);
    await user.type(screen.getByLabelText('Link message'), 'Hello!');
    await user.click(screen.getByRole('button', {name: 'Save draft'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workflows/instagram', expect.objectContaining({
      triggerConfig: {...triggerConfig, commentScope: {type: scope}},
    }));
    expect(mocks.fetch).not.toHaveBeenCalledWith('GET', mediaPath);
  });

  it('edits a draft, publishes it, pauses the workflow and duplicates it', async () => {
    mocks.router.query = {id: 'draft'};
    open();
    const user = userEvent.setup();
    const text = await screen.findByLabelText('Link message');
    await user.clear(text);
    await user.type(text, 'An edited message');
    await user.click(screen.getByRole('button', {name: 'Save draft'}));
    expect(mocks.fetch).toHaveBeenCalledWith('PATCH', '/workflows/draft/instagram', expect.objectContaining({
      steps: [expect.objectContaining({config: {text: 'An edited message'}})],
    }));
    await user.click(screen.getByRole('button', {name: 'Publish'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workflows/draft/publish');
    await user.click(screen.getByRole('button', {name: 'Pause workflow'}));
    expect(mocks.fetch).toHaveBeenCalledWith('PATCH', '/workflows/draft', {enabled: false});
    await user.click(screen.getByRole('button', {name: 'Duplicate'}));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workflows/draft/duplicate');
    expect(mocks.router.replace).toHaveBeenCalledWith('/workflows/new-instagram?id=copy');
  });

  it('renders Portuguese instructions and validation feedback', async () => {
    mocks.portuguese = true;
    open();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', {name: ptBR['Save draft']}));
    expect(screen.getByRole('heading', {name: ptBR['Comment LINK']})).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(ptBR['Select an Instagram account.']);
  });
});
