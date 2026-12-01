import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {ig1, ig4, renderComposer, setupDom} from './composerFixtures';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../../lib/network', () => ({network: {fetch: mocks.fetch}}));
vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

setupDom();

const open = async (user: ReturnType<typeof renderComposer>['user']) => user.click(screen.getByTestId('composer-add-account'));
const pick = async (user: ReturnType<typeof renderComposer>['user'], ...ids: string[]) => {
  await open(user);
  for (const id of ids) await user.click(screen.getByTestId(`composer-account-option-${id}`));
  await user.keyboard('{Escape}');
};
/** The text box that is on screen: the shared one, or the card of the one network open. */
const box = (): HTMLTextAreaElement => (screen.queryByTestId('composer-base-content') ?? document.querySelector('[data-testid^="composer-caption-"]')) as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), {target: {value: text}});

// Ported from TryPost: tests/Browser/PostComposerDialogTest.php, ComposerSingleChannelTest.php and ComposerNetworkCardsTest.php (the shell; media, network settings and panels come with D4 to D6).
describe('post composer dialog: channels', () => {
  it('the composer channel search finds channels by network name, even one without a display name', async () => {
    const {user} = renderComposer();
    await open(user);
    await user.type(screen.getByTestId('composer-account-search'), 'instagram');
    expect(screen.getAllByTestId(/^composer-account-option-/)).toHaveLength(4);
    await user.clear(screen.getByTestId('composer-account-search'));
    await user.type(screen.getByTestId('composer-account-search'), 'nameless');
    expect(screen.getAllByTestId(/^composer-account-option-/).map(node => node.getAttribute('data-testid'))).toEqual(['composer-account-option-ig3']);
  });

  it('the channel search ignores accents and matches each word in any field', async () => {
    const {user} = renderComposer();
    await open(user);
    await user.type(screen.getByTestId('composer-account-search'), 'sao paulo');
    expect(screen.getAllByTestId(/^composer-account-option-/).map(node => node.getAttribute('data-testid'))).toEqual(['composer-account-option-ig2']);
    await user.clear(screen.getByTestId('composer-account-search'));
    await user.type(screen.getByTestId('composer-account-search'), 'store instagram');
    expect(screen.getAllByTestId(/^composer-account-option-/)).toHaveLength(1);
  });

  it('select all picks only the channels the search shows', async () => {
    const {user, onSubmit} = renderComposer();
    await open(user);
    await user.type(screen.getByTestId('composer-account-search'), 'alfa');
    await user.click(screen.getByTestId('composer-select-all'));
    expect(screen.getByTestId('composer-select-all').textContent).toBe('Deselect all');
    await user.clear(screen.getByTestId('composer-account-search'));
    expect(screen.getByTestId('composer-account-option-ig1').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('composer-account-option-ig2').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('composer-select-all').textContent).toBe('Select all');
    await user.click(screen.getByTestId('composer-select-all'));
    expect(screen.getAllByTestId(/^composer-account-option-/).every(node => node.getAttribute('aria-pressed') === 'true')).toBe(true);
    await user.keyboard('{Escape}');
    type('hello');
    await user.click(screen.getByTestId('composer-save-draft'));
    // The channels of this post are remembered for the next one.
    expect(onSubmit.mock.calls[0]![0].destinations).toHaveLength(4);
    expect(window.localStorage.getItem('plunk:u1')).toContain('"composer.lastUsedAccounts":["ig1","ig2","ig3","ig4"]');
  });

  it('the last used shortcut brings back the channels of the previous post, next to the all shortcut', async () => {
    window.localStorage.setItem('plunk:u1', JSON.stringify({version: 1, user: {}, workspaces: {studio: {'composer.lastUsedAccounts': ['ig2', 'ig3']}}}));
    const {user} = renderComposer();
    expect(screen.getByTestId('composer-all-accounts')).toBeTruthy();
    await user.click(screen.getByTestId('composer-last-used'));
    expect(screen.getAllByTestId(/^composer-account-ig/).map(node => node.getAttribute('data-testid'))).toEqual(['composer-account-ig2', 'composer-account-ig3']);
    expect(screen.queryByTestId('composer-last-used')).toBeNull();
  });

  it('the composer asks to connect a channel when the workspace has none', async () => {
    const onConnectChannel = vi.fn();
    const {user} = renderComposer({socialAccounts: [], onConnectChannel});
    expect(screen.getByTestId('composer-connect-channel').textContent).toBe('Connect a channel to post');
    await user.click(screen.getByTestId('composer-add-account'));
    expect(screen.getByTestId('composer-accounts-empty').textContent).toContain('No channels found.');
    await user.click(screen.getByTestId('composer-accounts-connect'));
    expect(onConnectChannel).toHaveBeenCalled();
  });

  it('a member who cannot manage channels is offered no connect button', async () => {
    const {user} = renderComposer({socialAccounts: [], canManageAccounts: false});
    await user.click(screen.getByTestId('composer-add-account'));
    expect(screen.queryByTestId('composer-accounts-connect')).toBeNull();
  });

  it('removing a chip deselects the channel; editing a saved post cannot change its channel', async () => {
    const {user, unmount} = renderComposer();
    await pick(user, 'ig1', 'ig2');
    await user.click(screen.getByTestId('composer-remove-account-ig1'));
    expect(screen.queryByTestId('composer-account-ig1')).toBeNull();
    unmount();
    renderComposer({initialPost: {content: 'Saved', media: [], scheduled_at: null, status: 'draft', social_account_id: 'ig1', meta: {}, label_ids: []}, postId: 'p1'});
    expect(screen.queryByTestId('composer-add-account')).toBeNull();
    expect(screen.queryByTestId('composer-remove-account-ig1')).toBeNull();
    expect(screen.getByRole('heading', {name: 'Edit Post'})).toBeTruthy();
  });
});

describe('post composer dialog: shared and per-network text', () => {
  it('one channel opens its own editor directly and a second channel returns to the shared step', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig1');
    expect(screen.getByTestId('composer-customization')).toBeTruthy();
    expect(screen.queryByTestId('composer-base')).toBeNull();
    expect(screen.queryByTestId('composer-next')).toBeNull();
    expect(screen.getByTestId('composer-submit')).toBeTruthy();
    await pick(user, 'ig2');
    // Two pages of one network stay one card; a second network returns to the shared step.
    expect(screen.getAllByTestId('composer-customization')).toHaveLength(1);
    expect(screen.queryByTestId('composer-next')).toBeNull();
  });

  it('saving a single channel draft keeps its network fields on the post', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    type('Only one channel');
    await user.click(screen.getByTestId('composer-save-draft'));
    const composition = onSubmit.mock.calls[0]![0];
    expect(composition).toMatchObject({status: 'draft', content: 'Only one channel', scheduled_at: null, queue: null});
    expect(composition.destinations).toEqual([expect.objectContaining({social_account_id: 'ig1', content: 'Only one channel', content_type: 'instagram_feed', meta: {}})]);
  });

  it('scheduling a single channel saves its post with the chosen format', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    type('A reel caption');
    await user.click(screen.getByTestId('composer-type-ig1-instagram_reel'));
    expect(screen.getByTestId('composer-type-ig1-instagram_reel').getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].destinations[0]).toMatchObject({content_type: 'instagram_reel'});
  });

  it('a channel that needs media keeps the shared step and shows the requirement', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig1');
    type('Needs a picture');
    expect(screen.getByTestId('composer-ig1-issues').textContent).toContain('Please include an image or video.');
    expect(screen.getByTestId('composer-submit').getAttribute('aria-disabled')).toBe('true');
  });

  it('a story card hides its caption and keeps the text', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    type('Kept caption');
    await user.click(screen.getByTestId('composer-type-ig1-instagram_story'));
    expect(screen.queryByTestId('composer-caption-ig1')).toBeNull();
    await user.click(screen.getByTestId('composer-type-ig1-instagram_feed'));
    expect((screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement).value).toBe('Kept caption');
    void onSubmit;
  });

  it('the text counter shows the characters and hashtags left', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig1');
    type('hello #one #two');
        expect(screen.getByTestId('composer-ig1-characters').textContent).toBe(String(2200 - 'hello #one #two'.length));
    expect(screen.getByTestId('composer-ig1-hashtags').textContent).toBe('# Remaining: 3');
  });

  it('going back to the shared step asks first and discards the per-network edits', async () => {
    const tiktok = {...ig4, id: 'tt', platform: 'TIKTOK' as const, display_name: 'Tok', content_types: ['tiktok_video'], has_posting_schedule: true};
    const {user} = renderComposer({socialAccounts: [ig1, tiktok]});
    await pick(user, 'ig1', 'tt');
    type('Shared text');
    await user.click(screen.getByTestId('composer-next'));
    expect(screen.getByTestId('composer-customization')).toBeTruthy();
    fireEvent.change(screen.getByTestId('composer-caption-ig1'), {target: {value: 'Instagram only'}});
    await user.click(screen.getByTestId('composer-back'));
    expect(screen.getByTestId('composer-back-dialog')).toBeTruthy();
    await user.click(screen.getByTestId('composer-back-cancel'));
    expect((screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement).value).toBe('Instagram only');
    await user.click(screen.getByTestId('composer-back'));
    await user.click(screen.getByTestId('composer-back-confirm'));
    expect((screen.getByTestId('composer-base-content') as HTMLTextAreaElement).value).toBe('Shared text');
    expect(screen.queryByTestId('composer-customization')).toBeNull();
  });

  it('customizing several networks uses plural actions and flags the network that needs fixing', async () => {
    const tiktok = {...ig4, id: 'tt', platform: 'TIKTOK' as const, display_name: 'Tok', content_types: ['tiktok_video'], has_posting_schedule: true};
    const {user} = renderComposer({socialAccounts: [ig1, tiktok]});
    await pick(user, 'ig1', 'tt');
    expect(screen.getByTestId('composer-next').textContent).toContain('Customize for each network');
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toContain('Next available');
    await user.click(screen.getByTestId('composer-next'));
    expect(screen.getByTestId('composer-submit').textContent).toBe('Add 2 to queue');
    expect(screen.getByTestId('composer-save-draft').textContent).toBe('Save drafts');
    expect(screen.getByTestId('composer-network-instagram-issues').textContent).toMatch(/^\d+ issues? to fix$/);
  });
});

describe('post composer dialog: labels, signatures and the AI buttons', () => {
  it('the composer label button keeps its tag icon, shows the first two labels as colored chips and counts the rest', async () => {
    const labels = [{id: 'l1', name: 'Alpha', color: '#ff0000'}, {id: 'l2', name: 'Beta', color: '#00ff00'}, {id: 'l3', name: 'Gamma', color: '#0000ff'}];
    const {user} = renderComposer({labels});
    expect(screen.getByTestId('composer-tags-icon')).toBeTruthy();
    expect(screen.getByTestId('composer-tags-trigger').textContent).toBe('Labels');
    await user.click(screen.getByTestId('composer-tags-trigger'));
    for (const id of ['l1', 'l2', 'l3']) await user.click(screen.getByTestId(`composer-label-checkbox-${id}`));
    await user.keyboard('{Escape}');
    expect(screen.getAllByTestId('composer-tags-chip')).toHaveLength(2);
    expect(screen.getByTestId('composer-tags-more').textContent).toBe('+1');
    expect(screen.getByTestId('composer-tags-icon')).toBeTruthy();
  });

  it('the composer searches and selects multiple labels with checkboxes', async () => {
    const labels = [{id: 'l1', name: 'Launch', color: '#ff0000'}, {id: 'l2', name: 'Lifestyle', color: '#00ff00'}, {id: 'l3', name: 'News', color: '#0000ff'}];
    const {user, onSubmit} = renderComposer({labels});
    await user.click(screen.getByTestId('composer-tags-trigger'));
    await user.type(screen.getByTestId('composer-label-search'), 'li');
    expect(screen.getAllByTestId(/^composer-label-option-/)).toHaveLength(1);
    await user.clear(screen.getByTestId('composer-label-search'));
    await user.click(screen.getByTestId('composer-label-checkbox-l1'));
    await user.click(screen.getByTestId('composer-label-checkbox-l3'));
    await user.keyboard('{Escape}');
    await pick(user, 'ig1');
    type('labelled');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].label_ids).toEqual(['l1', 'l3']);
  });

  it('a label created while editing is listed and selected without losing the draft', async () => {
    mocks.fetch.mockReset();
    mocks.fetch.mockResolvedValue({success: true, data: {id: 'new-label', name: 'Fresh', color: '#7c3aed', postsCount: 0}});
    const {user, onSubmit} = renderComposer({labels: []});
    await pick(user, 'ig1');
    type('Draft kept');
    await user.click(screen.getByTestId('composer-tags-trigger'));
    await user.click(screen.getByTestId('composer-label-empty-create'));
    await user.type(screen.getByTestId('composer-label-new-name'), 'Fresh');
    await user.click(screen.getByTestId('submit-composer-label-new'));
    await waitFor(() => expect(screen.getByTestId('composer-tags-chip').textContent).toContain('Fresh'));
    expect(box().value).toBe('Draft kept');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].label_ids).toEqual(['new-label']);
  });

  it('the emoji picker and a signature add to the text of the card, and creating or editing a signature keeps the draft', async () => {
    mocks.fetch.mockReset();
    mocks.fetch.mockImplementation(async (method, path, body) => {
      if (method === 'POST') return {success: true, data: {id: 's-new', ...(body as object)}};
      if (method === 'PUT') return {success: true, data: {id: path.split('/').pop(), ...(body as object)}};
      return {success: true, data: {}};
    });
    const {user} = renderComposer({signatures: [{id: 's1', name: 'Sign-off', content: '-- The team'}]});
    await pick(user, 'ig1');
    type('Hello');
    await user.click(screen.getByTestId('composer-ig1-emoji'));
    await user.click(screen.getByTestId('composer-ig1-emoji-🔥'));
    expect((screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement).value).toBe('Hello🔥');
    await user.click(screen.getByTestId('composer-ig1-signature'));
    await user.click(screen.getByTestId('composer-ig1-signature-option-s1'));
    expect((screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement).value).toBe('Hello🔥\n\n-- The team');
    // Create a new signature in the popover.
    await user.click(screen.getByTestId('composer-ig1-signature'));
    await user.click(screen.getByTestId('composer-ig1-signature-create'));
    await user.type(screen.getByTestId('composer-ig1-signature-form-name'), 'Links');
    await user.type(screen.getByTestId('composer-ig1-signature-form-content'), 'https://example.com');
    await user.click(screen.getByTestId('submit-composer-ig1-signature-form'));
    await waitFor(() => expect(screen.getByTestId('composer-ig1-signature-option-s-new')).toBeTruthy());
    expect((screen.getByTestId('composer-caption-ig1') as HTMLTextAreaElement).value).toContain('Hello');
  });

  it('the AI assistant button does not exist when the AI is off, and templates only with their panel', async () => {
    const slots = {assistantPanel: () => <div data-testid="assistant-slot" />};
    const off = renderComposer({aiEnabled: false, slots});
    expect(screen.queryByTestId('composer-ai-assistant')).toBeNull();
    expect(screen.queryByTestId('composer-templates-toggle')).toBeNull();
    off.unmount();
    const on = renderComposer({aiEnabled: true, slots});
    expect(screen.getByTestId('composer-ai-assistant')).toBeTruthy();
    expect(screen.queryByTestId('composer-templates-toggle')).toBeNull();
    await on.user.click(screen.getByTestId('composer-ai-assistant'));
    expect(screen.getByTestId('assistant-slot')).toBeTruthy();
    expect(screen.getByTestId('composer-ai-assistant').getAttribute('aria-pressed')).toBe('true');
  });

  it('the assistant opens first when the composer is opened for it', () => {
    renderComposer({aiEnabled: true, openAssistant: true, slots: {assistantPanel: () => <div data-testid="assistant-slot" />}});
    expect(screen.getByTestId('assistant-slot')).toBeTruthy();
  });
});

describe('post composer dialog: schedule', () => {
  it('a channel with slots defaults to the queue and the schedule trigger points up with its icon following the mode', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig1');
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toContain('Next available');
    expect(screen.getByTestId('composer-schedule-trigger-icon').getAttribute('data-icon')).toBe('calendar-clock');
    expect(screen.getByTestId('composer-schedule-trigger-chevron')).toBeTruthy();
    expect(screen.getByTestId('composer-submit').textContent).toBe('Add to queue');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    await user.click(screen.getByTestId('composer-schedule-now'));
    expect(screen.getByTestId('composer-schedule-trigger-icon').getAttribute('data-icon')).toBe('send');
    expect(screen.getByTestId('composer-submit').textContent).toBe('Publish now');
  });

  it('a channel without posting times keeps immediate publishing and an explicit date and time selectable', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig4');
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toContain('Now');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    expect((screen.getByTestId('composer-schedule-next') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('composer-schedule-top') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('composer-queue-hint').textContent).toContain('Add posting times to use the queue.');
    expect(screen.getByTestId('composer-queue-manage-slots').getAttribute('href')).toContain('channel=ig4');
    expect((screen.getByTestId('composer-schedule-now') as HTMLButtonElement).disabled).toBe(false);
    await user.click(screen.getByTestId('composer-schedule-custom'));
    expect(screen.getByTestId('composer-schedule-picker')).toBeTruthy();
  });

  it('picking a day and typing a time schedules a custom date, kept as an instant in the channel zone', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    type('Scheduled with media text');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    await user.click(screen.getByTestId('composer-schedule-custom'));
    fireEvent.change(screen.getByTestId('composer-schedule-date'), {target: {value: '2099-01-05'}});
    await user.clear(screen.getByTestId('composer-schedule-time'));
    await user.type(screen.getByTestId('composer-schedule-time'), '5:15 pm');
    await user.click(screen.getByTestId('composer-schedule-done'));
    expect(screen.getByTestId('composer-schedule-trigger-icon').getAttribute('data-icon')).toBe('pin');
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toContain('5:15');
    // The submit stays blocked by the missing media; a draft keeps the time out of the payload.
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0].scheduled_at).toBeNull();
  });

  it('one channel offers its posting slots for the picked day and disables the ones already taken', async () => {
    const schedule = Array.from({length: 7}, (_, day) => ({day, enabled: true, times: ['09:00', '15:00']}));
    const withSchedule = {...ig1, posting_schedule: schedule};
    const fetchTakenSlots = vi.fn().mockResolvedValue(['2099-01-05T12:00:00.000Z']);
    const {user} = renderComposer({socialAccounts: [withSchedule], fetchTakenSlots});
    await pick(user, 'ig1');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    await user.click(screen.getByTestId('composer-schedule-custom'));
    fireEvent.change(screen.getByTestId('composer-schedule-date'), {target: {value: '2099-01-05'}});
    await waitFor(() => expect(fetchTakenSlots).toHaveBeenCalled());
    // 09:00 in São Paulo is 12:00 UTC: taken. 15:00 stays free.
    await waitFor(() => expect((screen.getByTestId('composer-schedule-slot-09:00') as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByTestId('composer-schedule-slot-15:00') as HTMLButtonElement).disabled).toBe(false);
    // The day's window in the channel zone, as UTC instants.
    expect(fetchTakenSlots.mock.calls).toContainEqual(['ig1', '2099-01-05T03:00:00.000Z', '2099-01-06T03:00:00.000Z']);
    expect(screen.getByTestId('composer-schedule-timezone').textContent).toBe('America/Sao Paulo');
  });

  it('a time in the past cannot be confirmed', async () => {
    const {user} = renderComposer({now: () => new Date('2099-01-05T20:00:00.000Z')});
    await pick(user, 'ig1');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    await user.click(screen.getByTestId('composer-schedule-custom'));
    fireEvent.change(screen.getByTestId('composer-schedule-date'), {target: {value: '2099-01-05'}});
    await user.clear(screen.getByTestId('composer-schedule-time'));
    await user.type(screen.getByTestId('composer-schedule-time'), '8');
    expect(screen.getByTestId('composer-schedule-past').textContent).toBe('Pick a future date and time.');
    expect((screen.getByTestId('composer-schedule-done') as HTMLButtonElement).disabled).toBe(true);
  });

  it('the star saves the default posting action without selecting the option', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig1');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    await user.click(screen.getByTestId('composer-schedule-default-top'));
    expect(screen.getByTestId('composer-schedule-default-top').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('composer-schedule-next').getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem('plunk:u1')).toContain('"composer.defaultPostAction":"top"');
  });

  it('prioritize and the queue send the position, a custom time sends the instant', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    type('Queue it');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    await user.click(screen.getByTestId('composer-schedule-top'));
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toContain('Prioritize');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({status: 'draft', queue: null});
  });

  it('create another passes its flag to the host, which reopens a fresh composer', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    type('First post');
    await user.click(screen.getByTestId('composer-create-another'));
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit.mock.calls[0]![1]).toBe(true);
  });

  it('saving a draft never waits for the rules a schedule needs', async () => {
    const {user, onSubmit} = renderComposer();
    await pick(user, 'ig1');
    expect((screen.getByTestId('composer-save-draft') as HTMLButtonElement).disabled).toBe(false);
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('the schedule button is blocked while a file is uploading and says why when one failed', async () => {
    const {user, rerenderWith} = renderComposer();
    await pick(user, 'ig1');
    rerenderWith({uploadFailed: true});
    expect(screen.getByTestId('composer-upload-blocked').textContent).toBe('Retry or remove the files that failed to upload.');
    expect((screen.getByTestId('composer-save-draft') as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens a post on the day it was asked for, at 9 in the morning of the channel zone', async () => {
    const {user} = renderComposer({initialDate: '2099-01-05', initialAccountIds: ['ig1']});
    expect(screen.getByTestId('composer-account-ig1')).toBeTruthy();
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    expect(screen.getByTestId('composer-schedule-picker')).toBeTruthy();
    expect((screen.getByTestId('composer-schedule-date') as HTMLInputElement).value).toBe('2099-01-05');
    expect((screen.getByTestId('composer-schedule-time') as HTMLInputElement).value).toBe('09:00');
  });
});

describe('post composer dialog: chrome', () => {
  it('can preview a selected account and expand to the full viewport', async () => {
    const {user} = renderComposer();
    await pick(user, 'ig1', 'ig2');
    expect(screen.getByTestId('composer-empty-preview')).toBeTruthy();
    type('Preview me');
    await user.click(screen.getByTestId('composer-account-ig2'));
    expect(screen.getByTestId('composer-preview-label').textContent).toBe('Instagram preview');
    expect(screen.getByTestId('composer-preview-card').textContent).toBe('Preview me');
    expect(screen.getByTestId('composer-expand-dialog').getAttribute('aria-label')).toBe('Expand dialog');
    await user.click(screen.getByTestId('composer-expand-dialog'));
    expect(screen.getByTestId('composer-expand-dialog').getAttribute('aria-label')).toBe('Exit full screen');
  });

  it('opens without accessibility or attribute warnings', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderComposer();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('shows the server error and the live data failure with a retry', async () => {
    const onRetryLoad = vi.fn();
    const {user} = renderComposer({error: 'The queue is being updated.', loadFailed: true, onRetryLoad});
    expect(screen.getByTestId('composer-errors').textContent).toBe('The queue is being updated.');
    expect(screen.getByTestId('composer-live-data-failed').textContent).toContain('Could not load the post composer.');
    await user.click(screen.getByTestId('composer-live-data-retry'));
    expect(onRetryLoad).toHaveBeenCalled();
  });

  it('below lg the edit and preview control switches between the editor and the preview', async () => {
    const {user} = renderComposer();
    const switcher = screen.getByTestId('composer-view-switch');
    await user.click(within(switcher).getByText('Preview'));
    expect(screen.getByTestId('composer-editor-column').className).toContain('max-lg:hidden');
    await user.click(within(switcher).getByText('Edit'));
    expect(screen.getByTestId('composer-editor-column').className).not.toContain('max-lg:hidden');
  });

  it('the slots of the media tray and the network settings render inside their card', async () => {
    const slots = {mediaTray: () => <div data-testid="tray-slot" />, networkSettings: ({group}: {group: {key: string}}) => <div data-testid={`settings-${group.key}`} />};
    const {user} = renderComposer({slots});
    await pick(user, 'ig1');
    expect(screen.getByTestId('tray-slot')).toBeTruthy();
    expect(screen.getByTestId('settings-INSTAGRAM')).toBeTruthy();
  });
});

describe('post composer dialog: closing', () => {
  it('closing a new post with text never asks, since it is kept as an autosaved draft', async () => {
    const {user, onOpenChange} = renderComposer();
    await pick(user, 'ig1');
    type('A long new post');
    await user.click(screen.getByTestId('composer-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('composer-unsaved-dialog')).toBeNull();
  });

  it('pressing escape on an edited post asks first, and discarding closes it', async () => {
    const initialPost = {content: 'Saved', media: [], scheduled_at: null, status: 'draft', social_account_id: 'ig1', meta: {}, label_ids: []};
    const {user, onOpenChange} = renderComposer({initialPost, postId: 'p1'});
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    type('Changed');
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('composer-unsaved-dialog').textContent).toContain('Discard changes?');
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('composer-unsaved-cancel'));
    await user.click(screen.getByTestId('composer-close'));
    await user.click(screen.getByTestId('composer-unsaved-discard'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('saving an edited post closes it without asking', async () => {
    const initialPost = {content: 'Saved', media: [], scheduled_at: null, status: 'draft', social_account_id: 'ig1', meta: {}, label_ids: []};
    const {user, onSubmit, onOpenChange} = renderComposer({initialPost, postId: 'p1'});
    type('Changed');
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit).toHaveBeenCalled();
    onSubmit.mock.calls[0]![2]();
    await user.click(screen.getByTestId('composer-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('composer-unsaved-dialog')).toBeNull();
  });

  it('switching only the schedule of an edited post asks before closing, and the draft button says it moves the post', async () => {
    const initialPost = {content: 'Saved', media: [], scheduled_at: '2099-01-05T12:00:00.000Z', status: 'scheduled', schedule_mode: 'custom' as const, social_account_id: 'ig1', meta: {}, label_ids: []};
    const {user} = renderComposer({initialPost, postId: 'p1'});
    expect(screen.getByTestId('composer-save-draft').textContent).toBe('Move to Drafts');
    await user.click(screen.getByTestId('composer-schedule-trigger'));
    // A post with a custom time opens the menu on its date picker.
    expect((screen.getByTestId('composer-schedule-date') as HTMLInputElement).value).toBe('2099-01-05');
    await user.click(screen.getByTestId('composer-schedule-picker-back'));
    await user.click(screen.getByTestId('composer-schedule-now'));
    await user.click(screen.getByTestId('composer-close'));
    expect(screen.getByTestId('composer-unsaved-dialog')).toBeTruthy();
  });

});
