import {contentTypeForMedia, derivesFromMedia, type SocialNetwork} from '@plunk/shared';

import {isEditedMedia, replacedEdit, uneditedMedia, withMediaEdits, withoutCover, withoutOriginal} from './mediaEdits';
import type {ComposerAccount, DestinationDraft, DestinationOverride, MediaItem, NetworkGroup, PostComposition, QueuePosition} from './types';

/**
 * The composer's state machine (TryPost `usePostComposition`), as pure functions over an immutable state so React holds
 * it in one `useState`. One shared text and media list until the user customizes: then every network owns its text and
 * media. Platforms whose settings hold account-owned values never fan their meta out to the other accounts of the network.
 */
export const ACCOUNT_SCOPED_SETTINGS: readonly SocialNetwork[] = ['PINTEREST', 'TIKTOK'];

export interface CompositionState {
  content: string;
  media: MediaItem[];
  scheduledAt: string;
  labelIds: string[];
  selectedAccountIds: string[];
  overrides: Record<string, DestinationOverride>;
}

const owns = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
const blank = (value: unknown): boolean => value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);

export interface InitialComposition {
  initialPost?: {content: string; media: MediaItem[]; scheduled_at: string | null; label_ids: string[]; social_account_id: string; content_type?: string; meta: Record<string, unknown>} | null;
  initialDraft?: {content: string; media: MediaItem[]; scheduled_at: string | null; label_ids: string[]} | null;
}

export function initialState({initialPost, initialDraft}: InitialComposition = {}): CompositionState {
  return {
    content: initialPost?.content ?? initialDraft?.content ?? '',
    media: initialPost?.media ?? initialDraft?.media ?? [],
    scheduledAt: initialPost?.scheduled_at ?? initialDraft?.scheduled_at ?? '',
    labelIds: initialPost?.label_ids ?? initialDraft?.label_ids ?? [],
    selectedAccountIds: initialPost ? [initialPost.social_account_id] : [],
    overrides: initialPost ? {[initialPost.social_account_id]: {content_type: initialPost.content_type, meta: initialPost.meta}} : {},
  };
}

export const selectedAccounts = (state: CompositionState, accounts: ComposerAccount[]): ComposerAccount[] =>
  state.selectedAccountIds.map(id => accounts.find(account => account.id === id)).filter((account): account is ComposerAccount => Boolean(account));

/** Selected channels of one network share one card (two pages of one network save one post each). */
export function networkGroups(state: CompositionState, accounts: ComposerAccount[]): NetworkGroup[] {
  const members = new Map<SocialNetwork, ComposerAccount[]>();
  for (const account of accounts.filter(candidate => state.selectedAccountIds.includes(candidate.id))) {
    members.set(account.platform, [...(members.get(account.platform) ?? []), account]);
  }
  return [...members].map(([platform, list]) => ({key: platform, platform, accounts: list, anchor: list[0]!}));
}

const ownsKey = (state: CompositionState, accountId: string, key: keyof DestinationOverride): boolean => owns(state.overrides[accountId] ?? {}, key);
const firstOwner = (state: CompositionState, group: NetworkGroup, key: keyof DestinationOverride): ComposerAccount | undefined => group.accounts.find(account => ownsKey(state, account.id, key));

/** Whether the text is customized per network (only meaningful with more than one network). */
export const isCustomizing = (state: CompositionState, accounts: ComposerAccount[]): boolean => networkGroups(state, accounts).length > 1 && state.selectedAccountIds.some(id => ownsKey(state, id, 'content'));

/** The step one of TryPost: several networks sharing one text. */
export const isSharedStep = (state: CompositionState, accounts: ComposerAccount[]): boolean => networkGroups(state, accounts).length > 1 && !isCustomizing(state, accounts);

const writeOverride = (state: CompositionState, accountId: string, patch: DestinationOverride): CompositionState => ({...state, overrides: {...state.overrides, [accountId]: {...(state.overrides[accountId] ?? {}), ...patch}}});

const destinationMedia = (state: CompositionState, override: DestinationOverride): MediaItem[] => (owns(override, 'media') ? (override.media ?? []) : withMediaEdits(state.media, override.media_edits ?? []));

export function resolvedDestination(state: CompositionState, account: ComposerAccount): DestinationDraft & {content: string; media: MediaItem[]} {
  const override = state.overrides[account.id] ?? {};
  const media = destinationMedia(state, override);
  return {
    social_account_id: account.id,
    content_type: (derivesFromMedia(account.platform) ? contentTypeForMedia(account.platform, media as never) : null) ?? override.content_type ?? account.content_types[0] ?? '',
    meta: override.meta ?? {},
    content: owns(override, 'content') ? (override.content ?? '') : state.content,
    media,
  };
}

/** A network's media changed while the text is shared: with one network it is the shared media; with several, the network keeps its edits. */
function writeUncustomizedMedia(state: CompositionState, accounts: ComposerAccount[], group: NetworkGroup, items: MediaItem[]): CompositionState {
  if (networkGroups(state, accounts).length < 2) return {...state, media: items};
  const edits = items.filter(isEditedMedia);
  let next = state;
  for (const account of group.accounts) next = writeOverride(next, account.id, {media_edits: edits});
  return {...next, media: items.map(uneditedMedia)};
}

/** Sets one field of a network (every channel of its card), or the shared text/media while nothing is customized. */
export function setGroupOverride<K extends keyof DestinationOverride>(state: CompositionState, accounts: ComposerAccount[], key: string, field: K, value: DestinationOverride[K], accountId: string | null = null): CompositionState {
  const group = networkGroups(state, accounts).find(candidate => candidate.key === key);
  if (!group) return state;
  if (field === 'meta' && ACCOUNT_SCOPED_SETTINGS.includes(group.platform)) {
    const target = group.accounts.find(account => account.id === accountId) ?? group.anchor;
    return writeOverride(state, target.id, {meta: value} as DestinationOverride);
  }
  const customizing = isCustomizing(state, accounts);
  if (field === 'content' && !customizing) return {...state, content: (value as string | undefined) ?? ''};
  if (field === 'media' && !customizing) return writeUncustomizedMedia(state, accounts, group, (value as MediaItem[] | undefined) ?? []);
  let next = state;
  for (const account of group.accounts) next = writeOverride(next, account.id, {[field]: value} as DestinationOverride);
  return next;
}

const copiedField = <K extends keyof DestinationOverride>(source: DestinationOverride, field: K): DestinationOverride[K] => {
  const value = source[field];
  return Array.isArray(value) ? ([...value] as DestinationOverride[K]) : value;
};

const editedSharedMedia = (state: CompositionState, group: NetworkGroup): MediaItem[] => {
  const owner = firstOwner(state, group, 'media_edits');
  return owner ? withMediaEdits(state.media, state.overrides[owner.id]?.media_edits ?? []) : state.media;
};

function unifyGroup(state: CompositionState, group: NetworkGroup): CompositionState {
  const fields: Array<keyof DestinationOverride> = ['content', 'media', 'media_edits', 'content_type', ...(ACCOUNT_SCOPED_SETTINGS.includes(group.platform) ? [] : (['meta'] as const))];
  const next = {...state.overrides};
  for (const field of fields) {
    const owner = firstOwner(state, group, field);
    const source = owner ? (next[owner.id] ?? {}) : null;
    for (const account of group.accounts) {
      const own: DestinationOverride = {...(next[account.id] ?? {})};
      if (source && owns(source, field)) Object.assign(own, {[field]: copiedField(source, field)});
      else delete own[field];
      next[account.id] = own;
    }
  }
  return {...state, overrides: next};
}

/** One network left: its own text and media become the shared ones. */
function promoteSingleGroup(state: CompositionState, group: NetworkGroup): CompositionState {
  const contentOwner = firstOwner(state, group, 'content');
  const mediaOwner = firstOwner(state, group, 'media');
  const content = contentOwner ? (state.overrides[contentOwner.id]?.content ?? '') : state.content;
  const media = mediaOwner ? (state.overrides[mediaOwner.id]?.media ?? []) : editedSharedMedia(state, group);
  const overrides = {...state.overrides};
  for (const account of group.accounts) {
    const rest = {...(overrides[account.id] ?? {})};
    delete rest.content;
    delete rest.media;
    delete rest.media_edits;
    overrides[account.id] = rest;
  }
  return {...state, content, media, overrides};
}

/** Every network gets its own copy of the shared text and media. */
function seedGroups(state: CompositionState, accounts: ComposerAccount[]): CompositionState {
  let next = state;
  for (const group of networkGroups(state, accounts)) {
    const contentOwner = firstOwner(state, group, 'content');
    const mediaOwner = firstOwner(state, group, 'media');
    const content = contentOwner ? (state.overrides[contentOwner.id]?.content ?? '') : state.content;
    const media = mediaOwner ? (state.overrides[mediaOwner.id]?.media ?? []) : editedSharedMedia(state, group);
    for (const account of group.accounts) next = writeOverride(next, account.id, {content, media: [...media]});
  }
  return next;
}

/** A second network joins a post edited for one: the edits stay with the network they were made on. */
function keepEditsWith(state: CompositionState, group: NetworkGroup): CompositionState {
  const edits = state.media.filter(isEditedMedia);
  if (blank(edits)) return state;
  let next = state;
  for (const account of group.accounts) next = writeOverride(next, account.id, {media_edits: edits});
  return {...next, media: state.media.map(uneditedMedia)};
}

export function normalizeGroups(state: CompositionState, accounts: ComposerAccount[]): CompositionState {
  const groups = networkGroups(state, accounts);
  let next = state;
  if (groups.length === 1) next = promoteSingleGroup(state, groups[0]!);
  else if (isCustomizing(state, accounts)) next = seedGroups(state, accounts);
  for (const group of groups) next = unifyGroup(next, group);
  return next;
}

/** "Customize for each network": every card starts from the shared text and media. */
export function customize(state: CompositionState, accounts: ComposerAccount[]): CompositionState {
  const groups = networkGroups(state, accounts);
  if (groups.length < 2) return state;
  let next = seedGroups(state, accounts);
  for (const group of groups) next = unifyGroup(next, group);
  return next;
}

/** Back to the shared step drops everything set per network, its media edits included. */
export const discardCustomization = (state: CompositionState): CompositionState => ({...state, overrides: {}});

export function toggleAccount(state: CompositionState, accounts: ComposerAccount[], id: string, editing = false): CompositionState {
  if (editing) return state;
  const [single] = networkGroups(state, accounts);
  const wasSingle = networkGroups(state, accounts).length === 1;
  let next = state;
  if (state.selectedAccountIds.includes(id)) {
    const overrides = {...state.overrides};
    delete overrides[id];
    next = {...state, selectedAccountIds: state.selectedAccountIds.filter(selected => selected !== id), overrides};
  } else if (accounts.some(account => account.id === id)) {
    next = {...state, selectedAccountIds: [...state.selectedAccountIds, id]};
  } else {
    return state;
  }
  if (wasSingle && networkGroups(next, accounts).length > 1 && !isCustomizing(next, accounts)) next = keepEditsWith(next, single!);
  if (wasSingle && blank(networkGroups(next, accounts))) next = {...next, media: next.media.map(uneditedMedia)};
  return normalizeGroups(next, accounts);
}

/** A shared item was replaced: each network that edited it keeps its edit on the new file. */
export const replaceEditedMedia = (state: CompositionState, replaces: string, item: MediaItem): CompositionState => ({
  ...state,
  overrides: Object.fromEntries(Object.entries(state.overrides).map(([id, override]) => [id, owns(override, 'media_edits') ? {...override, media_edits: (override.media_edits ?? []).map(edit => replacedEdit(edit, replaces, item))} : override])),
});

/** A network's post type changed: its covers start over, since a cover picked for one type may not fit another. */
export function dropGroupCovers(state: CompositionState, accounts: ComposerAccount[], key: string): CompositionState {
  const group = networkGroups(state, accounts).find(candidate => candidate.key === key);
  if (!group) return state;
  let next = networkGroups(state, accounts).length === 1 ? {...state, media: state.media.map(withoutCover)} : state;
  for (const account of group.accounts) {
    const override = next.overrides[account.id] ?? {};
    const patch: DestinationOverride = {};
    if (owns(override, 'media')) patch.media = (override.media ?? []).map(withoutCover);
    if (owns(override, 'media_edits')) patch.media_edits = (override.media_edits ?? []).map(withoutCover);
    if (Object.keys(patch).length > 0) next = writeOverride(next, account.id, patch);
  }
  return next;
}

export function materialize(state: CompositionState, accounts: ComposerAccount[], status: PostComposition['status'], queue: QueuePosition | null = null): PostComposition {
  return {
    content: state.content,
    media: state.media.map(withoutOriginal),
    scheduled_at: status === 'scheduled' && !queue ? state.scheduledAt || null : null,
    queue: status === 'scheduled' ? queue : null,
    status,
    label_ids: [...state.labelIds],
    destinations: selectedAccounts(state, accounts).map(account => {
      const destination = resolvedDestination(state, account);
      return {...destination, media: destination.media.map(withoutOriginal)};
    }),
  };
}
