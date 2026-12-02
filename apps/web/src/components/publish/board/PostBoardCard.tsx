import type {PostCardDto} from '@plunk/types';
import {Badge} from '@plunk/ui';
import {Play} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {isImage} from '../../../lib/media/mediaType';
import {contentTypeBadge, postChannelLabel, postDisplayStatus, postPreview, postShownAt, postThumbnail} from '../../../lib/publish/postCard';
import {ChannelAvatar} from './ChannelAvatar';
import {usePostActions} from './PostActionsContext';
import {PostCardLabels} from './PostCardLabels';
import {PostCardMenu, type PostCardMenuAction} from './PostCardMenu';
import {PostDetailsDialog} from './PostDetailsDialog';
import {PostStatusBadge} from './PostStatusBadge';

/** A post on the board (TryPost `PostBoardCard`): channel, time, content-type and status badges, the text and a thumbnail; a click or Enter opens its details. */
export function PostBoardCard({post, showStatus, timezone}: {post: PostCardDto; showStatus: boolean; timezone: string}) {
  const {t, locale} = useTranslation();
  const actions = usePostActions();
  const [details, setDetails] = useState(false);
  const [mounted, setMounted] = useState(false);
  const frame = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const thumbnail = postThumbnail(post);
  const video = thumbnail !== null && !isImage(thumbnail);
  const shownAt = postShownAt(post);
  const text = postPreview(post).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const channel = postChannelLabel(post) || t('No channel');
  const badge = contentTypeBadge(post.platform, post.contentType);
  const time = shownAt ? formatMonthDayTime(shownAt, timezone, locale) : t('No time');

  // A video loads its frame once its card first comes near the screen, never for the whole board at once.
  useEffect(() => {
    const element = frame.current;
    if (!video || near || !element) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (typeof IntersectionObserver === 'undefined') return setNear(true);
    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && (setNear(true), observer.disconnect()), {rootMargin: '200px'});
    observer.observe(element);
    return () => observer.disconnect();
  }, [video, near]);

  const open = () => {
    setMounted(true);
    setDetails(true);
  };
  const select = (action: PostCardMenuAction) => {
    if (action === 'details') open();
    else if (action === 'retry') void actions.retry(post);
    else if (action === 'publish_now') void actions.schedule(post, 'publish_now');
    else if (action === 'move_drafts') void actions.schedule(post, 'draft');
    else if (action === 'duplicate') void actions.duplicate(post);
    else if (action === 'share_link') actions.shareLink(post);
    else if (action === 'copy_link') actions.copyLink(post);
    else if (action === 'delete') actions.remove(post);
  };

  return (
    <div className="relative flex flex-col gap-2 rounded-lg border border-neutral-200 bg-white p-3 shadow-sm focus-within:outline-2 focus-within:outline-neutral-900" data-testid={`board-card-${post.id}`}>
      <div role="button" tabIndex={0} className="flex cursor-pointer flex-col gap-2 outline-none after:absolute after:inset-0" aria-label={[channel, time, text || t('No content')].join(' · ')} data-testid={`board-card-open-${post.id}`} onClick={open} onKeyDown={event => (event.key === 'Enter' || event.key === ' ') && (event.preventDefault(), open())}>
        <div className="flex min-w-0 items-center gap-2 pe-9 text-xs text-neutral-500">
          {post.platform && <ChannelAvatar account={post.socialAccount} platform={post.platform} size={20} name={channel} />}
          <span className="min-w-0 truncate font-medium text-neutral-900">{channel}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-neutral-500">
          {shownAt ? <time dateTime={shownAt} data-testid={`board-card-time-${post.id}`}>{time}</time> : <span data-testid={`board-card-no-time-${post.id}`}>{time}</span>}
          {badge && <Badge variant="secondary" className="h-5 px-1.5" data-testid={`board-card-content-type-${post.id}`}>{t(badge)}</Badge>}
          {showStatus && <PostStatusBadge status={postDisplayStatus(post)} compact data-testid={`board-card-status-${post.id}`} />}
        </div>
        <div className="flex gap-2">
          <p className={`line-clamp-3 min-w-0 flex-1 text-sm ${text ? '' : 'text-neutral-500'}`}>{text || t('No content')}</p>
          {thumbnail && (
            <span ref={frame} className="relative size-14 shrink-0 overflow-hidden rounded-md bg-neutral-100" data-testid={`board-card-thumbnail-${post.id}`}>
              {!video ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumbnail.url} alt="" className="size-full object-cover" loading="lazy" />
              ) : (
                <>
                  {near && <video src={`${thumbnail.url}#t=0.1`} preload="metadata" muted playsInline className="size-full object-cover" data-testid={`board-card-video-${post.id}`} />}
                  <Play className="absolute left-1/2 top-1/2 size-6 -translate-x-1/2 -translate-y-1/2 rounded-full bg-neutral-900/60 p-1.5 text-white" aria-hidden="true" />
                </>
              )}
            </span>
          )}
        </div>
      </div>
      <PostCardLabels className="relative z-10" postId={post.id} labels={post.labels} testKey={`board-${post.id}`} />
      {actions.canCreatePost && (
        <div className="absolute end-2 top-2 z-10">
          <PostCardMenu post={post} testKey={`board-${post.id}`} movable={false} triggerTestId={`board-card-menu-${post.id}`} onSelect={select} />
        </div>
      )}
      {mounted && <PostDetailsDialog post={post} testKey={post.id} timezone={timezone} open={details} onOpenChange={setDetails} />}
    </div>
  );
}
