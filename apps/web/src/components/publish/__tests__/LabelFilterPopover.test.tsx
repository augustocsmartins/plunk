import type {PostCardLabel} from '@plunk/types';
import {cleanup, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useState} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {LabelFilterPopover} from '../LabelFilterPopover';
import {installDomShims, label, libraryServer, swrWrapper} from './libraryFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));

const onCreated = vi.fn();

/** The host page: owns the selection, as the Publish page keeps it in the address. */
function Host({labels}: {labels: PostCardLabel[]}) {
  const [ids, setIds] = useState<string[]>([]);
  const [untagged, setUntagged] = useState(false);
  return <LabelFilterPopover workspaceId="studio" labels={labels} selectedIds={ids} onSelectedIdsChange={setIds} untagged={untagged} onUntaggedChange={setUntagged} onCreated={onCreated} />;
}

const open = async (user: ReturnType<typeof userEvent.setup>) => user.click(await screen.findByTestId('posts-label-filter'));
let server: ReturnType<typeof libraryServer>;

beforeEach(() => {
  installDomShims();
  onCreated.mockReset();
  server = libraryServer('labels', []);
  mocks.fetch.mockReset();
  mocks.fetch.mockImplementation(server.handler);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Ported from TryPost: tests/Browser/LabelFilterPopoverTest.php.
describe('label filter popover', () => {
  it('the label filter offers untagged, clears the selection and links to the labels page', async () => {
    const user = userEvent.setup();
    const campaign = label('l1', 'Campaign');
    render(<Host labels={[campaign]} />, {wrapper: swrWrapper(async () => ({}))});
    await open(user);
    await screen.findByTestId('posts-label-untagged');
    expect(screen.getByTestId('posts-label-settings').getAttribute('href')).toBe('/settings?tab=labels');
    expect(screen.getByTestId('posts-label-clear')).toBeTruthy();
    await user.click(screen.getByTestId('posts-label-untagged-checkbox'));
    expect(screen.getByTestId('posts-label-count').textContent).toBe('1');
    await user.click(screen.getByTestId(`posts-label-checkbox-${campaign.id}`));
    expect(screen.getByTestId('posts-label-count').textContent).toBe('2');
    await user.click(screen.getByTestId('posts-label-clear'));
    expect(screen.queryByTestId('posts-label-count')).toBeNull();
    expect(screen.getByTestId(`posts-label-checkbox-${campaign.id}`).getAttribute('data-state')).toBe('unchecked');
    expect(screen.getByTestId('posts-label-untagged-checkbox').getAttribute('data-state')).toBe('unchecked');
  });

  it('the label filter offers to create a label when the workspace has none', async () => {
    const user = userEvent.setup();
    render(<Host labels={[]} />, {wrapper: swrWrapper(async () => ({}))});
    await open(user);
    const empty = await screen.findByTestId('posts-label-empty');
    expect(empty.textContent).toContain('No labels found.');
    expect(screen.queryByTestId('posts-label-untagged')).toBeNull();
    expect(screen.queryByTestId('posts-label-settings')).toBeNull();
    expect(screen.queryByTestId('posts-label-create')).toBeNull();
    await user.click(screen.getByTestId('posts-label-empty-create'));
    // The swatch sits beside the hex field in the compact form (their sizes are checked by eye: jsdom has no layout).
    const form = (await screen.findByTestId('posts-label-new-name')).closest('form')!;
    const swatch = within(form).getByTestId('hex-color-swatch');
    expect(swatch.parentElement!.querySelector('input')).toBeTruthy();
    await user.type(screen.getByTestId('posts-label-new-name'), 'Launch');
    await user.click(screen.getByTestId('submit-posts-label-new'));
    await waitFor(() => expect(server.state.rows.map(row => row.name)).toEqual(['Launch']));
    expect(mocks.fetch).toHaveBeenCalledWith('POST', '/workspaces/studio/labels', {name: 'Launch', color: '#7c3aed'});
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({name: 'Launch', color: '#7c3aed'}));
  });

  it('the label filter search ignores accents and hides untagged when it does not match', async () => {
    const user = userEvent.setup();
    const promo = label('l1', 'Promoção');
    const launch = label('l2', 'Launch');
    render(<Host labels={[promo, launch]} />, {wrapper: swrWrapper(async () => ({}))});
    await open(user);
    await screen.findByTestId('posts-label-untagged');
    await user.type(screen.getByTestId('posts-label-search'), 'promocao');
    expect(screen.getByTestId(`posts-label-option-${promo.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`posts-label-option-${launch.id}`)).toBeNull();
    expect(screen.queryByTestId('posts-label-untagged')).toBeNull();
    await user.clear(screen.getByTestId('posts-label-search'));
    expect(screen.getByTestId('posts-label-untagged')).toBeTruthy();
    expect(screen.getByTestId(`posts-label-option-${launch.id}`)).toBeTruthy();
  });

  it('each label in the filter shows as a chip in its own color', async () => {
    const user = userEvent.setup();
    const green = label('l1', 'Green', '#16a34a');
    const gray = label('l2', 'Gray', '#d1d5db');
    render(<Host labels={[green, gray]} />, {wrapper: swrWrapper(async () => ({}))});
    await open(user);
    const chip = async (id: string) => {
      const style = getComputedStyle(await screen.findByTestId(`posts-label-chip-${id}`));
      return [style.backgroundColor, style.color];
    };
    expect(await chip(green.id)).toEqual(['rgb(22, 163, 74)', 'rgb(255, 255, 255)']);
    expect(await chip(gray.id)).toEqual(['rgb(209, 213, 219)', 'rgb(10, 10, 10)']);
    expect(screen.getByTestId(`posts-label-chip-${green.id}`).textContent).toBe('Green');
  });
});
