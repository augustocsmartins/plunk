import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactNode} from 'react';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import CampaignDetails from '../../pages/campaigns/[id]';
import CreateCampaign from '../../pages/campaigns/create';
import TemplateDetails from '../../pages/templates/[id]';
import CreateTemplate from '../../pages/templates/create';

const mocks = vi.hoisted(() => ({fetch: vi.fn(), ai: true, query: {} as Record<string, string>}));
vi.mock('next/router', () => ({useRouter: () => ({query: mocks.query, isReady: true, push: vi.fn(), replace: vi.fn(), back: vi.fn(), events: {on: vi.fn(), off: vi.fn()}})}));
vi.mock('next-seo', () => ({NextSeo: () => null}));
vi.mock('../DashboardLayout', () => ({DashboardLayout: ({children}: {children: ReactNode}) => children}));
vi.mock('../EmailEditor', () => ({EmailEditor: ({value, onChange}: {value: string; onChange: (value: string) => void}) => <textarea aria-label="Body" value={value} onChange={event => onChange(event.target.value)} />}));
vi.mock('../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('../../lib/contexts/ActiveWorkspaceProvider', () => ({useActiveWorkspace: () => ({activeWorkspace: {id: 'studio', name: 'Studio'}})}));
vi.mock('../../lib/hooks/useConfig', () => ({useConfig: () => ({data: {features: {ai: {enabled: mocks.ai}, email: {trackingToggleEnabled: false}}}})}));

const template = {id: 't1', workspaceId: 'studio', name: 'Welcome', subject: 'Hello', body: '<p>Old body</p>', from: 'a@example.com', fromName: '', replyTo: '', type: 'MARKETING', tracking: null, createdAt: '2026-01-01', updatedAt: '2026-01-01'};
const campaign = {...template, id: 'c1', status: 'DRAFT', audienceType: 'ALL', segmentId: null, totalRecipients: 0, sentCount: 0, deliveredCount: 0, openedCount: 0, clickedCount: 0, bouncedCount: 0, scheduledFor: null};

const PAGES = [
  ['create campaign', CreateCampaign, {}, null],
  ['create template', CreateTemplate, {}, null],
  ['edit campaign', CampaignDetails, {id: 'c1'}, campaign],
  ['edit template', TemplateDetails, {id: 't1'}, template],
] as const;

beforeEach(() => {
  mocks.ai = true;
  mocks.fetch.mockReset();
});
afterEach(cleanup);

function open(Page: () => ReactNode, query: Record<string, string>, loaded: object | null) {
  mocks.query = query;
  const fetcher = async (path: string) => {
    if (loaded && path === '/campaigns/c1') return {data: loaded};
    if (loaded && path === '/templates/t1') return loaded;
    return /segments|domains/.test(path) ? [] : {data: []};
  };
  render(<SWRConfig value={{provider: () => new Map(), fetcher, shouldRetryOnError: false}}><Page /></SWRConfig>);
  return userEvent.setup();
}
const subject = () => (screen.getByLabelText(/Subject|Email Subject/) as HTMLInputElement).value;
const body = () => (screen.getByLabelText('Body') as HTMLTextAreaElement).value;

// Written from scratch (stage 6, H1): subject, body and variations reach the create and edit pages of campaigns and templates.
describe.each(PAGES)('%s', (_name, Page, query, loaded) => {
  const ready = async (initialName = 'Spring sale') => {
    const user = open(Page as () => ReactNode, query, loaded);
    await screen.findByLabelText('Body');
    if (!loaded) await user.type(screen.getAllByRole('textbox').find(node => (node as HTMLInputElement).id === 'name')!, initialName);
    return user;
  };
  const name = loaded ? (loaded as {name: string}).name : 'Spring sale';

  it('has no AI actions without a key', async () => {
    mocks.ai = false;
    open(Page as () => ReactNode, query, loaded);
    await screen.findByLabelText('Body');
    expect(screen.queryByRole('button', {name: 'Suggest subjects'})).toBeNull();
  });

  it('suggests subjects and applies the picked one', async () => {
    const user = await ready();
    mocks.fetch.mockResolvedValueOnce({success: true, data: {suggestions: ['First subject', 'Second subject']}});
    await user.click(await screen.findByRole('button', {name: 'Suggest subjects'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/ai/email', {task: 'subject', brief: name, locale: 'en'}));
    await user.click((await screen.findAllByRole('button', {name: 'Use'}))[1]!);
    expect(subject()).toBe('Second subject');
  });

  it('drafts a body and offers variations of the written one', async () => {
    const user = await ready();
    mocks.fetch.mockResolvedValueOnce({success: true, data: {suggestions: ['Drafted text']}});
    await user.click(await screen.findByRole('button', {name: 'Draft body'}));
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    expect(body()).toContain('<p>Drafted text</p>');
    mocks.fetch.mockResolvedValueOnce({success: true, data: {suggestions: ['Rewritten text']}});
    await user.click(screen.getByRole('button', {name: 'Suggest body variations'}));
    await user.click(await screen.findByRole('button', {name: 'Use'}));
    expect(body()).toBe('<p>Rewritten text</p>');
    expect(mocks.fetch.mock.calls.filter(([method]) => method === 'POST').map(([, , payload]) => (payload as {task: string}).task)).toEqual(['body', 'variations']);
  });
});
