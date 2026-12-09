import type {PostCardDto, PublishPageDto, PublishTab} from '@plunk/types';
import {Button, EmptyState} from '@plunk/ui';
import {FileText, LayoutGrid, Plus, Users} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useTranslation} from '../../../lib/i18n';
import {postAttemptAt} from '../../../lib/publish/postCard';
import {buildQueueView, dayKeyIn, lastLoadedPostAt, neededQueueDays, type QueueSlotTarget, type QueueView, withChannelOrder, withPostInSlot} from '../../../lib/publish/queue';
import {usePostActions} from './PostActionsContext';
import {DayHeading} from './DayHeading';
import {PostCard} from './PostCard';
import {PostListSkeleton} from './PostListSkeleton';
import {QueueTimeline} from './QueueTimeline';

const NO_TIME = 'no-time';

export interface PublishListProps {
  page: PublishPageDto;
  tab: PublishTab;
  timezone: string;
  /** The posts loaded so far: the first page and the ones scrolling added. */
  posts: PostCardDto[];
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  showSlots: boolean;
  /** A label filter is on: the queue cannot be reordered through a partial view. */
  filtered: boolean;
  hasChannels: boolean;
  onNewPost: (slot?: QueueSlotTarget) => void;
  onConnect: () => void;
  onInvite: () => void;
  canInvite: boolean;
  /** Asks the server to move; it rejects with the reason when it refuses. */
  onReorder: (channelId: string, orderedPostIds: string[]) => Promise<void>;
  onMoveToSlot: (postId: string, slot: QueueSlotTarget) => Promise<void>;
  onMoveTop: (post: PostCardDto) => void;
  onNeedQueueDays: (days: number) => void;
  /** Called after a move settled, so the page loads what the server now holds. */
  onSettled: () => void;
  now?: () => Date;
}

const EMPTY_TITLES: Record<PublishTab, [string, string]> = {
  queue: ['No scheduled posts', 'Your queue is empty. Schedule a post and it will appear here.'],
  drafts: ['No drafts', "You haven't saved any drafts yet. Once you do, they will appear here."],
  sent: ['No sent posts', 'Posts you publish will appear here.'],
  approvals: ['No posts awaiting approval', 'Posts that need approval will appear here.'],
};

/** The body of the Publish list (TryPost `pages/publish/Index.vue`): the queue timeline or the day groups of drafts and sent, with its empty states. */
export function PublishList(props: PublishListProps) {
  const {page, tab, timezone, posts, showSlots} = props;
  const {t} = useTranslation();
  const actions = usePostActions();
  const channel = page.channel;
  const channelScope = channel !== null;
  const dayKey = useMemo(() => dayKeyIn(timezone), [timezone]);

  const showsQueueSlots = tab === 'queue' && (showSlots || !channelScope);
  const hasListData = Boolean(page.hasData) || (showsQueueSlots && Boolean(page.hasQueueSlots));
  const accounts = useMemo(() => page.filterAccounts ?? [], [page.filterAccounts]);
  const hasChannels = channelScope || accounts.length > 0;

  const queueSource = useMemo<QueueView>(() => (tab === 'queue' ? buildQueueView({posts, queue: page.queue, hasMorePosts: props.hasMore, channelScope, dayKey}) : {days: [], posts: {}}), [tab, posts, page.queue, props.hasMore, channelScope, dayKey]);
  const [local, setLocal] = useState<QueueView>(queueSource);
  useEffect(() => setLocal(queueSource), [queueSource]);
  const reordering = useRef(false);

  // The timeline has to reach the last post loaded so far (a channel's queue), up to the API's limit.
  const lastAt = lastLoadedPostAt(posts, channelScope, tab);
  const needed = page.queue ? neededQueueDays({lastAt, queueDays: page.queue.queueDays, maxQueueDays: page.queue.maxQueueDays, now: (props.now?.() ?? new Date()).getTime()}) : null;
  useEffect(() => {
    if (needed !== null) props.onNeedQueueDays(needed);
  }, [needed]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleDays = useMemo(
    () =>
      local.days
        .map(day => ({...day, items: day.items.filter(item => item.type === 'slot' || (item.postId !== null && local.posts[item.postId] !== undefined))}))
        .map(day => (showSlots || !channelScope ? day : {...day, items: day.items.filter(item => item.type === 'post')}))
        .filter(day => day.items.length > 0),
    [local, showSlots, channelScope],
  );
  const queueHasPosts = Object.values(local.posts).some(post => post.status === 'scheduled');
  const maxDays = page.queue?.maxQueueDays ?? 0;
  const canLoadMoreTimes = (channelScope ? !props.hasMore && showSlots && visibleDays.some(day => day.items.some(item => item.type === 'slot')) : !queueHasPosts && visibleDays.length > 0) && (page.queue?.queueDays ?? 0) < maxDays;
  const channels = useMemo(() => Object.fromEntries((channel ? [channel] : accounts).map(account => [account.id, account])), [channel, accounts]);
  const publishing = tab === 'queue' ? (page.queue?.publishing ?? []) : [];
  const empty = tab === 'queue' ? visibleDays.length === 0 && publishing.length === 0 : posts.length === 0;

  const guarded = async (guess: (queue: QueueView) => QueueView, request: () => Promise<void>) => {
    if (reordering.current) return;
    reordering.current = true;
    setLocal(guess);
    try {
      await request();
    } catch (failure) {
      setLocal(queueSource);
      toast.error(failure instanceof Error && failure.message ? failure.message : t('The queue is being updated. Please try again.'), {id: 'queue-reorder-error-toast'});
    } finally {
      reordering.current = false;
      props.onSettled();
    }
  };

  const groups = useMemo(() => {
    const map = new Map<string, PostCardDto[]>();
    for (const post of posts) {
      const at = tab === 'drafts' ? post.scheduledAt : postAttemptAt(post);
      const key = at ? dayKey(at) : NO_TIME;
      map.set(key, [...(map.get(key) ?? []), post]);
    }
    return [...map].map(([key, rows]) => ({key, posts: rows}));
  }, [posts, tab, dayKey]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinel.current;
    if (!element || !props.hasMore || props.loadingMore || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && props.onLoadMore(), {rootMargin: '400px'});
    observer.observe(element);
    return () => observer.disconnect();
  }, [props.hasMore, props.loadingMore, props.onLoadMore, groups.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const [emptyTitle, emptyDescription] = EMPTY_TITLES[tab];

  if (!hasListData && !hasChannels) {
    return (
      <EmptyState icon={LayoutGrid} title={t('Welcome to Plunk 👋')} description={t('Connect a channel to start planning and publishing your posts.')} action={
        <div className="flex flex-wrap items-center justify-center gap-2" data-testid="publish-welcome">
          {actions.canManageAccounts && <Button data-testid="publish-welcome-connect" onClick={props.onConnect}><Plus className="size-4" />{t('Connect channel')}</Button>}
          {props.canInvite && <Button variant="outline" data-testid="publish-welcome-invite" onClick={props.onInvite}><Users className="size-4" />{t('Invite your team')}</Button>}
        </div>
      } />
    );
  }
  if (!hasListData) {
    return (
      <EmptyState icon={FileText} title={t(emptyTitle)} description={t(emptyDescription)} action={
        <div className="flex flex-wrap items-center justify-center gap-2" data-testid={`publish-empty-${tab}`}>
          <Button data-testid={`publish-empty-new-post-${tab}`} onClick={() => props.onNewPost()}><Plus className="size-4" />{t('New post')}</Button>
          {actions.canManageAccounts && <Button variant="outline" data-testid="publish-empty-connect-more" onClick={props.onConnect}><LayoutGrid className="size-4" />{t('Connect more channels')}</Button>}
        </div>
      } />
    );
  }
  if (props.loading && posts.length === 0 && !page.queue) return <PostListSkeleton tab={tab} variant={showsQueueSlots ? 'timeline' : 'list'} />;
  if (empty) return <EmptyState icon={FileText} title={t('No posts match your search.')} description={t('Try a different search.')} />;

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain pb-px" data-testid="posts-scroll">
      <div className={`mx-auto flex w-full max-w-[900px] flex-col px-4 pb-12 pt-6 md:px-12 ${tab === 'queue' ? '' : 'gap-10'}`} id="posts-body">
        {tab === 'queue' ? (
          <QueueTimeline
            days={visibleDays}
            posts={local.posts}
            publishing={publishing}
            queueDays={page.queue?.queueDays ?? 0}
            canLoadMoreTimes={canLoadMoreTimes}
            channels={channels}
            displayTimezone={timezone}
            reorderable={actions.canPublishDirectly && !props.filtered && !reordering.current}
            slotDrop={channelScope}
            now={props.now}
            onReorder={(channelId, ids) => void guarded(queue => withChannelOrder(queue, channelId, ids), () => props.onReorder(channelId, ids))}
            onMoveToSlot={(postId, slot) => local.posts[postId] && void guarded(queue => withPostInSlot(queue, postId, slot, dayKey), () => props.onMoveToSlot(postId, slot))}
            onMoveTop={props.onMoveTop}
            onLoadMoreTimes={props.onNeedQueueDays}
            onNewPost={slot => props.onNewPost(slot)}
          />
        ) : (
          groups.map(group => (
            <section key={group.key} className="flex flex-col gap-6" data-testid={`publish-day-${group.key}`}>
              {group.key === NO_TIME ? <h2 className="text-base font-medium leading-5">{t('Unscheduled')}</h2> : <DayHeading dayKey={group.key} timezone={timezone} now={props.now} />}
              {group.posts.map(post => <PostCard key={post.id} post={post} tab={tab} displayTimezone={timezone} />)}
            </section>
          ))
        )}
        {props.hasMore && <div ref={sentinel} className="py-5 text-center text-sm text-neutral-500" role="status" data-testid="posts-sentinel">{props.loadingMore ? t('Loading more...') : <Button variant="ghost" size="sm" data-testid="posts-load-more" onClick={props.onLoadMore}>{t('Load more')}</Button>}</div>}
      </div>
    </div>
  );
}
