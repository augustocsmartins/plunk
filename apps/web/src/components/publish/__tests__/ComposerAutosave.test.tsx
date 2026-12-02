import {act, fireEvent, renderHook, screen, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {renderComposer, setupDom} from './composerFixtures';

import {account, image} from '../../../lib/composer/__fixtures__';
import {
  AUTOSAVE_DEBOUNCE_MS,
  AUTOSAVE_VERSION,
  autosavePreview,
  type AutosaveMediaRef,
  type AutosaveSnapshot,
  clearAllComposerAutosaves,
  clearComposerAutosave,
  isExpiredUpload,
  isUnfinished,
  readAutosave,
  restoreSnapshotMedia,
  toAutosaveMedia,
  useComposerAutosave,
  useHasUnfinishedPost,
} from '../../../lib/composer/autosave';
import {readUserItem, writeUserItem, writeWorkspaceItem} from '../../../lib/composer/browserStorage';
import {restoreSchedule, wallClockToUtc} from '../../../lib/composer/schedule';

vi.mock('next/router', () => ({useRouter: () => ({asPath: '/publish/queue', push: vi.fn(), back: vi.fn(), beforePopState: vi.fn(), events: {on: vi.fn(), off: vi.fn(), emit: vi.fn()}})}));

const NOW = new Date('2030-06-01T12:00:00.000Z');
const snapshot = (overrides: Partial<AutosaveSnapshot> = {}): AutosaveSnapshot => ({version: AUTOSAVE_VERSION, savedAt: NOW.toISOString(), content: 'Half written', overrides: {}, accountIds: ['ig1'], media: [], labelIds: [], scheduleMode: null, scheduledAt: null, ...overrides});
const upload = (id: string, createdAt: string, extra: Partial<AutosaveMediaRef> = {}): AutosaveMediaRef => ({...toAutosaveMedia(image(id)), upload_token: `tok-${id}`, created_at: createdAt, ...extra});
const FRESH = '2030-06-01T10:00:00.000Z';
const OLD = '2030-05-30T10:00:00.000Z';

// Ported from TryPost: tests/Browser/ComposerAutosaveTest.php (the storage, restore and mark rules; the dialog cases are in PostComposerDialog.test.tsx).
describe('composer autosave', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('writes the unfinished post 800 ms after the last change, keeping only the newest', () => {
    const {result} = renderHook(() => useComposerAutosave('u1', 'w1'));
    act(() => result.current.save(snapshot({content: 'first'})));
    act(() => void vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS - 100));
    expect(readAutosave('u1', 'w1')).toBeNull();
    act(() => result.current.save(snapshot({content: 'second'})));
    act(() => void vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS - 1));
    expect(readAutosave('u1', 'w1')).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(AUTOSAVE_DEBOUNCE_MS).toBe(800);
    expect(readAutosave('u1', 'w1')?.content).toBe('second');
  });

  it('an unfinished post is offered back, per user and workspace', () => {
    writeWorkspaceItem('u1', 'w1', 'composer.autosave', snapshot());
    expect(renderHook(() => useComposerAutosave('u1', 'w1')).result.current.saved?.content).toBe('Half written');
    expect(renderHook(() => useComposerAutosave('u1', 'w2')).result.current.saved).toBeNull();
    expect(renderHook(() => useComposerAutosave('u2', 'w1')).result.current.saved).toBeNull();
  });

  it('a draft of another version or shape is never offered back', () => {
    writeWorkspaceItem('u1', 'w1', 'composer.autosave', {...snapshot(), version: 99});
    expect(readAutosave('u1', 'w1')).toBeNull();
    writeWorkspaceItem('u1', 'w1', 'composer.autosave', {version: AUTOSAVE_VERSION, content: 3});
    expect(readAutosave('u1', 'w1')).toBeNull();
  });

  it('discarding the unfinished post clears it so the next open does not ask again', () => {
    writeWorkspaceItem('u1', 'w1', 'composer.autosave', snapshot());
    const {result} = renderHook(() => useComposerAutosave('u1', 'w1'));
    act(() => result.current.clear());
    expect(result.current.saved).toBeNull();
    expect(readAutosave('u1', 'w1')).toBeNull();
    expect(renderHook(() => useComposerAutosave('u1', 'w1')).result.current.saved).toBeNull();
  });

  it('saving a draft clears the unfinished post, even one still waiting to be written', () => {
    const {result} = renderHook(() => useComposerAutosave('u1', 'w1'));
    act(() => result.current.save(snapshot()));
    act(() => clearComposerAutosave('u1', 'w1'));
    act(() => result.current.clear());
    act(() => void vi.advanceTimersByTime(2000));
    expect(readAutosave('u1', 'w1')).toBeNull();
  });

  it('what is waiting is written when the composer goes away', () => {
    const {result, unmount} = renderHook(() => useComposerAutosave('u1', 'w1'));
    act(() => result.current.save(snapshot({content: 'closing now'})));
    unmount();
    expect(readAutosave('u1', 'w1')?.content).toBe('closing now');
  });

  it('the composer still works when browser storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const {result} = renderHook(() => useComposerAutosave('u1', 'w1'));
    expect(result.current.saved).toBeNull();
    expect(() => act(() => result.current.save(snapshot()))).not.toThrow();
    expect(() => act(() => void vi.advanceTimersByTime(2000))).not.toThrow();
    expect(() => act(() => result.current.clear())).not.toThrow();
    expect(readAutosave('u1', 'w1')).toBeNull();
  });

  it("logging out removes the user's unfinished posts in every workspace, keeping their other items", () => {
    writeWorkspaceItem('u1', 'w1', 'composer.autosave', snapshot());
    writeWorkspaceItem('u1', 'w2', 'composer.autosave', snapshot({content: 'other workspace'}));
    writeWorkspaceItem('u1', 'w2', 'composer.lastUsedAccounts', ['ig1']);
    writeUserItem('u1', 'composer.defaultPostAction', 'top');
    writeWorkspaceItem('u2', 'w1', 'composer.autosave', snapshot({content: 'another user'}));
    clearAllComposerAutosaves('u1');
    expect(readAutosave('u1', 'w1')).toBeNull();
    expect(readAutosave('u1', 'w2')).toBeNull();
    expect(readUserItem('u1', 'composer.defaultPostAction')).toBe('top');
    expect(window.localStorage.getItem('plunk:u1')).toContain('composer.lastUsedAccounts');
    expect(readAutosave('u2', 'w1')?.content).toBe('another user');
  });

  it('shows the first line of the text, the channels that still exist and the media within the retention', () => {
    const saved = snapshot({content: '\n  \nFirst line\nSecond', accountIds: ['ig1', 'gone'], media: [upload('a', FRESH), upload('b', OLD), toAutosaveMedia(image('c'))]});
    const preview = autosavePreview(saved, [account('ig1', 'INSTAGRAM')], 24, NOW);
    expect(preview.preview).toBe('First line');
    expect(preview.accounts.map(item => item.id)).toEqual(['ig1']);
    expect(preview.mediaCount).toBe(2);
  });

  it('marks only a draft the composer offers back, not one left with labels, a disconnected channel or expired uploads', () => {
    const channels = ['ig1'];
    expect(isUnfinished(snapshot({content: '  ', accountIds: ['ig1']}), channels, 24, NOW)).toBe(true);
    expect(isUnfinished(snapshot({content: 'text', accountIds: []}), channels, 24, NOW)).toBe(true);
    expect(isUnfinished(snapshot({content: '', accountIds: [], media: [upload('a', FRESH)]}), channels, 24, NOW)).toBe(true);
    expect(isUnfinished(snapshot({content: '', accountIds: [], labelIds: ['l1']}), channels, 24, NOW)).toBe(false);
    expect(isUnfinished(snapshot({content: '', accountIds: ['disconnected']}), channels, 24, NOW)).toBe(false);
    expect(isUnfinished(snapshot({content: '', accountIds: [], media: [upload('a', OLD)]}), channels, 24, NOW)).toBe(false);
    expect(isUnfinished(null, channels, 24, NOW)).toBe(false);
  });

  it('an upload is expired only while temporary and past the retention', () => {
    expect(isExpiredUpload(upload('a', OLD), 24, NOW)).toBe(true);
    expect(isExpiredUpload(upload('a', FRESH), 24, NOW)).toBe(false);
    expect(isExpiredUpload(upload('a', OLD, {upload_token: null}), 24, NOW)).toBe(false);
    expect(isExpiredUpload(upload('a', OLD), 0, NOW)).toBe(false);
  });

  it('resume keeps the media a network edited with that network and the shared media as it was added', () => {
    const added = toAutosaveMedia(image('a'));
    const edited = {...toAutosaveMedia(image('a-edit')), original: added};
    const restored = restoreSnapshotMedia(snapshot({media: [added], overrides: {ig1: {media_edits: [edited]}}}), 24, NOW);
    expect(restored.media.map(item => item.id)).toEqual(['a']);
    expect(restored.overrides.ig1?.media_edits?.map(item => [item.id, item.original?.id])).toEqual([['a-edit', 'a']]);
  });

  it('resuming a step 1 draft whose shared upload expired keeps the file a network edited', () => {
    const original = upload('a', OLD);
    const edit = {...upload('a-edit', FRESH), original};
    const restored = restoreSnapshotMedia(snapshot({media: [original], overrides: {ig1: {media_edits: [edit]}}}), 24, NOW);
    expect(restored.media.map(item => item.id)).toEqual(['a-edit']);
    expect(restored.media[0]!.original).toBeUndefined();
  });

  it('resuming a draft whose edited file expired brings back the file it was made from', () => {
    const original = upload('a', FRESH);
    const edit = {...upload('a-edit', OLD), original};
    const restored = restoreSnapshotMedia(snapshot({media: [edit]}), 24, NOW);
    expect(restored.media.map(item => item.id)).toEqual(['a']);
  });

  it('resuming a draft whose shared upload expired keeps each network the file it edited', () => {
    const original = upload('a', OLD);
    const editIg = {...upload('a-ig', FRESH), original};
    const editTt = {...upload('a-tt', FRESH), original};
    const restored = restoreSnapshotMedia(snapshot({media: [original], overrides: {ig1: {media_edits: [editIg]}, tt: {media_edits: [editTt]}}}), 24, NOW);
    expect(restored.overrides.ig1?.media_edits?.[0]?.id).toBe('a-ig');
    expect(restored.overrides.tt?.media_edits?.[0]?.id).toBe('a-tt');
  });

  it('resuming a one channel draft whose edited file outlived its original keeps that file', () => {
    const original = upload('a', OLD);
    const edit = {...upload('a-edit', FRESH), original};
    const restored = restoreSnapshotMedia(snapshot({media: [edit]}), 24, NOW);
    expect(restored.media.map(item => item.id)).toEqual(['a-edit']);
    expect(restored.media[0]!.original?.id).toBe('a-edit');
  });

  it('drops an expired upload from a network list instead of bringing it back', () => {
    const restored = restoreSnapshotMedia(snapshot({overrides: {ig1: {media: [upload('a', OLD), upload('b', FRESH)]}}}), 24, NOW);
    expect(restored.overrides.ig1?.media?.map(item => item.id)).toEqual(['b']);
  });

  it('a custom date already in the past falls back to the default mode', () => {
    const zone = 'America/Sao_Paulo';
    expect(restoreSchedule({scheduleMode: 'custom', scheduledAt: '2030-01-01T09:00:00.000Z'}, false, zone, NOW)).toBeNull();
    expect(restoreSchedule({scheduleMode: 'custom', scheduledAt: '2031-01-01T12:00:00.000Z'}, false, zone, NOW)).toEqual({mode: 'custom', wallClock: '2031-01-01T09:00'});
    expect(restoreSchedule({scheduleMode: 'next', scheduledAt: null}, true, zone, NOW)).toBeNull();
    expect(restoreSchedule({scheduleMode: 'top', scheduledAt: null}, false, zone, NOW)).toEqual({mode: 'top'});
    expect(restoreSchedule({scheduleMode: 'now', scheduledAt: null}, true, zone, NOW)).toEqual({mode: 'now'});
  });

  it('a restored custom time keeps its moment in the channel zone, also from an old wall-clock snapshot', () => {
    const zone = 'America/Sao_Paulo';
    expect(wallClockToUtc('2031-01-01T09:00', zone)).toBe('2031-01-01T12:00:00.000Z');
    expect(restoreSchedule({scheduleMode: 'custom', scheduledAt: '2031-01-01T09:00'}, false, zone, NOW)).toEqual({mode: 'custom', wallClock: '2031-01-01T09:00'});
    expect(restoreSchedule({scheduleMode: 'custom', scheduledAt: '2031-01-01T12:00:00.000Z'}, false, 'Asia/Tokyo', NOW)).toEqual({mode: 'custom', wallClock: '2031-01-01T21:00'});
  });
});

describe('composer autosave: the sidebar mark', () => {
  it('the sidebar new button marks an unfinished post as soon as the composer closes and drops the mark once it is discarded', () => {
    window.localStorage.clear();
    const mark = renderHook(() => useHasUnfinishedPost('u1', 'w1', ['ig1']));
    expect(mark.result.current).toBe(false);
    const writer = renderHook(() => useComposerAutosave('u1', 'w1'));
    act(() => {
      writer.result.current.save(snapshot());
      writer.result.current.flush();
    });
    expect(mark.result.current).toBe(true);
    act(() => clearComposerAutosave('u1', 'w1'));
    expect(mark.result.current).toBe(false);
  });
});

describe('composer autosave: the dialog', () => {
  setupDom();
  const draft = (extra: Partial<AutosaveSnapshot> = {}) => writeWorkspaceItem('u1', 'studio', 'composer.autosave', snapshot({savedAt: new Date().toISOString(), ...extra}));
  const box = () => (screen.queryByTestId('composer-base-content') ?? document.querySelector('[data-testid^="composer-caption-"]')) as HTMLTextAreaElement;

  it('an unfinished post is offered back and resume restores its text and channel', async () => {
    draft({content: 'Half written\nsecond line', accountIds: ['ig1', 'ig2']});
    const {user} = renderComposer();
    expect(screen.getByTestId('composer-resume-dialog').textContent).toContain('Resume unfinished post?');
    expect(screen.getByTestId('composer-resume-preview').textContent).toBe('Half written');
    expect(screen.getByTestId('composer-resume-accounts')).toBeTruthy();
    await user.click(screen.getByTestId('composer-resume-confirm'));
    expect(box().value).toBe('Half written\nsecond line');
    expect(screen.getByTestId('composer-account-ig1')).toBeTruthy();
    expect(screen.getByTestId('composer-account-ig2')).toBeTruthy();
    expect(screen.queryByTestId('composer-resume-dialog')).toBeNull();
  });

  it('a draft with only media is offered with its media count', () => {
    draft({content: '', accountIds: [], media: [toAutosaveMedia(image('a')), toAutosaveMedia(image('b'))]});
    renderComposer();
    expect(screen.getByTestId('composer-resume-preview').textContent).toBe('2 media files');
  });

  it('discarding the unfinished post clears it so the next open does not ask again', async () => {
    draft();
    const first = renderComposer();
    await first.user.click(screen.getByTestId('composer-resume-discard'));
    expect(readAutosave('u1', 'studio')).toBeNull();
    first.unmount();
    renderComposer();
    expect(screen.queryByTestId('composer-resume-dialog')).toBeNull();
  });

  it('saving a draft clears the unfinished post', async () => {
    const {user, onSubmit} = renderComposer();
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    fireEvent.change(box(), {target: {value: 'About to be saved'}});
    await waitFor(() => expect(readAutosave('u1', 'studio')?.content).toBe('About to be saved'), {timeout: 3000});
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(onSubmit).toHaveBeenCalled();
    expect(readAutosave('u1', 'studio')).toBeNull();
  });

  it('a failed save keeps the unfinished post', async () => {
    const {user, onSubmit} = renderComposer();
    onSubmit.mockImplementation(() => undefined);
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    fireEvent.change(box(), {target: {value: 'Must survive'}});
    await user.click(screen.getByTestId('composer-save-draft'));
    expect(readAutosave('u1', 'studio')?.content).toBe('Must survive');
  });

  it('emptying the composer drops the draft', async () => {
    const {user} = renderComposer();
    await user.click(screen.getByTestId('composer-add-account'));
    await user.click(screen.getByTestId('composer-account-option-ig1'));
    await user.keyboard('{Escape}');
    fireEvent.change(box(), {target: {value: 'Something'}});
    await waitFor(() => expect(readAutosave('u1', 'studio')).not.toBeNull(), {timeout: 3000});
    await user.click(screen.getByTestId('composer-remove-account-ig1'));
    fireEvent.change(box(), {target: {value: ''}});
    await waitFor(() => expect(readAutosave('u1', 'studio')).toBeNull(), {timeout: 3000});
  });

  it('editing an existing post never offers the unfinished post', () => {
    draft();
    renderComposer({initialPost: {content: 'Saved', media: [], scheduled_at: null, status: 'draft', social_account_id: 'ig1', meta: {}, label_ids: []}, postId: 'p1'});
    expect(screen.queryByTestId('composer-resume-dialog')).toBeNull();
    expect(readAutosave('u1', 'studio')?.content).toBe('Half written');
  });

  it('an idea opened as a post neither prompts nor overwrites the unfinished post', async () => {
    draft();
    renderComposer({initialDraft: {content: 'From the idea', media: [], scheduled_at: null, label_ids: []}});
    expect(screen.queryByTestId('composer-resume-dialog')).toBeNull();
    expect(box().value).toBe('From the idea');
    fireEvent.change(box(), {target: {value: 'From the idea, edited'}});
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, AUTOSAVE_DEBOUNCE_MS + 100))));
    expect(readAutosave('u1', 'studio')?.content).toBe('Half written');
  });

  it('resuming a single channel adopts its own caption as the post text', async () => {
    draft({content: 'Old shared text', accountIds: ['ig1'], overrides: {ig1: {content: 'Its own caption'}}});
    const {user} = renderComposer();
    await user.click(screen.getByTestId('composer-resume-confirm'));
    expect(box().value).toBe('Its own caption');
  });

  it('a restored custom time that is already past falls back to the default mode, and one ahead is kept', async () => {
    draft({accountIds: ['ig1'], scheduleMode: 'custom', scheduledAt: '2020-01-01T12:00:00.000Z'});
    const first = renderComposer();
    await first.user.click(screen.getByTestId('composer-resume-confirm'));
    expect(screen.getByTestId('composer-schedule-trigger').textContent).toContain('Next available');
    first.unmount();
    draft({accountIds: ['ig1'], scheduleMode: 'custom', scheduledAt: '2099-01-05T12:00:00.000Z'});
    const second = renderComposer();
    await second.user.click(screen.getByTestId('composer-resume-confirm'));
    expect(screen.getByTestId('composer-schedule-trigger-icon').getAttribute('data-icon')).toBe('pin');
  });

  it('only the channels that still exist and the labels of the workspace come back', async () => {
    draft({accountIds: ['ig1', 'disconnected'], labelIds: ['l1', 'deleted']});
    const {user} = renderComposer({labels: [{id: 'l1', name: 'Kept', color: '#ff0000'}]});
    await user.click(screen.getByTestId('composer-resume-confirm'));
    expect(screen.queryByTestId('composer-account-disconnected')).toBeNull();
    expect(screen.getByTestId('composer-tags-chip').textContent).toContain('Kept');
  });
});
