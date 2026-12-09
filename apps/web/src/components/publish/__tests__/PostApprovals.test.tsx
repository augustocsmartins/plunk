import {cleanup, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {needsNewTime} from '../../../lib/publish/approvals';
import {PostCard} from '../board/PostCard';
import {installDomShims} from './libraryFixtures';
import {card, channel, makeActions, renderWithActions} from './publishHarness';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({pathname: '/publish/drafts', query: {}, asPath: '/publish/drafts', push: vi.fn(), replace: vi.fn()})}));

beforeEach(() => installDomShims());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const pending = (id: string, overrides = {}) =>
  card(id, {status: 'pending_approval', scheduleMode: 'queue', scheduledAt: null, calendarAt: null, approvalQueuePosition: 'next', approvalRequester: {id: 'u2', email: 'ana@example.com'}, socialAccount: {...channel, timezone: 'America/Sao_Paulo'}, ...overrides});

// Ported from TryPost: tests/Browser/PostApprovalsTest.php.
describe('post approvals', () => {
  it('an approver adds a queue request to the queue and rejects another', async () => {
    const actions = makeActions({canApprove: true, approve: vi.fn(async () => undefined), reject: vi.fn(async () => undefined)});
    renderWithActions(<><PostCard post={pending('a')} tab="approvals" displayTimezone="UTC" /><PostCard post={pending('b')} tab="approvals" displayTimezone="UTC" /></>, actions);
    await userEvent.click(screen.getByTestId('post-approve-a'));
    expect(actions.approve).toHaveBeenCalledWith(expect.objectContaining({id: 'a'}));
    await userEvent.click(screen.getByTestId('post-reject-b'));
    expect(actions.reject).toHaveBeenCalledWith(expect.objectContaining({id: 'b'}));
    expect(screen.queryByTestId('post-revert-a')).toBeNull();
  });

  it('a request whose time has passed asks for a new time or publish now', async () => {
    const late = pending('late', {scheduleMode: 'custom', scheduledAt: '2020-01-01T10:00:00Z', approvalQueuePosition: null});
    expect(needsNewTime(late)).toBe(true);
    const actions = makeActions({canApprove: true, approve: vi.fn(async () => undefined)});
    renderWithActions(<PostCard post={late} tab="approvals" displayTimezone="UTC" />, actions);
    expect(screen.getByTestId('post-approve-late').textContent).toContain('Schedule');
    await userEvent.click(screen.getByTestId('post-approve-late'));
    expect(actions.approve).not.toHaveBeenCalled();
    expect(await screen.findByTestId('approval-time-dialog-late')).toBeTruthy();
    await userEvent.click(screen.getByTestId('approval-publish-now-late'));
    expect(actions.approve).toHaveBeenCalledWith(expect.objectContaining({id: 'late'}), {publish_now: true});
  });

  it('a requester sees only the revert action and can revert the request', async () => {
    const actions = makeActions({canApprove: false, canPublishDirectly: false});
    renderWithActions(<PostCard post={pending('mine')} tab="approvals" displayTimezone="UTC" />, actions);
    expect(screen.queryByTestId('post-approve-mine')).toBeNull();
    expect(screen.queryByTestId('post-reject-mine')).toBeNull();
    await userEvent.click(screen.getByTestId('post-revert-mine'));
    expect(actions.schedule).toHaveBeenCalledWith(expect.objectContaining({id: 'mine'}), 'draft');
  });

  it('a requester adding a draft to the queue is told it awaits approval', async () => {
    const {toast} = await import('sonner');
    const {PublishActionsProvider} = await import('../board/PublishActionsProvider');
    const {network} = await import('../../../lib/network');
    const {SWRConfig} = await import('swr');
    const {render} = await import('@testing-library/react');
    const {usePostActions} = await import('../board/PostActionsContext');
    vi.mocked(network.fetch).mockResolvedValue({success: true, data: {post: pending('d'), action: 'pending_approval', notice: 'queue_added'}});
    function Probe() {
      const actions = usePostActions();
      return <button type="button" data-testid="queue" onClick={() => void actions.schedule(pending('d'), 'queue_next')} />;
    }
    render(<SWRConfig value={{provider: () => new Map(), fetcher: async () => ({data: []})}}><PublishActionsProvider workspaceId="studio" timezone="UTC" labels={[]}><Probe /></PublishActionsProvider></SWRConfig>);
    await userEvent.click(screen.getByTestId('queue'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Approval requested'));
  });

  it('a new time for a late request is typed in the channel zone', async () => {
    const late = pending('zone', {scheduleMode: 'custom', scheduledAt: '2020-01-01T10:00:00Z', approvalQueuePosition: null});
    const actions = makeActions({canApprove: true, approve: vi.fn(async () => undefined)});
    renderWithActions(<PostCard post={late} tab="approvals" displayTimezone="UTC" />, actions);
    await userEvent.click(screen.getByTestId('post-approve-zone'));
    expect(screen.getByTestId('approval-time-zone-zone').textContent).toBe('America/Sao Paulo');
    const input = screen.getByTestId('approval-time-input-zone') as HTMLInputElement;
    await userEvent.clear(input);
    await userEvent.type(input, '2030-05-04T09:30');
    await userEvent.click(screen.getByTestId('approval-schedule-zone'));
    // 09:30 in Sao Paulo (-03:00) is 12:30 UTC.
    expect(actions.approve).toHaveBeenCalledWith(expect.objectContaining({id: 'zone'}), {scheduled_at: '2030-05-04T12:30:00.000Z'});
  });

  it('a request for the top of the queue says so where the time goes', () => {
    renderWithActions(<><PostCard post={pending('top', {approvalQueuePosition: 'top'})} tab="approvals" displayTimezone="UTC" /><PostCard post={pending('next')} tab="approvals" displayTimezone="UTC" /></>);
    expect(screen.getByTestId('post-approval-requested-top').textContent).toContain('Top of the queue');
    expect(screen.getByTestId('post-approval-requested-next').textContent).toContain('Next in the queue');
  });
});
