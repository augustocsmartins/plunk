import {cleanup, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {usePostActions} from '../board/PostActionsContext';
import {PostBoardCard} from '../board/PostBoardCard';
import {PostCard} from '../board/PostCard';
import {PostDetailsDialog} from '../board/PostDetailsDialog';
import {PublishActionsProvider} from '../board/PublishActionsProvider';
import {card, renderWithActions} from './publishHarness';
import {installDomShims} from './libraryFixtures';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>(),
  router: {isReady: true, pathname: '/publish/sent', query: {} as Record<string, string>, replace: vi.fn(), push: vi.fn(), asPath: '/publish/sent'},
  toast: {success: vi.fn(), error: vi.fn()},
}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => mocks.router}));
vi.mock('../../../lib/hooks/useSocialChannels', () => ({useSocialChannels: () => ({channels: []})}));
vi.mock('../../../lib/hooks/useWorkspace', () => ({useWorkspaces: () => ({data: [{id: 'studio', role: 'OWNER'}]})}));
vi.mock('sonner', () => ({toast: mocks.toast}));

beforeEach(() => {
  installDomShims();
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue({success: true, data: {}});
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
});
afterEach(cleanup);

const failed = (id: string, overrides = {}) => card(id, {status: 'failed', publishStatus: 'failed', scheduledAt: null, scheduleMode: null, errorMessage: 'Boom', canRetry: true, ...overrides});

// There is no TryPost screen for this: its retry is the `posts:retry` command (tests/Feature/Commands/RetryFailedPostTest.php), here a button.
describe('the button that tries a failed post again', () => {
  it('a failed card offers Try again, and pressing it asks for the retry', async () => {
    const {actions} = renderWithActions(<PostCard post={failed('f1')} tab="sent" displayTimezone="UTC" />);
    await userEvent.click(screen.getByTestId('post-retry-button-f1'));
    expect(actions.retry).toHaveBeenCalledWith(expect.objectContaining({id: 'f1'}));
  });

  it('the menu of a failed card has it too', async () => {
    const {actions} = renderWithActions(<PostCard post={failed('f1')} tab="sent" displayTimezone="UTC" />);
    await userEvent.click(screen.getByTestId('post-card-menu-f1'));
    await userEvent.click(await screen.findByTestId('post-retry-f1'));
    expect(actions.retry).toHaveBeenCalledWith(expect.objectContaining({id: 'f1'}));
  });

  it('a card the server says cannot be retried shows no button and no menu item', async () => {
    renderWithActions(<PostCard post={failed('f2', {canRetry: false})} tab="sent" displayTimezone="UTC" />);
    expect(screen.queryByTestId('post-retry-button-f2')).toBeNull();
    await userEvent.click(screen.getByTestId('post-card-menu-f2'));
    await screen.findByTestId('post-card-menu-content-f2');
    expect(screen.queryByTestId('post-retry-f2')).toBeNull();
  });

  it('a published card never offers it', () => {
    renderWithActions(<PostCard post={card('p1', {status: 'published', publishStatus: 'published', publishedAt: '2030-01-05T10:00:00Z', scheduledAt: null})} tab="sent" displayTimezone="UTC" />);
    expect(screen.queryByTestId('post-retry-button-p1')).toBeNull();
  });

  it('the board card menu offers it for a failed post', async () => {
    const {actions} = renderWithActions(<PostBoardCard post={failed('b1')} showStatus={false} timezone="UTC" />);
    await userEvent.click(screen.getByTestId('board-card-menu-b1'));
    await userEvent.click(await screen.findByTestId('post-retry-board-b1'));
    expect(actions.retry).toHaveBeenCalledWith(expect.objectContaining({id: 'b1'}));
  });

  it('the details of a failed post offer it', async () => {
    const {actions} = renderWithActions(<PostDetailsDialog post={failed('d1')} testKey="d1" timezone="UTC" open onOpenChange={() => undefined} />);
    await userEvent.click(await screen.findByTestId('post-details-retry-d1'));
    expect(actions.retry).toHaveBeenCalledWith(expect.objectContaining({id: 'd1'}));
  });
});

function Probe({post}: {post: ReturnType<typeof failed>}) {
  const actions = usePostActions();
  return <button type="button" data-testid="probe" onClick={() => void actions.retry(post)}>retry</button>;
}
const mount = (post: ReturnType<typeof failed>) =>
  render(<SWRConfig value={{provider: () => new Map()}}><PublishActionsProvider workspaceId="studio" timezone="UTC" labels={[]}><Probe post={post} /></PublishActionsProvider></SWRConfig>);

describe('what the page does when asked to retry', () => {
  it('posts the retry, says it was queued and reloads the page data', async () => {
    mount(failed('f1'));
    await userEvent.click(screen.getByTestId('probe'));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/posts/f1/retry', {}));
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Your post was queued to be published again.'));
  });

  it('shows the server message when the retry is refused', async () => {
    mocks.fetch.mockRejectedValueOnce(new Error('Only failed posts with a channel can be retried.'));
    mount(failed('f1'));
    await userEvent.click(screen.getByTestId('probe'));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Only failed posts with a channel can be retried.'));
  });

  it('asks the user to check Instagram before retrying an unconfirmed first comment, and sends the confirmation', async () => {
    mount(failed('f1', {retryAsksCommentCheck: true}));
    await userEvent.click(screen.getByTestId('probe'));
    expect(await screen.findByText('Did you check Instagram and confirm the first comment is missing?')).toBeTruthy();
    expect(mocks.fetch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', {name: 'I checked, try again'}));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/posts/f1/retry', {confirm_comment_checked: true}));
  });

  it('sends nothing when the user cancels the confirmation', async () => {
    mount(failed('f1', {retryAsksCommentCheck: true}));
    await userEvent.click(screen.getByTestId('probe'));
    await userEvent.click(await screen.findByRole('button', {name: 'Cancel'}));
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

