import type {PostCardDto} from '@plunk/types';
import {ConfirmDialog} from '@plunk/ui';
import {useRouter} from 'next/router';
import {type ReactNode, useCallback, useMemo, useState} from 'react';
import {toast} from 'sonner';
import {useSWRConfig} from 'swr';

import {useSocialChannels} from '../../../lib/hooks/useSocialChannels';
import {useWorkspaces} from '../../../lib/hooks/useWorkspace';
import {useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {postPermalink} from '../../../lib/publish/postCard';
import {detailsHref, hrefForCopy, landingAfterDelete, landingAfterSave, type Query, safeReturnPath} from '../../../lib/publish/returnTo';
import {openPostComposer} from '../composer/composerStore';
import {defaultPostActions, type PostActions, PostActionsContext} from './PostActionsContext';

/** Whether the viewer can manage the workspace's channels and team: owners and admins (members create posts but do not manage). */
export function usePublishAbilities(workspaceId: string | undefined): {canManageAccounts: boolean; canManageTeam: boolean; canPublishDirectly: boolean} {
  const {data} = useWorkspaces();
  const workspace = Array.isArray(data) ? data.find(candidate => candidate.id === workspaceId) : undefined;
  const manager = workspace?.role === 'OWNER' || workspace?.role === 'ADMIN';
  // A member whose posts wait for approval (stage 6) does not publish directly; owners and admins always do.
  return {canManageAccounts: manager, canManageTeam: manager, canPublishDirectly: manager || workspace?.requiresApproval !== true};
}

/** Every key the Publish views loaded for this workspace: after an action they all fetch again, so counts, the queue and the board agree. */
export const isPublishKey = (workspaceId: string) => (key: unknown): boolean => typeof key === 'string' && key.startsWith(`/workspaces/${workspaceId}/`) && key.includes('/publish/');

/**
 * What the cards of the Publish pages do, on the network: schedule actions (with the toast that links to the post), duplicate (opens the copy
 * in the composer), delete (after asking), labels, share and copy of the link. Every action reloads the page's data afterwards.
 */
export function PublishActionsProvider({workspaceId, timezone, labels, children}: {workspaceId: string; timezone: string; labels: PostActions['labels']; children: ReactNode}) {
  const {t} = useTranslation();
  const router = useRouter();
  const {mutate} = useSWRConfig();
  const abilities = usePublishAbilities(workspaceId);
  const {channels} = useSocialChannels(workspaceId);
  const [deleting, setDeleting] = useState<PostCardDto | null>(null);
  const [confirmingRetry, setConfirmingRetry] = useState<PostCardDto | null>(null);
  const base = `/workspaces/${workspaceId}`;
  const reload = useCallback(() => mutate(isPublishKey(workspaceId)), [mutate, workspaceId]);
  const message = (failure: unknown) => (failure instanceof Error && failure.message ? failure.message : t('Something went wrong!'));
  const viewPost = useCallback((post: {id: string; status: PostCardDto['status']; socialAccountId: string | null}) => void router.push(detailsHref(post, {pathname: router.pathname, query: router.query as Query})), [router]);

  const sendRetry = useCallback(
    async (post: PostCardDto, commentChecked: boolean) => {
      try {
        await network.fetch('POST', `${base}/posts/${post.id}/retry`, (commentChecked ? {confirm_comment_checked: true} : {}) as never);
        toast.success(t('Your post was queued to be published again.'));
      } catch (failure) {
        toast.error(message(failure));
      } finally {
        void reload();
      }
    },
    [base, reload, t], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const actions = useMemo<PostActions>(
    () => ({
      ...defaultPostActions,
      workspaceId,
      timezone,
      labels,
      canCreatePost: true,
      canPublishDirectly: abilities.canPublishDirectly,
      canApprove: abilities.canPublishDirectly,
      canManageAccounts: abilities.canManageAccounts,
      async schedule(post, action) {
        try {
          const response = await network.fetch<{success: true; data: {post: PostCardDto; notice: 'queue_added' | 'queue_moved_to_top' | null}}>('PUT', `${base}/posts/${post.id}/schedule`, {action} as never);
          const notice = response.data?.notice ?? null;
          const target = response.data?.post ?? post;
          if (target.status === 'pending_approval') toast.success(t('Approval requested'));
          // Publishing now lands on the queue tab, where the post shows as publishing; the other actions stay on the tab they came from.
          if (action === 'publish_now') {
            const landing = landingAfterSave({pathname: router.pathname, query: router.query as Query}, {status: 'publishing'});
            if (landing && landing !== router.asPath) void router.push(landing);
          }
          if (notice && target.status !== 'pending_approval') toast.success(notice === 'queue_added' ? t('Your post was added to the queue.') : t('Your post was moved to the top of the queue.'), {action: {label: t('View post'), onClick: () => viewPost({id: target.id, status: target.status, socialAccountId: target.socialAccountId})}});
        } catch (failure) {
          toast.error(message(failure));
        } finally {
          void reload();
        }
      },
      async approve(post, choice = {}) {
        const response = await network.fetch<{success: true; data: {action: 'scheduled' | 'publishing' | null; post: PostCardDto}}>('POST', `${base}/posts/${post.id}/approve`, choice as never);
        const {action, post: approved} = response.data;
        toast.success(action === 'publishing' ? t('Post approved and publishing now') : approved.scheduleMode === 'queue' ? t('Post approved and added to queue') : t('Post approved and scheduled'));
        void reload();
      },
      async reject(post) {
        await network.fetch('POST', `${base}/posts/${post.id}/reject`, {} as never);
        toast.success(t('Post rejected and moved to drafts'));
        void reload();
      },
      async setRecurrence(post, rule) {
        if (rule === null) await network.fetch('DELETE', `${base}/posts/${post.id}/recurrence`);
        else await network.fetch('PUT', `${base}/posts/${post.id}/recurrence`, rule as never);
        void reload();
      },
      async retry(post) {
        // A first comment whose write was never confirmed may already exist: the user checks Instagram before the retry is queued.
        if (post.retryAsksCommentCheck) {
          setConfirmingRetry(post);
          return;
        }
        await sendRetry(post, false);
      },
      async duplicate(post) {
        try {
          const response = await network.fetch<{success: true; data: PostCardDto}>('POST', `${base}/posts/${post.id}/duplicate`, {} as never);
          void reload();
          void router.push(hrefForCopy({pathname: router.pathname, query: router.query as Query}, response.data.id));
        } catch (failure) {
          toast.error(message(failure));
        }
      },
      remove: post => setDeleting(post),
      edit: post => openPostComposer({edit: post}),
      async setLabels(postId, labelIds) {
        await network.fetch('PUT', `${base}/posts/${postId}/labels`, {labels: labelIds} as never);
        void reload();
      },
      shareLink(post) {
        const permalink = postPermalink(post);
        if (permalink) openPostComposer({socialAccountIds: channels.filter(channel => channel.status !== 'DISCONNECTED').map(channel => channel.id), draft: {content: permalink, media: [], scheduled_at: null, label_ids: []}});
      },
      copyLink(post) {
        const permalink = postPermalink(post);
        if (permalink && typeof navigator !== 'undefined') void navigator.clipboard?.writeText(permalink);
      },
      async loadGroup(post) {
        const response = await network.fetch<{success: true; data: PostCardDto[]}>('GET', `${base}/posts/${post.id}/group`);
        return response.data;
      },
    }),
    [workspaceId, timezone, labels, abilities.canManageAccounts, abilities.canPublishDirectly, base, reload, channels, router, t, viewPost, sendRetry], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const confirmDelete = async () => {
    const post = deleting;
    if (!post) return;
    try {
      await network.fetch('DELETE', `${base}/posts/${post.id}`);
      setDeleting(null);
      void reload();
      // The address keeps its page and filters; a link that only opened the deleted post does not linger.
      const asked = safeReturnPath(typeof router.query.return === 'string' ? router.query.return : null);
      const landing = asked ?? landingAfterDelete({pathname: router.pathname, query: router.query as Query});
      if (landing && landing !== router.asPath) void router.replace(landing, undefined, {shallow: true});
    } catch (failure) {
      setDeleting(null);
      toast.error(message(failure));
    }
  };

  return (
    <PostActionsContext.Provider value={actions}>
      {children}
      <ConfirmDialog open={deleting !== null} onOpenChange={open => !open && setDeleting(null)} variant="destructive" title={t('Delete Post')} description={t('Are you sure you want to delete this post? This action cannot be undone.')} confirmText={t('Delete post')} cancelText={t('Cancel')} onConfirm={confirmDelete} />
      <ConfirmDialog open={confirmingRetry !== null} onOpenChange={open => !open && setConfirmingRetry(null)} title={t('Try again')} description={t('Did you check Instagram and confirm the first comment is missing?')} confirmText={t('I checked, try again')} cancelText={t('Cancel')} onConfirm={async () => {
        const post = confirmingRetry;
        setConfirmingRetry(null);
        if (post) await sendRetry(post, true);
      }} />
    </PostActionsContext.Provider>
  );
}
