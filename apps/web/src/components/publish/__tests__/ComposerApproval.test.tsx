import {fireEvent, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {ig1, renderComposer, setupDom} from './composerFixtures';

vi.mock('../../../lib/network', () => ({network: {fetch: vi.fn()}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const edit = (overrides: Record<string, unknown> = {}) => ({
  id: 'p1',
  content: 'Hello',
  media: [],
  scheduled_at: null as string | null,
  status: 'pending_approval',
  schedule_mode: 'queue' as 'queue' | 'custom',
  queue_position: null as 'next' | 'top' | null,
  social_account_id: ig1.id,
  meta: {},
  label_ids: [],
  ...overrides,
});

// Ported from TryPost: tests/Browser/ComposerApprovalTest.php.
describe('composer approval', () => {
  it('a requester never sees publish now and requests approval for the queue', async () => {
    const {user} = renderComposer({canPublishDirectly: false, initialAccountIds: [ig1.id]});
    fireEvent.change(document.querySelector('[data-testid="composer-base-content"],[data-testid^="composer-caption-"]') as HTMLTextAreaElement, {target: {value: 'Needs a look'}});
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    expect(screen.queryByTestId('composer-schedule-row-now')).toBeNull();
    expect(screen.getByTestId('composer-schedule-row-next')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('composer-submit').textContent).toContain('Request approval');
    expect(screen.getByTestId('composer-submit').getAttribute('data-schedule-mode')).toBe('next');
    // Saving a draft stays available: only scheduling and publishing wait for approval.
    expect(screen.getByTestId('composer-save-draft').textContent).toBe('Save draft');
  });

  it('editing a pending queue request starts on its stored position', () => {
    const top = renderComposer({canPublishDirectly: false, initialPost: edit({queue_position: 'top'}) as never, postId: 'p1'});
    expect(screen.getByTestId('composer-submit').getAttribute('data-schedule-mode')).toBe('top');
    top.unmount();
    renderComposer({canPublishDirectly: false, initialPost: edit({queue_position: 'next'}) as never, postId: 'p1'});
    expect(screen.getByTestId('composer-submit').getAttribute('data-schedule-mode')).toBe('next');
  });

  it('owners and admins keep publish now and their default action', async () => {
    const {user} = renderComposer({canPublishDirectly: true, initialAccountIds: [ig1.id]});
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    expect(screen.getByTestId('composer-schedule-row-now')).toBeTruthy();
    expect(screen.getByTestId('composer-schedule-row-custom')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('composer-submit').textContent).not.toContain('Request approval');
    expect(screen.getByTestId('composer-submit').getAttribute('data-schedule-mode')).toBe('next');
  });

  it('editing a pending custom time request starts on custom with its date', () => {
    renderComposer({canPublishDirectly: false, initialPost: edit({schedule_mode: 'custom', scheduled_at: '2030-02-03T15:00:00.000Z'}) as never, postId: 'p1'});
    expect(screen.getByTestId('composer-submit').getAttribute('data-schedule-mode')).toBe('custom');
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toMatch(/Feb 3/);
  });
});
