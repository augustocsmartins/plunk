import {derivesFromMedia} from '@plunk/shared';
import type {PostCardLabel, SignatureDto} from '@plunk/types';
import {Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {ArrowLeft, ArrowRight, CalendarClock, Check, ChevronDown, ChevronUp, Eye, Loader2, Maximize2, Minimize2, Pin, Plus, Send, Star, Tag, LayoutTemplate, Wand2, X} from 'lucide-react';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {type ReactNode, useCallback, useEffect, useState} from 'react';

import {
  AUTOSAVE_VERSION,
  autosavePreview,
  type AutosaveSnapshot,
  restoreSnapshotMedia,
  toAutosaveMedia,
  toAutosaveOverride,
  useComposerAutosave,
} from '../../../lib/composer/autosave';
import {withoutRenewableAudio} from '../../../lib/composer/instagramSettings';
import {readWorkspaceItem, writeWorkspaceItem} from '../../../lib/composer/browserStorage';
import {
  customize as customizeState,
  discardCustomization,
  dropGroupCovers,
  initialState,
  isCustomizing,
  isSharedStep,
  materialize,
  networkGroups as groupsOf,
  normalizeGroups,
  resolvedDestination,
  selectedAccounts as selectedOf,
  setGroupOverride,
  toggleAccount,
  type CompositionState,
} from '../../../lib/composer/composition';
import {accountsWithoutSlots, composerTimezone, restoreSchedule, useComposerSchedule, utcToWallClock} from '../../../lib/composer/schedule';
import type {ComposerAccount, ComposerInitialDraft, ComposerInitialPost, ComposerScheduleMode, MediaItem, NetworkGroup, PostComposition} from '../../../lib/composer/types';
import {type GuardRouter, useComposerUnsavedChanges} from '../../../lib/composer/unsavedChanges';
import {type ComposerIssue, remaining, useComposerValidation} from '../../../lib/composer/validation';
import {useTranslation} from '../../../lib/i18n';
import {uploadLimits} from '../../../lib/media/mediaType';
import {LabelFilterPopover} from '../LabelFilterPopover';
import {LabelBadge} from '../LabelBadge';
import {ComposerAccountChip, ComposerAccountStack} from './ComposerAccountChip';
import {ComposerAccountOptions, NETWORK_LABELS} from './ComposerAccountOptions';
import {ComposerEditorToolbar} from './ComposerEditorToolbar';
import {ComposerNetworkCard} from './ComposerNetworkCard';
import {ComposerSchedulePicker} from './ComposerSchedulePicker';
import {trackComposerOpen} from './composerStore';
import {ResumeUnfinishedPostDialog} from './ResumeUnfinishedPostDialog';

/** What the later tasks plug into the shell: D4 the network settings and previews, D5 the media tray, D6 the side panels. */
export interface ComposerSlotContext {
  state: CompositionState;
  accounts: ComposerAccount[];
  /** The group a card is open for, or null on the shared step. */
  group: NetworkGroup | null;
  setContent: (value: string) => void;
  /** Applies a change to the composition (the media tray and the network settings write through it). */
  update: (fn: (current: CompositionState, accounts: ComposerAccount[]) => CompositionState) => void;
  /** The text, post type, meta and media the open card (or the shared step) shows. */
  destination: {content: string; content_type: string; meta: Record<string, unknown>; media: MediaItem[]} | null;
  /** Writes the media of the open card, or of the shared step. */
  setMedia: (items: MediaItem[]) => void;
  /** Writes the meta of the open network (every channel of its card). */
  setMeta: (meta: Record<string, unknown>) => void;
  /** Writes the post type of the open network (every channel of its card). */
  setContentType: (contentType: string) => void;
  /** The rule violations of the channels of the open card. */
  issues: ComposerIssue[];
  disabled: boolean;
  workspaceId?: string;
  userId?: string;
  canManageAccounts: boolean;
  /** Saves the post as a draft, then leaves for the channel's Facebook connection (music needs it). */
  linkFacebook: (account: ComposerAccount) => void;
  /** The channels of the post whose edits go with them: the types of the card, for the media editor's rules. */
  contentTypes: string[];
  /** Tells the shell a media upload is running or failed (it blocks closing and saving). */
  reportUploads: (key: string, status: {busy: boolean; failed: boolean}) => void;
}
export interface ComposerSlots {
  /** D5: the media tray (and its uploader) of the shared step or of one card. */
  mediaTray?: (context: ComposerSlotContext) => ReactNode;
  /** D4: the settings of the open network (Instagram's options). */
  networkSettings?: (context: ComposerSlotContext & {group: NetworkGroup}) => ReactNode;
  /** D6: the templates panel (shows the "Templates" button when given). */
  templatesPanel?: (context: ComposerSlotContext & {close: () => void; insert: (text: string) => void}) => ReactNode;
  /** D6: the writing assistant panel (shows the assistant button when given and `aiEnabled`). */
  assistantPanel?: (context: ComposerSlotContext & {close: () => void; insert: (text: string) => void; replace: (text: string) => void}) => ReactNode;
  /** F: the toolbar's media button: the upload and the external sources (Giphy, Unsplash, Google, Canva). */
  mediaMenu?: (context: ComposerSlotContext) => ReactNode;
  /** D5: files pasted or dropped on a text box; true when the card's tray took them. */
  pasteFiles?: (context: ComposerSlotContext, files: File[]) => boolean;
  /** D4: the network previews; the shell shows the text as plain preview cards without it. */
  preview?: (context: ComposerSlotContext & {previewAccountId: string | null}) => ReactNode;
}

export interface PostComposerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId?: string;
  userId?: string;
  socialAccounts: ComposerAccount[];
  initialPost?: ComposerInitialPost | null;
  /** A member who needs approval never publishes directly: no "Now", and scheduling reads "Request approval" (default true). */
  canPublishDirectly?: boolean;
  initialDraft?: ComposerInitialDraft | null;
  postId?: string | null;
  openAssistant?: boolean;
  labels?: PostCardLabel[];
  signatures?: SignatureDto[];
  initialDate?: string | null;
  initialAccountIds?: string[];
  initialQueueSlot?: string | null;
  submitting?: boolean;
  /** `features.ai.enabled` of `GET /config`: the AI buttons do not exist without it. */
  aiEnabled?: boolean;
  userTimezone?: string;
  canManageAccounts?: boolean;
  /** A file is still uploading (D5): closing an edited post asks first and saving waits. */
  uploading?: boolean;
  /** A file failed to upload (D5): scheduling waits until it is retried or removed. */
  uploadFailed?: boolean;
  /** The server's message for the last save (shown above the channels). */
  error?: string | null;
  /** Reading the live data of the composer failed. */
  loadFailed?: boolean;
  onRetryLoad?: () => void;
  onConnectChannel?: () => void;
  /** Where music leads once the post is saved as a draft: the channel's Facebook connection. */
  onLinkFacebook?: (account: ComposerAccount) => void;
  fetchTakenSlots?: (channelId: string, from: string, to: string) => Promise<string[]>;
  onSubmit: (composition: PostComposition, createAnother: boolean, onSaved: () => void) => void;
  slots?: ComposerSlots;
  router?: GuardRouter;
  now?: () => Date;
}

const NO_LABELS: PostCardLabel[] = [];
const NO_SIGNATURES: SignatureDto[] = [];

const scheduleTitle = (mode: ComposerScheduleMode): string => (mode === 'next' ? 'Next available' : mode === 'top' ? 'Prioritize' : mode === 'now' ? 'Now' : 'Set date and time');
const scheduleDescription = (mode: ComposerScheduleMode): string =>
  mode === 'next' ? 'Add after the posts already in the queue.' : mode === 'top' ? 'Put this post at the top of the queue.' : mode === 'now' ? 'Publish your post right away.' : 'Choose a specific time to publish.';

/**
 * The post composer (stage 4, D3): channels with search, the shared text and per-network text, labels, signatures,
 * the schedule menu, validation with the rules the API runs, a draft kept in this browser, and the guard that asks before an
 * edited post is lost. Port of TryPost's `PostComposerDialog.vue`; the media tray, network settings and side panels plug in
 * through `slots` (D4 to D6).
 */
export function PostComposerDialog(props: PostComposerDialogProps) {
  const {open, onOpenChange, workspaceId, userId, socialAccounts, initialPost = null, initialDraft = null, postId = null, labels = NO_LABELS, signatures = NO_SIGNATURES, aiEnabled = false, userTimezone = 'UTC', slots = {}, submitting = false, now, canPublishDirectly = true} = props;
  const {t} = useTranslation();
  const nextRouter = useRouter();
  const router = props.router ?? (nextRouter as unknown as GuardRouter);
  const editingSavedPost = Boolean(initialPost || postId);

  const [state, setStateRaw] = useState<CompositionState>(() => {
    let initial = initialState({initialPost, initialDraft});
    // A saved time is a UTC instant; the composer holds it as the wall clock of the channel's zone (the zone it shows and takes times in).
    const savedAt = initial.scheduledAt;
    if (savedAt && /(Z|[+-]\d{2}:?\d{2})$/.test(savedAt)) {
      const own = initialPost ? socialAccounts.filter(account => account.id === initialPost.social_account_id) : [];
      initial = {...initial, scheduledAt: utcToWallClock(savedAt, composerTimezone(own, userTimezone))};
    }
    if (!initialPost && props.initialDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(props.initialDate)) initial = {...initial, scheduledAt: `${props.initialDate}T09:00`};
      else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(props.initialDate)) initial = {...initial, scheduledAt: props.initialDate.slice(0, 16)};
    }
    if (!initialPost) for (const id of props.initialAccountIds ?? []) initial = toggleAccount(initial, socialAccounts, id);
    return initial;
  });
  const update = useCallback((fn: (current: CompositionState, accounts: ComposerAccount[]) => CompositionState) => setStateRaw(current => fn(current, socialAccounts)), [socialAccounts]);
  const setScheduledAt = useCallback((scheduledAt: string) => setStateRaw(current => ({...current, scheduledAt})), []);

  const selected = selectedOf(state, socialAccounts);
  const groups = groupsOf(state, socialAccounts);
  const customizing = isCustomizing(state, socialAccounts);
  const sharedStep = isSharedStep(state, socialAccounts);
  const singleChannel = selected.length === 1;

  const schedule = useComposerSchedule({accounts: selected, userId, initialPost, scheduledAt: state.scheduledAt, setScheduledAt, userTimezone});
  // A member who needs approval never starts on "Now": it moves to the queue, or to a custom time when a channel has no posting times.
  useEffect(() => {
    if (canPublishDirectly || schedule.mode !== 'now') return;
    if (!schedule.selectMode('next')) schedule.setMode('custom');
  }, [canPublishDirectly, schedule.mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const validation = useComposerValidation(state, selected, schedule.mode, schedule.scheduledInstant);

  const [openGroupKey, setOpenGroupKey] = useState<string | null>(null);
  const [previewAccountId, setPreviewAccountId] = useState<string | null>(null);
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [accountSearch, setAccountSearch] = useState('');
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false);
  const [schedulePanel, setSchedulePanel] = useState<'menu' | 'picker'>('menu');
  const [createAnother, setCreateAnother] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  // Every media tray (the shared one, one per card) reports its uploads here; a running or failed one blocks closing and saving.
  const [trayUploads, setTrayUploads] = useState<Record<string, {busy: boolean; failed: boolean}>>({});
  const reportUploads = useCallback((key: string, status: {busy: boolean; failed: boolean}) => setTrayUploads(current => (current[key]?.busy === status.busy && current[key]?.failed === status.failed ? current : status.busy || status.failed ? {...current, [key]: status} : Object.fromEntries(Object.entries(current).filter(([other]) => other !== key)))), []);
  const uploading = Boolean(props.uploading) || Object.values(trayUploads).some(status => status.busy);
  const uploadFailed = Boolean(props.uploadFailed) || Object.values(trayUploads).some(status => status.failed);
  const [confirmingBack, setConfirmingBack] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [sidePanel, setSidePanel] = useState<'templates' | 'assistant' | 'preview'>(props.openAssistant ? 'assistant' : 'preview');
  const [mobileView, setMobileView] = useState<'edit' | 'preview'>('edit');
  const [availableLabels, setAvailableLabels] = useState<PostCardLabel[]>(labels);
  const [availableSignatures, setAvailableSignatures] = useState<SignatureDto[]>(signatures);
  // New labels or signatures from outside replace the lists (state adjusted while rendering, not in an effect).
  const [seenLabels, setSeenLabels] = useState(labels);
  if (seenLabels !== labels) {
    setSeenLabels(labels);
    setAvailableLabels(labels);
  }
  const [seenSignatures, setSeenSignatures] = useState(signatures);
  if (seenSignatures !== signatures) {
    setSeenSignatures(signatures);
    setAvailableSignatures(signatures);
  }

  useEffect(() => trackComposerOpen(open), [open]);

  // The open card follows the selection: a removed network hands it to the first one left.
  const currentGroup = groups.find(group => group.key === openGroupKey) ?? groups[0] ?? null;
  const selectionKey = `${state.selectedAccountIds.join(',')}|${socialAccounts.length}`;
  const [seenSelection, setSeenSelection] = useState<string | null>(null);
  if (seenSelection !== selectionKey) {
    setSeenSelection(selectionKey);
    if (!groups.some(group => group.key === openGroupKey)) setOpenGroupKey(groups[0]?.key ?? null);
    if (!currentGroup?.accounts.some(account => account.id === previewAccountId)) setPreviewAccountId(currentGroup?.anchor.id ?? null);
  }

  const openNetwork = (key: string, accountId: string | null = null) => {
    setOpenGroupKey(key);
    setPreviewAccountId(accountId ?? groups.find(group => group.key === key)?.anchor.id ?? null);
  };

  // --- recently used channels -------------------------------------------------------------------------------------
  const recentIds = userId && workspaceId ? ((readWorkspaceItem(userId, workspaceId, 'composer.lastUsedAccounts') as string[] | undefined) ?? []) : [];
  const recentlyUsed = socialAccounts.filter(account => recentIds.includes(account.id));
  const rememberAccounts = (ids: string[]) => userId && workspaceId && writeWorkspaceItem(userId, workspaceId, 'composer.lastUsedAccounts', ids);

  // --- channels --------------------------------------------------------------------------------------------------
  const selectAccount = (account: ComposerAccount) => {
    const wasSelected = state.selectedAccountIds.includes(account.id);
    update((current, accounts) => toggleAccount(current, accounts, account.id, Boolean(initialPost)));
    if (!wasSelected) openNetwork(account.platform, account.id);
  };
  const selectAccounts = (list: ComposerAccount[]) => {
    if (initialPost) return;
    const all = list.every(account => state.selectedAccountIds.includes(account.id));
    update((current, accounts) => list.reduce((next, account) => (next.selectedAccountIds.includes(account.id) === all ? toggleAccount(next, accounts, account.id) : next), current));
    if (!all && list[0]) openNetwork(list[0].platform, list[0].id);
  };

  // --- text ------------------------------------------------------------------------------------------------------
  const contentOf = (group: NetworkGroup | null): string => (group && !sharedStep ? resolvedDestination(state, group.anchor).content : state.content);
  const writeContent = (group: NetworkGroup | null, value: string) =>
    update((current, accounts) => {
      if (!group || isSharedStep(current, accounts)) return {...current, content: value};
      return setGroupOverride(current, accounts, group.key, 'content', value);
    });
  const appendSignature = (signature: {content: string}, group: NetworkGroup | null) => {
    const current = contentOf(group);
    writeContent(group, `${current}${current.trim() ? '\n\n' : ''}${signature.content}`);
  };
  const saveSignature = (signature: SignatureDto) => setAvailableSignatures(list => [signature, ...list.filter(existing => existing.id !== signature.id)]);
  const addLabel = (label: PostCardLabel) => {
    setAvailableLabels(list => (list.some(({id}) => id === label.id) ? list : [...list, label]));
    update(current => ({...current, labelIds: [...current.labelIds, label.id]}));
  };
  const selectedLabels = availableLabels.filter(label => state.labelIds.includes(label.id));

  const customizeNetworks = () => {
    update((current, accounts) => customizeState(current, accounts));
    if (groups[0]) openNetwork(groups[0].key);
  };
  const goBackToSharedStep = () => {
    update(current => discardCustomization(current));
    setConfirmingBack(false);
  };

  // --- schedule and submit --------------------------------------------------------------------------------------
  const withoutSlots = accountsWithoutSlots(selected);
  const isBatch = !postId && selected.length > 1;
  const movesToDrafts = initialPost?.status === 'scheduled' || initialPost?.status === 'pending_approval';
  const canSubmit = selected.length > 0 && !submitting && !uploading && !uploadFailed;
  const blocking = schedule.mode === 'custom' && !state.scheduledAt ? null : validation.blocking;
  const customWithoutTime = schedule.mode === 'custom' && !state.scheduledAt;

  const queue = schedule.mode === 'next' || schedule.mode === 'top' ? schedule.mode : null;
  // A track's title, cover and preview link are renewed by Instagram after the post opens; that is not a change the user made.
  const snapshotForGuard = () => {
    const submission = materialize(state, selected, 'scheduled', queue);
    return JSON.stringify({submission: {...submission, destinations: submission.destinations.map(destination => ({...destination, meta: withoutRenewableAudio(destination.meta)}))}, scheduleMode: schedule.mode});
  };
  const closeComposer = () => onOpenChange(false);

  const autosaveEnabled = !initialPost && !postId && !initialDraft;
  const autosave = useComposerAutosave(userId, workspaceId);
  const retention = uploadLimits().upload_retention_hours;
  const resumeInfo = autosavePreview(autosave.saved, socialAccounts, retention, now?.());
  const [resumeOpen, setResumeOpen] = useState(() => autosaveEnabled && Boolean(resumeInfo.preview || resumeInfo.accounts.length || resumeInfo.mediaCount));

  const unsaved = useComposerUnsavedChanges({router, editingSavedPost, isOpen: () => open, close: closeComposer, snapshot: snapshotForGuard, ready: selected.length === state.selectedAccountIds.length, uploading: () => uploading});
  const close = () => unsaved.guard(closeComposer);

  const compositionIsEmpty = !state.content.trim() && state.media.length === 0 && state.selectedAccountIds.length === 0 && state.labelIds.length === 0;
  useEffect(() => {
    if (!autosaveEnabled || resumeOpen || submitting) return;
    if (compositionIsEmpty) {
      autosave.clear();
      return;
    }
    const snapshot: AutosaveSnapshot = {
      version: AUTOSAVE_VERSION,
      savedAt: new Date().toISOString(),
      content: state.content,
      overrides: Object.fromEntries(Object.entries(state.overrides).map(([id, override]) => [id, toAutosaveOverride(override)])),
      accountIds: [...state.selectedAccountIds],
      media: state.media.map(toAutosaveMedia),
      labelIds: [...state.labelIds],
      scheduleMode: schedule.chosen ? schedule.mode : null,
      scheduledAt: schedule.chosen && schedule.mode === 'custom' ? schedule.scheduledInstant || null : null,
    };
    autosave.save(snapshot);
  }, [state, schedule.mode, schedule.chosen, schedule.scheduledInstant, resumeOpen, submitting]); // eslint-disable-line react-hooks/exhaustive-deps

  const resume = () => {
    const snapshot = autosave.saved;
    setResumeOpen(false);
    if (!snapshot) return;
    const restored = restoreSnapshotMedia(snapshot, retention, now?.());
    const ids = snapshot.accountIds.filter(id => socialAccounts.some(account => account.id === id));
    let next: CompositionState = {...initialState(), content: snapshot.content, media: restored.media, labelIds: snapshot.labelIds.filter(id => labels.some(label => label.id === id)), selectedAccountIds: ids, overrides: Object.fromEntries(Object.entries(restored.overrides).filter(([id]) => ids.includes(id)))};
    // A single channel's own text is the post text; several channels keep what each one wrote.
    next = normalizeGroups(next, socialAccounts);
    const channels = ids.map(id => socialAccounts.find(account => account.id === id)).filter((account): account is ComposerAccount => Boolean(account));
    const restoredSchedule = restoreSchedule(snapshot, accountsWithoutSlots(channels).length > 0, schedule.timezone, now?.());
    if (restoredSchedule?.wallClock) next = {...next, scheduledAt: restoredSchedule.wallClock};
    setStateRaw(next);
    const [first] = groupsOf(next, socialAccounts);
    if (first) openNetwork(first.key);
    if (restoredSchedule) {
      schedule.setChosen(true);
      schedule.setMode(restoredSchedule.mode);
    }
  };

  const submit = (status: PostComposition['status'], onSaved?: () => void): boolean => {
    if (!canSubmit || (status !== 'draft' && blocking)) return false;
    const composition = materialize(state, selected, status, status === 'scheduled' ? queue : null);
    if (status === 'scheduled' && !queue) {
      if (!schedule.scheduledInstant) return false;
      composition.scheduled_at = schedule.scheduledInstant;
      if (props.initialQueueSlot && schedule.scheduledInstant === new Date(props.initialQueueSlot).toISOString() && singleChannel && selected[0]?.id === props.initialAccountIds?.[0]) composition.queue_slot = schedule.scheduledInstant;
    }
    rememberAccounts(state.selectedAccountIds);
    autosave.flush();
    props.onSubmit(composition, !postId && createAnother, () => {
      // Saved: the unfinished post of this browser is no longer unfinished.
      autosave.clear();
      unsaved.markSaved();
      onSaved?.();
    });
    return true;
  };
  const submitSelected = () => submit(schedule.mode === 'now' ? 'publishing' : 'scheduled');

  const submitLabel = isBatchLabel();
  function isBatchLabel(): string {
    if (!canPublishDirectly) return t('Request approval');
    if (schedule.isQueueMode && !postId) return isBatch ? t('Add {count} to queue', {count: selected.length}) : t('Add to queue');
    if (!canPublishDirectly) return t('Request approval');
    if (schedule.mode === 'now') return isBatch ? t('Publish posts') : t('Publish now');
    return isBatch ? t('Schedule posts') : t('Schedule');
  }
  const draftLabel = movesToDrafts ? t('Move to Drafts') : isBatch ? t('Save drafts') : t('Save draft');
  const scheduleDateLabel = schedule.mode === 'custom' && state.scheduledAt ? new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC'}).format(new Date(`${state.scheduledAt}:00.000Z`)) : null;
  const scheduleTriggerLabel = scheduleDateLabel ?? (schedule.isQueueMode ? (schedule.mode === 'next' ? t('Next available') : t('Prioritize')) : t('Now'));
  const TriggerIcon = schedule.mode === 'custom' && state.scheduledAt ? Pin : schedule.isQueueMode ? CalendarClock : Send;
  const triggerIconName = schedule.mode === 'custom' && state.scheduledAt ? 'pin' : schedule.isQueueMode ? 'calendar-clock' : 'send';

  // Opening the schedule menu starts on the picker when a moment is already set (state adjusted while rendering).
  const [wasMenuOpen, setWasMenuOpen] = useState(scheduleMenuOpen);
  if (wasMenuOpen !== scheduleMenuOpen) {
    setWasMenuOpen(scheduleMenuOpen);
    if (scheduleMenuOpen) setSchedulePanel(schedule.mode === 'custom' && state.scheduledAt ? 'picker' : 'menu');
  }

  const linkFacebook = (account: ComposerAccount) => {
    if (!uploading && !uploadFailed) {
      setLinkError(null);
      // A scheduled post stays scheduled (never published now by this detour); anything else is saved as a draft.
      const keepsSchedule = Boolean(initialPost) && initialPost?.status === 'scheduled' && schedule.mode !== 'now' && !blocking;
      submit(keepsSchedule ? 'scheduled' : 'draft', () => props.onLinkFacebook?.(account));
    } else setLinkError(t("This post can't be saved yet. Wait for uploads to finish and fix what's highlighted, then try again."));
  };
  const slotContext = (group: NetworkGroup | null): ComposerSlotContext => {
    const destination = group ? resolvedDestination(state, group.anchor) : null;
    const owners = group ? group.accounts : [];
    return {
      state,
      accounts: socialAccounts,
      group,
      setContent: value => writeContent(group, value),
      update,
      destination: destination ? {content: destination.content, content_type: destination.content_type, meta: destination.meta, media: destination.media} : null,
      setMedia: items => update((current, accounts) => (group ? setGroupOverride(current, accounts, group.key, 'media', items) : {...current, media: items})),
      setMeta: meta => group && update((current, accounts) => setGroupOverride(current, accounts, group.key, 'meta', meta)),
      setContentType: contentType => group && update((current, accounts) => setGroupOverride(current, accounts, group.key, 'content_type', contentType)),
      issues: owners.flatMap(account => validation.byAccount[account.id] ?? []),
      disabled: submitting,
      workspaceId,
      userId,
      canManageAccounts: Boolean(props.canManageAccounts),
      linkFacebook,
      contentTypes: group ? group.accounts.map(account => resolvedDestination(state, account).content_type) : [],
      reportUploads,
    };
  };
  const accountName = (account: ComposerAccount) => account.display_label || account.display_name || account.username;
  const withoutSlotsLabel = withoutSlots.map(accountName).join(', ');

  const renderCard = (group: NetworkGroup | null) => {
    const destination = group ? resolvedDestination(state, group.anchor) : null;
    const accountsOfCard = group ? group.accounts : [];
    const left = group && destination ? remaining(group.anchor, destination.content) : null;
    const prefix = group ? `composer-${group.anchor.id}` : 'composer-base';
    const issues = accountsOfCard.flatMap(account => validation.byAccount[account.id] ?? []).map(issue => issue.message);
    return (
      <ComposerNetworkCard
        key={group?.key ?? 'base'}
        data-testid={group ? 'composer-customization' : 'composer-base'}
        testIdPrefix={prefix}
        captionTestId={group ? `composer-caption-${group.anchor.id}` : 'composer-base-content'}
        platform={group?.platform}
        content={group ? (destination?.content ?? '') : state.content}
        contentType={destination?.content_type}
        contentTypeOptions={group && derivesFromMedia(group.platform) ? undefined : group?.anchor.content_types}
        remaining={left ?? undefined}
        issues={[...new Set(issues)]}
        onContent={value => writeContent(group, value)}
        onContentType={value => group && update((current, accounts) => dropGroupCovers(setGroupOverride(current, accounts, group.key, 'content_type', value), accounts, group.key))}
        onPaste={event => {
          const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
          if (files.length > 0 && slots.pasteFiles?.(slotContext(group), files)) event.preventDefault();
        }}
        onDrop={event => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (files.length > 0 && slots.pasteFiles?.(slotContext(group), files)) event.preventDefault();
        }}
        media={slots.mediaTray?.(slotContext(group))}
        settings={group ? slots.networkSettings?.({...slotContext(group), group}) : undefined}
        toolbar={
          <ComposerEditorToolbar
            testIdPrefix={prefix}
            workspaceId={workspaceId}
            signatures={availableSignatures}
            onSelectEmoji={emoji => writeContent(group, `${contentOf(group)}${emoji}`)}
            onSelectSignature={signature => appendSignature(signature, group)}
            onSaveSignature={saveSignature}
            extra={slots.mediaMenu?.(slotContext(group))}
          />
        }
      />
    );
  };

  const showSidePanel = (panel: 'templates' | 'assistant' | 'preview') => {
    setSidePanel(panel);
    // On a phone every panel takes the editor's place (TryPost opens a sheet); the Edit button brings the editor back.
    setMobileView('preview');
  };
  /** The text a panel adds goes after what the open card (or the shared step) already says, one blank line apart. */
  const appendToCard = (text: string) => writeContent(sharedStep ? null : currentGroup, contentOf(sharedStep ? null : currentGroup).trim() ? `${contentOf(sharedStep ? null : currentGroup)}\n\n${text}` : text);
  const previewAccount = selected.find(account => account.id === previewAccountId) ?? selected[0];
  const previewDestination = previewAccount ? resolvedDestination(state, previewAccount) : null;
  const panelButton = (panel: 'templates' | 'assistant' | 'preview', testId: string, icon: ReactNode, label: string, extra = '') => (
    <Button type="button" variant="ghost" aria-pressed={sidePanel === panel} data-testid={testId} className={`${extra} ${sidePanel === panel ? 'bg-primary/10 text-primary' : 'text-neutral-500'}`} onClick={() => showSidePanel(panel)}>
      {icon}<span className="max-lg:sr-only">{label}</span>
    </Button>
  );

  const scheduleMenu = (
    <div className="space-y-0.5" data-testid="composer-schedule-menu">
      {(['next', 'top', 'now', 'custom'] as const).filter(mode => canPublishDirectly || mode !== 'now').map(mode => {
        const disabled = (mode === 'next' || mode === 'top') && schedule.queueBlocked;
        return (
          <div key={mode} className="group/option relative" data-testid={`composer-schedule-row-${mode}`}>
            <button
              type="button"
              data-testid={`composer-schedule-${mode}`}
              aria-pressed={schedule.mode === mode}
              disabled={disabled}
              title={disabled ? t('No posting times for {channels}. Add posting times to use the queue.', {channels: withoutSlotsLabel}) : undefined}
              onClick={() => {
                if (mode === 'custom') return setSchedulePanel('picker');
                if (schedule.selectMode(mode)) setScheduleMenuOpen(false);
              }}
              className={`w-full space-y-1 rounded-md py-2 pl-3 pr-11 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 ${schedule.mode === mode ? 'bg-primary/10 text-primary' : 'hover:bg-neutral-100'}`}
            >
              <span className="flex items-center gap-1 font-medium">{schedule.mode === mode ? <Check className="size-4 shrink-0" /> : <span className="size-4 shrink-0" aria-hidden="true" />}{t(scheduleTitle(mode))}</span>
              <span className="block pl-5">{t(scheduleDescription(mode))}</span>
            </button>
            <button
              type="button"
              data-testid={`composer-schedule-default-${mode}`}
              aria-pressed={schedule.defaultAction === mode}
              aria-label={t('Set as default posting action: {option}.', {option: t(scheduleTitle(mode))})}
              title={t('Set as default posting action: {option}.', {option: t(scheduleTitle(mode))})}
              onClick={event => {
                event.stopPropagation();
                schedule.setDefaultPostAction(mode);
              }}
              className={`absolute right-2 top-2 flex size-6 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 ${schedule.defaultAction === mode ? 'opacity-100' : 'opacity-0 group-hover/option:opacity-100 focus-visible:opacity-100'}`}
            >
              <Star className={`size-4 ${schedule.defaultAction === mode ? 'fill-current' : ''}`} />
            </button>
          </div>
        );
      })}
      {schedule.queueBlocked && (
        <div data-testid="composer-queue-hint" className="mt-2 space-y-1 border-t px-3 pb-1 pt-3 text-xs text-neutral-500">
          <p>{t('Add posting times to use the queue.')}</p>
          {withoutSlots.length === 1 ? (
            <Link href={`/settings?tab=social&channel=${withoutSlots[0]!.id}`} data-testid="composer-queue-manage-slots" className="font-medium text-neutral-900 underline underline-offset-2">{t('Manage posting times')}</Link>
          ) : (
            <p>{t('No posting times: {channels}', {channels: withoutSlotsLabel})}</p>
          )}
        </div>
      )}
    </div>
  );

  const picker = (
    <ComposerSchedulePicker
      key={schedule.timezone}
      value={state.scheduledAt}
      timezone={schedule.timezone}
      postingSchedule={singleChannel ? ((selected[0]?.posting_schedule as never) ?? null) : null}
      channelId={singleChannel ? selected[0]!.id : null}
      ignoredInstant={initialPost?.scheduled_at ?? undefined}
      fetchTakenSlots={props.fetchTakenSlots}
      now={now}
      onBack={() => setSchedulePanel('menu')}
      onConfirm={wallClock => {
        schedule.confirmScheduledAt(wallClock);
        setScheduleMenuOpen(false);
      }}
    />
  );

  return (
    <>
      <Dialog open={open} onOpenChange={next => (next ? onOpenChange(true) : close())}>
        <DialogContent
          data-testid="post-composer-dialog"
          aria-describedby={undefined}
          className={`flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none ${expanded ? '' : 'sm:h-[min(100dvh-3rem,888px)] sm:w-[min(1280px,100vw-3rem)] sm:rounded-xl'}`}
          onPointerDownCapture={unsaved.markInteracted}
          onKeyDownCapture={unsaved.markInteracted}
          onPasteCapture={unsaved.markInteracted}
          onDragEnterCapture={unsaved.markInteracted}
        >
          <header data-testid="composer-header" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:min-h-16 sm:py-4 sm:pl-8 sm:pr-14 lg:flex-nowrap">
            <div className="flex min-w-0 items-center gap-3">
              {customizing && (
                <Button type="button" variant="ghost" size="icon" data-testid="composer-back" aria-label={t('Back')} onClick={() => setConfirmingBack(true)}><ArrowLeft className="size-4" /></Button>
              )}
              <DialogTitle className="font-sans text-base">{initialPost ? t('Edit Post') : t('Create a new post')}</DialogTitle>
              {workspaceId && (
                <LabelFilterPopover
                  workspaceId={workspaceId}
                  labels={availableLabels}
                  selectedIds={state.labelIds}
                  onSelectedIdsChange={ids => update(current => ({...current, labelIds: ids}))}
                  showUntagged={false}
                  align="start"
                  testId="composer-label"
                  onCreated={addLabel}
                  renderTrigger={() => (
                    <Button type="button" variant="outline" className="max-w-72 max-sm:max-w-40" data-testid="composer-tags-trigger">
                      <Tag className="size-4 shrink-0" data-testid="composer-tags-icon" />
                      {selectedLabels.length === 0 ? (
                        <span className="max-sm:sr-only">{t('Labels')}</span>
                      ) : (
                        <span className="flex min-w-0 items-center gap-1" data-testid="composer-tags-chips">
                          {selectedLabels.slice(0, 2).map(label => <LabelBadge key={label.id} label={label} data-testid="composer-tags-chip" />)}
                          {selectedLabels.length > 2 && <span className="text-xs text-neutral-500" data-testid="composer-tags-more">+{selectedLabels.length - 2}</span>}
                        </span>
                      )}
                      <ChevronDown className="size-4 shrink-0 text-neutral-500" />
                    </Button>
                  )}
                />
              )}
            </div>
            <div className="ml-auto flex min-w-0 items-center justify-end gap-1 sm:gap-2">
              {slots.templatesPanel && panelButton('templates', 'composer-templates-toggle', <LayoutTemplate className="size-4" />, t('Templates'), 'max-lg:w-8 max-lg:px-0')}
              {aiEnabled && slots.assistantPanel && panelButton('assistant', 'composer-ai-assistant', <Wand2 className="size-4" />, t('AI Assistant'), 'max-lg:w-8 max-lg:px-0')}
              {panelButton('preview', 'composer-preview-toggle', <Eye className="size-4" />, t('Preview'), 'max-lg:hidden')}
              <Button type="button" variant="ghost" size="icon" className="max-sm:hidden" data-testid="composer-expand-dialog" aria-label={expanded ? t('Exit full screen') : t('Expand dialog')} onClick={() => setExpanded(value => !value)}>
                {expanded ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
              </Button>
              <Button type="button" variant="ghost" size="icon" data-testid="composer-close" aria-label={t('Close')} onClick={close}><X className="size-4" /></Button>
            </div>
          </header>
          <DialogDescription className="sr-only">{t('Post content')}</DialogDescription>

          <div className="flex min-h-0 flex-1">
            <div data-testid="composer-editor-column" className={`flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:px-8 ${mobileView === 'preview' ? 'max-lg:hidden' : ''}`}>
              {linkError && <p data-testid="composer-link-error" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{linkError}</p>}
              {props.error && <p data-testid="composer-errors" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">{props.error}</p>}
              {props.loadFailed && (
                <div role="alert" data-testid="composer-live-data-failed" className="mx-auto flex w-full max-w-[744px] items-center justify-between gap-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700">
                  <p>{t('Could not load the post composer.')}</p>
                  <Button type="button" size="sm" variant="outline" data-testid="composer-live-data-retry" onClick={props.onRetryLoad}>{t('Try again')}</Button>
                </div>
              )}

              <div className="relative mx-auto flex min-h-12 w-full max-w-[744px] shrink-0 items-center gap-2">
                <div data-testid="composer-accounts" className="flex min-w-0 gap-4 overflow-x-auto py-3 pr-3 empty:hidden">
                  {selected.map(account => (
                    <ComposerAccountChip key={account.id} account={account} active={previewAccountId === account.id} removable={!initialPost} onFocus={() => openNetwork(account.platform, account.id)} onRemove={() => selectAccount(account)} />
                  ))}
                </div>
                {!initialPost && (
                  <Popover open={accountPickerOpen} onOpenChange={setAccountPickerOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="outline" size={selected.length ? 'icon' : 'default'} className="shrink-0" aria-label={t('Select Platforms')} data-testid="composer-add-account">
                        <Plus className="size-4" />
                        {selected.length === 0 && <span>{t('Channels')}</span>}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-[min(380px,calc(100vw-2rem))] p-3">
                      {socialAccounts.length === 0 ? (
                        <div className="flex flex-col items-center gap-3 py-4 text-center" data-testid="composer-accounts-empty">
                          <p className="text-sm font-medium">{t('No channels found.')}</p>
                          {props.canManageAccounts && <Button type="button" size="sm" data-testid="composer-accounts-connect" onClick={props.onConnectChannel}><Plus className="size-4" />{t('Connect channel')}</Button>}
                        </div>
                      ) : (
                        <ComposerAccountOptions accounts={socialAccounts} selectedIds={state.selectedAccountIds} search={accountSearch} onSearch={setAccountSearch} onToggle={selectAccount} onToggleAll={selectAccounts} />
                      )}
                    </PopoverContent>
                  </Popover>
                )}
                {selected.length === 0 && socialAccounts.length > 1 && (
                  <>
                    {recentlyUsed.length > 0 && (
                      <Button type="button" variant="outline" className="shrink-0 border-dashed" data-testid="composer-last-used" onClick={() => selectAccounts(recentlyUsed)}>
                        {t('Last used')}<ComposerAccountStack accounts={recentlyUsed} />
                      </Button>
                    )}
                    <Button type="button" variant="outline" className="shrink-0 border-dashed" data-testid="composer-all-accounts" onClick={() => selectAccounts(socialAccounts)}>
                      {t('All')}<ComposerAccountStack accounts={socialAccounts} />
                    </Button>
                  </>
                )}
              </div>

              <div className="mx-auto flex w-full max-w-[744px] flex-1 flex-col gap-3">
                {groups.length === 0 || sharedStep ? renderCard(null) : currentGroup && renderCard(currentGroup)}
                {groups.length > 1 && !sharedStep && (
                  <div className="flex flex-wrap gap-2" data-testid="composer-network-tabs">
                    {groups.map(group => {
                      const count = group.accounts.flatMap(account => validation.byAccount[account.id] ?? []).length;
                      return (
                        <Button key={group.key} type="button" variant={group.key === currentGroup?.key ? 'default' : 'outline'} size="sm" data-testid={`composer-network-${group.key.toLowerCase()}`} onClick={() => openNetwork(group.key)}>
                          {NETWORK_LABELS[group.platform]}
                          {count > 0 && <span className="ml-1 text-xs text-red-600" data-testid={`composer-network-${group.key.toLowerCase()}-issues`}>{count === 1 ? t('{count} issue to fix', {count}) : t('{count} issues to fix', {count})}</span>}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <aside data-testid="composer-preview-panel" className={`w-[min(420px,40%)] shrink-0 overflow-y-auto border-l bg-neutral-50 p-4 ${mobileView === 'edit' ? 'max-lg:hidden' : 'max-lg:w-full max-lg:border-l-0'} ${sidePanel === 'preview' ? '' : 'lg:block'}`}>
              {sidePanel === 'templates' && slots.templatesPanel?.({...slotContext(sharedStep ? null : currentGroup), close: () => showSidePanel('preview'), insert: appendToCard})}
              {sidePanel === 'assistant' && aiEnabled && slots.assistantPanel?.({...slotContext(sharedStep ? null : currentGroup), close: () => showSidePanel('preview'), insert: appendToCard, replace: text => writeContent(sharedStep ? null : currentGroup, text)})}
              {sidePanel === 'preview' && (
                <div data-testid="composer-previews-scroll" className="space-y-3">
                  <h2 className="text-sm font-semibold" data-testid="composer-preview-label">{previewAccount ? t('{network} preview', {network: NETWORK_LABELS[previewAccount.platform]}) : t('Post previews')}</h2>
                  {slots.preview ? (
                    slots.preview({...slotContext(currentGroup), previewAccountId})
                  ) : previewAccount && previewDestination && (previewDestination.content.trim() || previewDestination.media.length > 0) ? (
                    <div data-testid="composer-preview-card" className="whitespace-pre-wrap rounded-xl border bg-white p-4 text-sm">{previewDestination.content}</div>
                  ) : (
                    <p data-testid="composer-empty-preview" className="text-sm text-neutral-500">{t('Your post preview will appear here.')}</p>
                  )}
                  <p className="text-xs text-neutral-500">{t('Previews are an approximation. Each network decides the final look of your post.')}</p>
                </div>
              )}
            </aside>
          </div>

          <div className="flex shrink-0 gap-2 border-t px-4 pt-2 lg:hidden" data-testid="composer-view-switch">
            <Button type="button" size="sm" variant={mobileView === 'edit' ? 'default' : 'outline'} onClick={() => setMobileView('edit')}>{t('Edit')}</Button>
            <Button type="button" size="sm" variant={mobileView === 'preview' ? 'default' : 'outline'} onClick={() => showSidePanel('preview')}>{t('Preview')}</Button>
          </div>

          <footer data-testid="composer-footer" className="flex shrink-0 flex-col gap-2 border-t px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:flex-row sm:items-center sm:px-6">
            <div className="flex flex-1 flex-wrap items-center gap-x-3.5 gap-y-1">
              {!postId && (
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                  <Checkbox checked={createAnother} data-testid="composer-create-another" onCheckedChange={value => setCreateAnother(value === true)} />
                  {t('Create another')}
                </label>
              )}
              <Button type="button" variant="ghost" data-testid="composer-save-draft" disabled={!canSubmit} onClick={() => submit('draft')}>{draftLabel}</Button>
              {uploadFailed && <p role="alert" data-testid="composer-upload-blocked" className="text-sm text-red-600">{t('Retry or remove the files that failed to upload.')}</p>}
            </div>
            {socialAccounts.length === 0 ? (
              <Button type="button" data-testid="composer-connect-channel" onClick={props.onConnectChannel}>{t('Connect a channel to post')}</Button>
            ) : (
              <Popover open={scheduleMenuOpen} onOpenChange={setScheduleMenuOpen}>
                <div className="flex items-center max-sm:w-full">
                  <PopoverTrigger asChild>
                    <Button type="button" variant="outline" className="rounded-l-xl rounded-r-none pl-3 pr-2" data-testid="composer-schedule-trigger">
                      <TriggerIcon className="size-4" data-testid="composer-schedule-trigger-icon" data-icon={triggerIconName} />
                      {scheduleTriggerLabel}
                      <ChevronUp className="size-4" data-testid="composer-schedule-trigger-chevron" />
                    </Button>
                  </PopoverTrigger>
                  {sharedStep ? (
                    <Button type="button" className="rounded-l-none rounded-r-xl max-sm:flex-1" data-testid="composer-next" onClick={customizeNetworks}>{t('Customize for each network')}<ArrowRight className="size-4" /></Button>
                  ) : (
                    <Button
                      type="button"
                      className="rounded-l-none rounded-r-xl max-sm:flex-1"
                      data-testid="composer-submit"
                      data-schedule-mode={schedule.mode}
                      disabled={!canSubmit || customWithoutTime}
                      aria-disabled={blocking ? 'true' : undefined}
                      title={blocking ? t('{issue} ({channel})', {issue: blocking.message, channel: selected.find(account => account.id === blocking.accountId)?.display_name || selected.find(account => account.id === blocking.accountId)?.username || ''}) : undefined}
                      onClick={submitSelected}
                    >
                      {(submitting || uploading) && <Loader2 className="size-4 animate-spin" />}
                      {submitLabel}
                    </Button>
                  )}
                </div>
                <PopoverContent align="end" side="top" className={schedulePanel === 'picker' ? 'w-[21rem] p-0' : 'w-80 p-3'}>
                  {schedulePanel === 'picker' ? picker : scheduleMenu}
                </PopoverContent>
              </Popover>
            )}
          </footer>
        </DialogContent>
      </Dialog>

      <ResumeUnfinishedPostDialog
        open={resumeOpen && open}
        accounts={resumeInfo.accounts}
        preview={resumeInfo.preview}
        mediaCount={resumeInfo.mediaCount}
        onOpenChange={next => !next && setResumeOpen(false)}
        onDiscard={() => {
          autosave.clear();
          setResumeOpen(false);
        }}
        onResume={resume}
      />

      <Dialog open={unsaved.confirming} onOpenChange={next => !next && unsaved.keepEditing()}>
        <DialogContent data-testid="composer-unsaved-dialog" className="sm:max-w-[512px]">
          <DialogHeader><DialogTitle className="font-sans text-base">{t('Discard changes?')}</DialogTitle><DialogDescription className="text-neutral-900">{t("Your changes to this post haven't been saved. If you leave now, they'll be lost.")}</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" data-testid="composer-unsaved-cancel" onClick={unsaved.keepEditing}>{t('Cancel')}</Button>
            <Button type="button" variant="destructive" data-testid="composer-unsaved-discard" onClick={unsaved.discard}>{t('Discard')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmingBack} onOpenChange={setConfirmingBack}>
        <DialogContent data-testid="composer-back-dialog" className="sm:max-w-[512px]">
          <DialogHeader><DialogTitle className="font-sans text-base">{t('You may lose your changes')}</DialogTitle><DialogDescription className="text-neutral-900">{t("Going back to the previous step will discard any changes you've made for each channel.")}</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" data-testid="composer-back-cancel" onClick={() => setConfirmingBack(false)}>{t('Cancel')}</Button>
            <Button type="button" variant="destructive" data-testid="composer-back-confirm" onClick={goBackToSharedStep}>{t('Go back')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export type {MediaItem};
