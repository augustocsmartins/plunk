import type {ComposerDataDto, PostDto, SignatureDto, SocialChannelDto} from '@plunk/types';
import {useRouter} from 'next/router';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {toast} from 'sonner';
import useSWR, {useSWRConfig} from 'swr';

import {isEditablePost} from '../../../lib/publish/postCard';
import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../../../lib/hooks/useConfig';
import {useSocialChannels} from '../../../lib/hooks/useSocialChannels';
import {useUser} from '../../../lib/hooks/useUser';
import type {LinkCard} from '../../../lib/composer/linkCard';
import type {ComposerAccount, ComposerInitialDraft, ComposerInitialPost, PostComposition} from '../../../lib/composer/types';
import {useTranslation} from '../../../lib/i18n';
import {linkIdea} from '../../../lib/ideas/ideasApi';
import {network} from '../../../lib/network';
import {detailsHref, landingAfterSave, type Query, readEditId, safeReturnPath} from '../../../lib/publish/returnTo';
import {isPublishKey, usePublishAbilities} from '../board/PublishActionsProvider';
import {closePostComposer, openPostComposer, usePostComposerRequest} from './composerStore';
import {composerSlots} from './composerSlots';
import {PostComposerDialog, type ComposerSlots} from './PostComposerDialog';

/** The composer's channel list: the connected channels the composer bundle knows, in the workspace order, with their zone, posting times and limits. */
export function composerAccounts(channels: SocialChannelDto[], bundle: ComposerDataDto['composer'] | undefined): ComposerAccount[] {
  if (!bundle) return [];
  return channels
    .filter(channel => channel.status !== 'DISCONNECTED' && bundle.accounts[channel.id])
    .sort((a, b) => a.position - b.position)
    .map(channel => {
      const data = bundle.accounts[channel.id]!;
      const name = channel.displayName ?? channel.username ?? '';
      return {
        id: channel.id,
        platform: channel.platform,
        display_name: name,
        username: channel.username ?? '',
        display_label: name,
        handle_label: channel.username ? `@${channel.username}` : name,
        avatar_url: channel.avatarUrl,
        has_posting_schedule: data.hasPostingSchedule,
        timezone: data.timezone,
        posting_schedule: data.postingSchedule,
        live: data.live,
        waits_for_live_data: data.waitsForLiveData ?? false,
        meta_login: channel.platform === 'INSTAGRAM' ? (channel.metaLogin === 'UNIFIED' ? 'FACEBOOK' : 'INSTAGRAM') : null,
        max_content_length: data.platformConfig.maxContentLength,
        max_hashtags: data.platformConfig.maxHashtags,
        content_types: data.platformConfig.contentTypes,
        missing_permissions: data.platformConfig.missingPermissions,
      } satisfies ComposerAccount;
    });
}

/** The toast after a post goes into the queue: how many were added, with a link to the first one's details (TryPost `posts.queue.added` and the "View post" link). */
export function announceQueued({count, editing, first, t, notify, onView}: {count: number; editing: boolean; first: PostDto | null; t: (key: string, vars?: Record<string, string | number>) => string; notify: (message: string, options?: {action: {label: string; onClick: () => void}}) => unknown; onView: (post: PostDto) => void}): void {
  const message = count === 1 || editing ? t('Your post was added to the queue.') : t('Your {count} posts were added to the queue.', {count});
  notify(message, first ? {action: {label: t('View post'), onClick: () => onView(first)}} : undefined);
}

/** An edit sends meta that merges: replies the editor did not touch are left out, and removed ones go as null (TryPost `metaForUpdate`). */
export function metaForUpdate(original: Record<string, unknown>, edited: Record<string, unknown>): Record<string, unknown> {
  const {thread_replies: replies, ...meta} = edited;
  if (JSON.stringify(replies) === JSON.stringify(original.thread_replies)) return meta;
  return {...meta, thread_replies: replies ?? null};
}

/** What the composer starts from for a saved post: the post itself, or (without a channel to hold it) a draft to recover onto a new channel. */
export function editStart(post: PostDto, accounts: ComposerAccount[]): {initialPost: ComposerInitialPost | null; initialDraft: ComposerInitialDraft | null; gone: boolean} {
  const draft: ComposerInitialDraft = {content: post.content ?? '', media: post.media as never, scheduled_at: post.scheduledAt, label_ids: post.labelIds};
  const channelKnown = post.socialAccountId !== null && accounts.some(account => account.id === post.socialAccountId);
  if (post.socialAccountId === null || (!channelKnown && post.status === 'draft')) return {initialPost: null, initialDraft: draft, gone: false};
  if (!channelKnown) return {initialPost: null, initialDraft: null, gone: true};
  return {
    initialPost: {id: post.id, content: post.content ?? '', media: post.media as never, scheduled_at: post.scheduledAt, status: post.status, schedule_mode: post.scheduleMode, queue_position: post.approvalQueuePosition, social_account_id: post.socialAccountId as string, content_type: post.contentType ?? undefined, meta: post.meta, label_ids: post.labelIds},
    initialDraft: null,
    gone: false,
  };
}

/**
 * The composer of the app (TryPost `GlobalPostComposer`): opened by the New post button, `?compose=1` or `openPostComposer()`,
 * it loads the channels, labels and signatures once, saves through `POST workspaces/:id/posts` and stays on the page it was
 * opened from. `?compose=1` is taken off the address as soon as it opens the dialog.
 */
export function GlobalPostComposer({slots}: {slots?: ComposerSlots}) {
  const {t} = useTranslation();
  const router = useRouter();
  const request = usePostComposerRequest();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id;
  const abilities = usePublishAbilities(workspaceId);
  const {data: user} = useUser();
  const {data: config} = useConfig();
  const {mutate} = useSWRConfig();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);

  // `?compose=1` opens the composer and leaves the rest of the address as it was.
  const composeParam = router.isReady && router.query.compose === '1';
  useEffect(() => {
    if (!composeParam) return;
    const {compose: _compose, date, ...rest} = router.query;
    openPostComposer({date: typeof date === 'string' ? date : null});
    void router.replace({pathname: router.pathname, query: rest}, undefined, {shallow: true});
  }, [composeParam]); // eslint-disable-line react-hooks/exhaustive-deps

  // `?edit=<id>` opens that post for editing (a copy just made, a link); a malformed id is ignored. It is taken off the address at once.
  const editParam = router.isReady ? readEditId(router.query as Query) : null;
  useEffect(() => {
    if (!editParam || !workspaceId) return;
    const {edit: _edit, ...rest} = router.query;
    void router.replace({pathname: router.pathname, query: rest}, undefined, {shallow: true});
    void network.fetch<{success: true; data: PostDto}>('GET', `/workspaces/${workspaceId}/posts/${editParam}`).then(
      response => {
        // A post past `scheduled` cannot be edited: its details open on its channel's page instead.
        if (isEditablePost(response.data)) openPostComposer({edit: response.data});
        else void router.replace(detailsHref({id: response.data.id, status: response.data.status, socialAccountId: response.data.socialAccountId}, {pathname: router.pathname, query: rest as Query}));
      },
      () => toast.error(t('Post not found.')),
    );
  }, [editParam, workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = request !== null;
  const {channels} = useSocialChannels(open && workspaceId ? workspaceId : '');
  const composerKey = open && workspaceId ? `/workspaces/${workspaceId}/composer` : null;
  const {data: composerData, error: loadError, mutate: reload, isValidating} = useSWR<{success: true; data: ComposerDataDto}>(composerKey, {revalidateOnFocus: false, revalidateOnMount: true});
  const bundle = composerData?.data.composer;
  const accounts = useMemo(() => composerAccounts(channels, bundle), [channels, bundle]);
  const signatures: SignatureDto[] = bundle?.signatures ?? [];

  const fetchTakenSlots = useCallback(
    async (channelId: string, from: string, to: string) => {
      const response = await network.fetch<{success: true; data: {takenSlots: string[]}}>('GET', `/workspaces/${workspaceId}/composer/channels/${encodeURIComponent(channelId)}/taken-slots?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      return response.data.takenSlots;
    },
    [workspaceId],
  );

  const fetchLinkCard = useCallback(async (url: string) => (await network.fetch<{success: true; data: LinkCard | null}>('POST', `/workspaces/${workspaceId}/posts/link-preview`, {url} as never)).data, [workspaceId]);
  const allSlots = useMemo(() => slots ?? composerSlots({fetchLinkCard}), [slots, fetchLinkCard]);

  const edit = request?.edit ?? null;
  const start = useMemo(() => (edit ? editStart(edit, accounts) : null), [edit, accounts]);
  const ready = Boolean(bundle) && !isValidating;
  // The dialog waits for fresh data only when it opens. A later revalidation (a second request, a reconnect) must not tear down a composer the user is typing in.
  const freshFor = useRef<number | null>(null);
  if (!open) freshFor.current = null;
  else if (ready) freshFor.current = request.id;
  useEffect(() => {
    if (!start?.gone || !ready) return;
    closePostComposer();
    toast.error(t("This post's channel is no longer connected."));
  }, [start?.gone, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // The dialog starts from the channels it is given (the ones asked for are selected when it opens), so it waits for the fresh data of the workspace.
  if (!open || !workspaceId) return null;
  if (!loadError && (!bundle || freshFor.current !== request.id)) return null;
  if (start?.gone) return null;

  const stepBack = (status: PostComposition['status']) => {
    const page = {pathname: router.pathname, query: router.query as Query};
    const landing = landingAfterSave(page, {status});
    if (landing && landing !== router.asPath) void router.replace(landing);
    else {
      const returnTo = safeReturnPath(typeof router.query.return === 'string' ? router.query.return : null);
      if (returnTo) void router.replace(returnTo);
    }
  };

  const onSubmit = async (composition: PostComposition, createAnother: boolean, onSaved: () => void) => {
    setSaving(true);
    setError(null);
    const base = `/workspaces/${workspaceId}`;
    try {
      let saved: PostDto[] = [];
      if (edit && start?.initialPost) {
        const destination = composition.destinations[0]!;
        const body = {
          status: composition.status,
          content: destination.content ?? composition.content,
          media: destination.media ?? composition.media,
          content_type: destination.content_type,
          meta: metaForUpdate(start.initialPost.meta, destination.meta ?? {}),
          label_ids: composition.label_ids,
          ...(composition.queue ? {queue: composition.queue} : {scheduled_at: composition.scheduled_at}),
        };
        const response = await network.fetch<{success: true; data: {post: PostDto}}>('PUT', `${base}/posts/${edit.id}`, body as never);
        saved = response.data?.post ? [response.data.post] : [];
      } else {
        const response = await network.fetch<{success: true; data: PostDto[]}>('POST', `${base}/posts`, composition as never);
        saved = response.data ?? [];
        // A draft without a channel is recovered onto the new channel: the old draft goes once its replacement exists.
        if (edit && start?.initialDraft) await network.fetch('DELETE', `${base}/posts/${edit.id}`).catch(() => undefined);
      }
      onSaved();
      if (request?.ideaId && !edit && saved[0]) void linkIdea(workspaceId, request.ideaId, {post_id: saved[0].id}).catch(() => undefined);
      if (composition.queue) announceQueued({count: composition.destinations.length, editing: Boolean(edit), first: saved[0] ?? null, t, notify: toast.success, onView: first => void router.push(detailsHref({id: first.id, status: first.status, socialAccountId: first.socialAccountId}, {pathname: router.pathname, query: router.query as Query}))});
      void mutate(isPublishKey(workspaceId));
      if (createAnother) setGeneration(value => value + 1);
      else {
        closePostComposer();
        stepBack(composition.status);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('Something went wrong!'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PostComposerDialog
      key={`${request.id}-${generation}`}
      open
      onOpenChange={next => !next && closePostComposer()}
      workspaceId={workspaceId}
      userId={user?.id}
      socialAccounts={accounts}
      labels={bundle?.labels ?? []}
      signatures={signatures}
      // "Create another" starts from nothing: what the request asked for belonged to the post just saved.
      openAssistant={generation === 0 && request.assistant}
      initialDate={generation === 0 ? request.date : null}
      initialAccountIds={generation === 0 ? request.socialAccountIds : undefined}
      initialQueueSlot={generation === 0 ? request.queueSlot : null}
      initialDraft={generation === 0 ? (start?.initialDraft ?? request.draft) : null}
      initialPost={start?.initialPost ?? null}
      postId={edit?.id ?? null}
      aiEnabled={config?.features.ai?.enabled === true}
      userTimezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
      canManageAccounts
      canPublishDirectly={abilities.canPublishDirectly}
      submitting={saving}
      error={error}
      loadFailed={Boolean(loadError)}
      onRetryLoad={() => void reload()}
      onConnectChannel={() => {
        closePostComposer();
        void router.push('/settings?tab=social');
      }}
      fetchTakenSlots={fetchTakenSlots}
      onSubmit={(composition, createAnother, onSaved) => void onSubmit(composition, createAnother, onSaved)}
      onLinkFacebook={account => {
        closePostComposer();
        void router.push(`/settings?tab=social&channel=${encodeURIComponent(account.id)}&link=facebook`);
      }}
      slots={allSlots}
    />
  );
}
