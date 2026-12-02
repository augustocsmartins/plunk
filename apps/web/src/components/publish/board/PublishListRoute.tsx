import type {PostCardDto, PublishPageDto, PublishTab} from '@plunk/types';
import {useRouter} from 'next/router';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import useSWR, {useSWRConfig} from 'swr';

import {useShowPostingSlots} from '../calendar/CalendarRoute';
import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {listSearch, readListQuery} from '../../../lib/publish/listQuery';
import type {Query} from '../../../lib/publish/returnTo';
import type {QueueSlotTarget} from '../../../lib/publish/queue';
import {network} from '../../../lib/network';
import {openPostComposer} from '../composer/composerStore';
import {usePostActions} from './PostActionsContext';
import {PostDetailsDialog} from './PostDetailsDialog';
import {PostListSkeleton} from './PostListSkeleton';
import {isPublishKey} from './PublishActionsProvider';
import {PublishList} from './PublishList';

type Envelope = {success: true; data: PublishPageDto};

/** One page of a list tab by cursor, appended below the first; a reload of the page brings back only the first (TryPost `reset: ['posts']`). */
function useAccumulatedPosts(first: PublishPageDto | undefined, fetchNext: (cursor: string) => Promise<PublishPageDto>) {
  const [extra, setExtra] = useState<PostCardDto[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    setExtra([]);
    setCursor(undefined);
  }, [first?.posts]);
  const next = cursor === undefined ? (first?.posts?.nextCursor ?? null) : cursor;
  const loadMore = useCallback(async () => {
    if (!next || busy.current) return;
    busy.current = true;
    setLoading(true);
    try {
      const page = await fetchNext(next);
      setExtra(current => [...current, ...(page.posts?.data ?? [])]);
      setCursor(page.posts?.nextCursor ?? null);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [next, fetchNext]);
  const posts = useMemo(() => [...new Map([...(first?.posts?.data ?? []), ...extra].map(post => [post.id, post])).values()], [first?.posts, extra]);
  return {posts, hasMore: next !== null, loading, loadMore};
}

/**
 * The list of the Publish page, wired to the API: the page of a tab (the queue timeline, drafts or sent) per workspace or per channel, more
 * posts by cursor as it scrolls, more queue days as the timeline needs them, and the move requests of the queue.
 */
export function PublishListRoute({tab, scopeBase, timezone, filtered, canInvite}: {tab: PublishTab; scopeBase: string; timezone: string; filtered: boolean; canInvite: boolean}) {
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const actions = usePostActions();
  const workspaceId = activeWorkspace?.id ?? '';
  const [showSlots] = useShowPostingSlots();
  const query = readListQuery(router.query as Query);
  const [queueDays, setQueueDays] = useState<number | null>(null);

  const search = listSearch(query, tab, timezone);
  const key = `${scopeBase}/publish/list?${search}`;
  const {data, error, isLoading} = useSWR<Envelope>(workspaceId && router.isReady ? key : null, {keepPreviousData: true});
  const page = data?.data;
  // More queue days (the timeline reaches further than the first page of it): its own request, so the posts loaded so far stay.
  const wanted = queueDays !== null && page?.queue && queueDays > page.queue.queueDays ? queueDays : null;
  const {data: more} = useSWR<Envelope>(workspaceId && wanted !== null ? `${key}&only=queue&queue_days=${wanted}` : null, {keepPreviousData: true});
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setQueueDays(null), [key]);

  const merged = useMemo(() => (page && more?.data.queue && more.data.queue.queueDays >= (page.queue?.queueDays ?? 0) ? {...page, queue: more.data.queue} : page), [page, more]);
  const fetchNext = useCallback(async (cursor: string) => (await network.fetch<Envelope>('GET', `${scopeBase}/publish/list?${search}&cursor=${encodeURIComponent(cursor)}&only=posts`)).data, [scopeBase, search]);
  const accumulated = useAccumulatedPosts(page, fetchNext);

  const channelBase = `/workspaces/${workspaceId}/social-channels`;
  const {mutate} = useSWRConfig();
  const settle = useCallback(() => void mutate(isPublishKey(workspaceId)), [mutate, workspaceId]);

  const openDetails = merged?.openPostDetails && query.post === merged.openPostDetails.id ? merged.openPostDetails : null;
  const closeDetails = () => {
    const rest = Object.fromEntries(Object.entries(router.query).filter(([name]) => name !== 'post'));
    void router.replace({pathname: router.pathname, query: rest}, undefined, {shallow: true});
  };

  if (error && !merged) return null;
  if (!merged) return isLoading || !router.isReady ? <PostListSkeleton tab={tab} variant={showSlots || !query.channel ? 'timeline' : 'list'} /> : null;
  return (
    <>
      <PublishList
        page={merged}
        tab={tab}
        timezone={timezone}
        posts={accumulated.posts}
        loading={isLoading}
        hasMore={accumulated.hasMore}
        loadingMore={accumulated.loading}
        onLoadMore={() => void accumulated.loadMore()}
        showSlots={showSlots}
        filtered={filtered}
        hasChannels={Boolean(merged.channel) || (merged.filterAccounts?.length ?? 0) > 0}
        onNewPost={(slot?: QueueSlotTarget) => openPostComposer(slot ? {socialAccountIds: [slot.channelId], queueSlot: slot.at} : {socialAccountIds: merged.channel ? [merged.channel.id] : []})}
        onConnect={() => void router.push('/settings?tab=social')}
        onInvite={() => void router.push('/settings?tab=team')}
        canInvite={canInvite}
        onReorder={async (channelId, ids) => void (await network.fetch('PUT', `${channelBase}/${encodeURIComponent(channelId)}/queue/order`, {post_ids: ids} as never))}
        onMoveToSlot={async (postId, slot) => void (await network.fetch('PUT', `${channelBase}/${encodeURIComponent(slot.channelId)}/queue/slot`, {post_id: postId, slot_at: slot.at} as never))}
        onMoveTop={post => void actions.schedule(post, 'queue_top')}
        onNeedQueueDays={days => setQueueDays(current => Math.max(current ?? 0, days))}
        onSettled={settle}
      />
      {openDetails && <PostDetailsDialog key={openDetails.id} post={openDetails} testKey={openDetails.id} timezone={timezone} open onOpenChange={open => !open && closeDetails()} />}
    </>
  );
}
