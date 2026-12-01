import type {PostCardDto, QueueTimelineDay, QueueTimelineItem} from '@plunk/types';
import {Plus} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {formatTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {computeQueueMoves, dropOrder, type QueueMove, queueSlotKey, type QueueSlotTarget, resolveQueueMove} from '../../../lib/publish/queue';
import {NetworkIcon, networkLabel} from '../NetworkIcon';
import {DayHeading} from './DayHeading';
import {usePostActions} from './PostActionsContext';
import {PostCard} from './PostCard';

const MORE_DAYS = 14;
const IMMINENCE_TICK_MS = 30_000;

interface Channel {
  id: string;
  platform: string;
  displayName: string | null;
  username: string | null;
}

/** A free posting time on the timeline: the time and a button that opens the composer at that time and channel (TryPost `QueueSlotRow`). */
function QueueSlotRow({item, channel, timezone, dropTarget, onNewPost, handlers}: {item: QueueTimelineItem; channel: Channel | null; timezone: string; dropTarget: boolean; onNewPost: (slot: QueueSlotTarget) => void; handlers?: React.HTMLAttributes<HTMLDivElement>}) {
  const {t, locale} = useTranslation();
  const actions = usePostActions();
  const key = `${item.channelId}-${Math.floor(Date.parse(item.at) / 1000)}`;
  const name = channel?.displayName || channel?.username || '';
  const time = formatTime(item.at, timezone, locale);
  const Tag = actions.canCreatePost ? 'button' : 'div';
  return (
    <div className="group/slot grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-4 md:grid-cols-[71px_minmax(0,1fr)] md:gap-x-8" data-testid={`queue-slot-${key}`} data-drop-target={dropTarget ? '' : undefined} {...handlers}>
      <time className="text-sm font-medium" dateTime={item.at}>{time}</time>
      <Tag
        {...(actions.canCreatePost ? {type: 'button' as const, onClick: () => onNewPost({channelId: item.channelId, at: item.at}), 'data-testid': `queue-slot-new-${key}`} : {})}
        className={`flex h-12 min-w-0 items-center gap-1 rounded-xl border border-dashed border-neutral-300 bg-white px-2 text-sm font-medium leading-none ${dropTarget ? 'border-neutral-900 bg-neutral-50' : ''} ${actions.canCreatePost ? 'hover:bg-neutral-50' : ''}`}
        aria-label={channel ? t('Add a post to {channel} on {network} at {time}', {channel: name, network: networkLabel(channel.platform), time}) : undefined}
        title={name || undefined}
      >
        {channel && <NetworkIcon platform={channel.platform} colored className="size-4 shrink-0" data-testid={`queue-slot-icon-${key}`} />}
        {actions.canCreatePost ? <><Plus className="size-4 shrink-0" />{t('New')}</> : <span className="truncate font-normal text-neutral-500">{name}</span>}
      </Tag>
    </div>
  );
}

/**
 * The queue: the posts being published, then each day with its scheduled posts and free posting times (TryPost `QueueTimeline`). A queued post
 * moves from its menu (to the top, up, down) or by dragging; a post with its own time moves only to a free time, and only on a channel's page.
 */
export function QueueTimeline({days, posts, publishing, queueDays, canLoadMoreTimes, channels, displayTimezone, reorderable, slotDrop, onReorder, onMoveToSlot, onMoveTop, onLoadMoreTimes, onNewPost, now}: {
  days: QueueTimelineDay[];
  posts: Record<string, PostCardDto>;
  publishing: PostCardDto[];
  queueDays: number;
  canLoadMoreTimes: boolean;
  channels: Record<string, Channel>;
  displayTimezone: string;
  reorderable: boolean;
  slotDrop: boolean;
  onReorder: (channelId: string, orderedPostIds: string[]) => void;
  onMoveToSlot: (postId: string, slot: QueueSlotTarget) => void;
  onMoveTop: (post: PostCardDto) => void;
  onLoadMoreTimes: (days: number) => void;
  onNewPost: (slot: QueueSlotTarget) => void;
  now?: () => Date;
}) {
  const {t} = useTranslation();
  const [tick, setTick] = useState(() => (now ? now() : new Date()).getTime());
  useEffect(() => {
    const timer = window.setInterval(() => setTick((now ? now() : new Date()).getTime()), IMMINENCE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [now]);

  const moves = useMemo(() => computeQueueMoves({days, posts, reorderable, slotDrop, now: tick}), [days, posts, reorderable, slotDrop, tick]);
  const dragging = useRef<{postId: string; channelId: string; queued: boolean} | null>(null);
  const [indicator, setIndicator] = useState<{postId: string; edge: 'top' | 'bottom'} | null>(null);
  const [slotKey, setSlotKey] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  const move = (post: PostCardDto, direction: QueueMove) => {
    const action = resolveQueueMove(moves, post, direction);
    if (!action) return;
    if (action.kind === 'top') onMoveTop(post);
    else if (action.kind === 'reorder') onReorder(action.channelId, action.orderedPostIds);
    else onMoveToSlot(action.postId, action.slot);
  };

  const finish = () => {
    dragging.current = null;
    setIndicator(null);
    setSlotKey(null);
    setDragId(null);
  };
  const edgeOf = (event: React.DragEvent): 'top' | 'bottom' => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
  };
  const postHandlers = (postId: string): React.HTMLAttributes<HTMLDivElement> => {
    const drag = moves.draggables[postId];
    return {
      draggable: drag ? true : undefined,
      onDragStart: drag ? event => {
        dragging.current = drag;
        setDragId(postId);
        event.dataTransfer?.setData('text/plain', postId);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      } : undefined,
      onDragOver: event => {
        const from = dragging.current;
        const over = posts[postId];
        if (!from || !from.queued || !over || over.socialAccountId !== from.channelId || !moves.draggables[postId]?.queued || postId === from.postId) return;
        event.preventDefault();
        setIndicator({postId, edge: edgeOf(event)});
      },
      onDrop: event => {
        const from = dragging.current;
        const over = posts[postId];
        if (from?.queued && over && over.socialAccountId === from.channelId && moves.draggables[postId]?.queued) {
          event.preventDefault();
          const next = dropOrder(moves.channelQueues[from.channelId] ?? [], from.postId, postId, edgeOf(event));
          if (next) onReorder(from.channelId, next);
        }
        finish();
      },
      onDragEnd: finish,
    };
  };
  const slotHandlers = (item: QueueTimelineItem): React.HTMLAttributes<HTMLDivElement> | undefined => {
    if (!slotDrop || !reorderable) return undefined;
    const slot = {channelId: item.channelId, at: item.at};
    return {
      onDragOver: event => {
        if (!dragging.current || dragging.current.channelId !== slot.channelId) return;
        event.preventDefault();
        setSlotKey(queueSlotKey(slot));
      },
      onDragLeave: () => setSlotKey(null),
      onDrop: event => {
        const from = dragging.current;
        if (from && from.channelId === slot.channelId) {
          event.preventDefault();
          onMoveToSlot(from.postId, slot);
        }
        finish();
      },
    };
  };

  return (
    <div className="flex flex-col gap-10">
      {publishing.length > 0 && (
        <section className="flex flex-col gap-6" data-testid="queue-publishing">
          <h2 className="text-base font-medium leading-5">{t('Publishing now')}</h2>
          {publishing.map(post => <PostCard key={post.id} post={post} tab="queue" displayTimezone={displayTimezone} movable={false} />)}
        </section>
      )}
      {days.map(day => (
        <section key={day.date} className="flex flex-col gap-6" data-testid={`queue-day-${day.date}`}>
          <DayHeading dayKey={day.date} timezone={displayTimezone} now={now} />
          {day.items.map(item => {
            const post = item.postId ? posts[item.postId] : undefined;
            if (item.type === 'post' && post) {
              const position = moves.positions[post.id];
              return (
                <div key={`post-${post.id}`} className={`relative transition-opacity duration-150 ${dragId === post.id ? 'opacity-40' : ''}`} data-dragging={dragId === post.id ? '' : undefined} data-testid={`queue-item-${post.id}`} {...postHandlers(post.id)}>
                  {indicator?.postId === post.id && <div className={`pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-neutral-900 md:left-[103px] ${indicator.edge === 'top' ? '-top-[13px]' : '-bottom-[13px]'}`} data-testid={`queue-drop-indicator-${post.id}`} data-edge={indicator.edge} />}
                  <PostCard post={post} tab="queue" displayTimezone={displayTimezone} canMoveToTop={position?.canMoveToTop ?? false} canMoveUp={position?.canMoveUp ?? false} canMoveDown={position?.canMoveDown ?? false} draggable={post.id in moves.draggables} gutterHandle={slotDrop} movable={post.id in moves.positions} onMove={direction => move(post, direction)} />
                </div>
              );
            }
            if (item.type === 'slot') {
              return <QueueSlotRow key={`slot-${item.channelId}-${item.at}`} item={item} channel={channels[item.channelId] ?? null} timezone={displayTimezone} dropTarget={slotKey === queueSlotKey({channelId: item.channelId, at: item.at})} onNewPost={onNewPost} handlers={slotHandlers(item)} />;
            }
            return null;
          })}
        </section>
      ))}
      {canLoadMoreTimes && (
        <div className="-mt-6 flex justify-center p-4">
          <button type="button" className="inline-flex items-center gap-1 rounded-md text-base leading-4 text-neutral-500 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900" data-testid="queue-more-times" onClick={() => onLoadMoreTimes(queueDays + MORE_DAYS)}>
            <Plus className="size-4" />{t('More times')}
          </button>
        </div>
      )}
    </div>
  );
}
