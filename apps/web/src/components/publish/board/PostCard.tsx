import type {PostCardDto} from '@plunk/types';
import {Badge, Button} from '@plunk/ui';
import {ExternalLink, GripVertical, Hourglass, ListOrdered, Loader2, PauseCircle, Pencil, Pin, RotateCw, Send} from 'lucide-react';
import {useEffect, useState} from 'react';

import {formatTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {isImage, isVideo} from '../../../lib/media/mediaType';
import {contentTypeBadge, isDeletedOnNetwork, isEditablePost, postAttemptAt, postChannelLabel, postDisplayStatus, postPermalink, postPreview, postThreadOf, relativeTime} from '../../../lib/publish/postCard';
import type {QueueMove} from '../../../lib/publish/queue';
import {FacebookCoverWarningCard} from '../FacebookCoverWarningCard';
import {YouTubeCoverWarningCard} from '../YouTubeCoverWarningCard';
import {InstagramCommentWarningCard} from '../InstagramCommentWarningCard';
import {MediaLightbox} from '../composer/media/MediaLightbox';
import {ImportedCover} from './ImportedCover';
import {NetworkIcon, networkLabel} from '../NetworkIcon';
import {ApprovalActions} from '../approvals/ApprovalActions';
import {RecurrenceDialog, RecurrenceMarker} from '../recurrence/RecurrenceDialog';
import {AddToQueueButton} from './AddToQueueButton';
import {ChannelAvatar} from './ChannelAvatar';
import {Hint} from './Hint';
import {usePostActions} from './PostActionsContext';
import {PostCardLabels} from './PostCardLabels';
import {PostCardMenu, type PostCardMenuAction} from './PostCardMenu';
import {PostDetailsDialog} from './PostDetailsDialog';
import {PostDeletedOnNetworkPopover, PostFailurePopover} from './PostPopovers';
import {PostStatusBadge} from './PostStatusBadge';

const MAX_THUMBNAILS = 4;

/** How the post was timed: on Sent for every post (an imported one counts as custom), elsewhere only while it waits to go out. */
function scheduleModeOf(post: PostCardDto, tab: string): 'queue' | 'custom' | null {
  const imported = post.origin === 'network';
  if (tab === 'sent' && imported) return 'custom';
  if (tab === 'sent') return post.scheduleMode;
  if (imported) return null;
  return post.status === 'scheduled' || post.status === 'pending_approval' ? post.scheduleMode : null;
}

/** The thread of a card: the post's text, then each reply with its own text and media, as the composer previews it. */
function CardThread({post, testKey}: {post: PostCardDto; testKey: string}) {
  const {t} = useTranslation();
  const replies = postThreadOf(post);
  return (
    <div className="flex flex-col gap-3" data-testid={`post-thread-${testKey}`}>
      <p className="line-clamp-4 whitespace-pre-line text-sm" data-testid={`post-thread-post-${testKey}-0`}>{postPreview(post) || t('No content')}</p>
      {replies.map((reply, index) => (
        <div key={index} className="flex flex-col gap-2 border-s-2 border-neutral-200 ps-3" data-testid={`post-thread-post-${testKey}-${index + 1}`}>
          <p className="line-clamp-4 whitespace-pre-line text-sm">{reply.text}</p>
          {reply.media.filter(item => isImage(item) || isVideo(item)).slice(0, 2).map(item => isImage(item) ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={item.id} src={item.url} alt="" className="size-16 rounded-md object-cover" data-testid={`post-thread-media-${testKey}-${index + 1}`} />
          ) : null)}
        </div>
      ))}
    </div>
  );
}

/**
 * A post on the Publish list (TryPost `PostTimelineCard`): its time and what it is on the left; on the right the card with the channel,
 * its text and pictures, its labels, and a footer with who made it and the actions that fit its status.
 */
export function PostCard({post, tab, displayTimezone, canMoveToTop = false, canMoveUp = false, canMoveDown = false, draggable = false, gutterHandle = false, movable = true, onMove, onDetails, detailsOpen: initialOpen = false}: {
  post: PostCardDto;
  tab: 'queue' | 'drafts' | 'sent' | 'approvals';
  displayTimezone: string;
  canMoveToTop?: boolean;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  draggable?: boolean;
  gutterHandle?: boolean;
  movable?: boolean;
  onMove?: (direction: QueueMove) => void;
  onDetails?: (open: boolean) => void;
  detailsOpen?: boolean;
}) {
  const {t, locale} = useTranslation();
  const actions = usePostActions();
  const [detailsOpen, setDetailsOpen] = useState(initialOpen);
  const [recurrenceOpen, setRecurrenceOpen] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);
  useEffect(() => onDetails?.(detailsOpen), [detailsOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const account = post.socialAccount;
  const platform = post.platform;
  const publishing = post.status === 'publishing';
  const retryAt = post.publishStatus === 'retrying' ? post.retryAt : null;
  const inReview = publishing && post.publishStatus === 'pending_review';
  const editable = isEditablePost(post);
  const time = tab === 'sent' ? postAttemptAt(post) : publishing ? (post.scheduledAt ?? post.updatedAt) : post.scheduledAt;
  const mode = scheduleModeOf(post, tab);
  const deleted = isDeletedOnNetwork(post);
  const permalink = postPermalink(post);
  const badge = contentTypeBadge(platform, post.contentType);
  const visuals = post.media.filter(item => isImage(item) || isVideo(item));
  const thumbnails = visuals.slice(0, MAX_THUMBNAILS);
  const hiddenVisuals = Math.max(0, visuals.length - MAX_THUMBNAILS);
  const thread = postThreadOf(post);
  const hasFailure = post.status === 'failed';
  const showStatus = !(tab === 'drafts' && post.status === 'draft') && post.status !== 'scheduled' && post.status !== 'published';
  const channel = platform ? postChannelLabel(post) : '';
  const clock = (at: string) => formatTime(at, displayTimezone, locale);

  const open = () => (editable ? actions.edit(post) : setDetailsOpen(true));
  const select = (action: PostCardMenuAction) => {
    switch (action) {
      case 'move_top': onMove?.('top'); break;
      case 'move_up': onMove?.('up'); break;
      case 'move_down': onMove?.('down'); break;
      case 'retry': void actions.retry(post); break;
      case 'recurrence': setRecurrenceOpen(true); break;
      case 'publish_now': void actions.schedule(post, 'publish_now'); break;
      case 'move_drafts': void actions.schedule(post, 'draft'); break;
      case 'duplicate': void actions.duplicate(post); break;
      case 'details': setDetailsOpen(true); break;
      case 'share_link': actions.shareLink(post); break;
      case 'copy_link': actions.copyLink(post); break;
      case 'delete': actions.remove(post); break;
    }
  };

  return (
    <div className="group/post relative grid grid-cols-1 gap-y-2 md:grid-cols-[71px_minmax(0,1fr)] md:gap-x-8" data-testid={`post-card-${post.id}`} data-post-id={post.id}>
      <div className="flex flex-wrap items-center gap-2 md:flex-col md:flex-nowrap md:items-start">
        <span className="inline-flex items-center gap-1">
          {draggable && <GripVertical className={`size-4 cursor-grab text-neutral-400 ${gutterHandle ? 'shrink-0 md:absolute md:left-[79px] md:top-0.5 md:opacity-0 md:group-focus-within/post:opacity-100 md:group-hover/post:opacity-100' : 'md:-ms-5'}`} data-testid={`post-drag-handle-${post.id}`} aria-hidden="true" />}
          {time ? <time className="text-sm font-medium" dateTime={time} data-testid={`post-time-${post.id}`}>{clock(time)}</time> : <span className="whitespace-nowrap text-sm font-medium text-neutral-500" data-testid={`post-no-time-${post.id}`}>{t('No time')}</span>}
        </span>
        {mode && (
          <span className="inline-flex items-center gap-0.5 text-xs text-neutral-500" data-testid={`post-schedule-mode-${post.id}`} data-mode={mode}>
            {mode === 'queue' ? <ListOrdered className="size-3" /> : <Pin className="size-3" />}
            {mode === 'queue' ? t('Queue') : t('Custom')}
          </span>
        )}
        {post.recurrence && <RecurrenceMarker post={post} />}
        {deleted && <PostDeletedOnNetworkPopover post={post} testKey={post.id} />}
        {post.instagramCommentSkipped && <InstagramCommentWarningCard postId={post.id} skipped />}
        {post.facebookCoverWarning && <FacebookCoverWarningCard postId={post.id} />}
        {post.youtubeThumbnailWarning && <YouTubeCoverWarningCard postId={post.id} warning={post.youtubeThumbnailWarning} />}
        {showStatus && hasFailure ? <PostFailurePopover post={post} testKey={post.id} attemptedAt={time ?? null} timezone={displayTimezone} /> : showStatus && !publishing && !deleted ? <PostStatusBadge status={postDisplayStatus(post)} data-testid={`post-status-${post.id}`} /> : null}
      </div>
      <article className="min-w-0 overflow-hidden rounded-xl border border-neutral-200 bg-white">
        {publishing && (
          <div className="relative flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-neutral-200 bg-neutral-50 px-4 py-2.5 text-sm" role="status" data-testid={`post-publishing-${post.id}`}>
            {retryAt ? (
              <span className="inline-flex items-center gap-2" data-testid={`post-limit-retry-${post.id}`}><PauseCircle className="size-4 text-neutral-500" aria-hidden="true" />{t('Retrying at {time}', {time: clock(retryAt)})}</span>
            ) : inReview ? (
              <span className="inline-flex items-center gap-2" data-testid={`post-in-review-${post.id}`}><Hourglass className="size-4 text-neutral-500" aria-hidden="true" />{t('In review by the network')}</span>
            ) : (
              <span className="inline-flex items-center gap-2"><Loader2 className="size-4 animate-spin text-neutral-500" aria-hidden="true" />{platform ? t('Publishing on {network}…', {network: networkLabel(platform)}) : t('Publishing…')}</span>
            )}
          </div>
        )}
        <div className={`relative flex gap-4 p-4 md:gap-6 ${publishing ? 'opacity-70' : ''}`}>
          <div role="button" tabIndex={0} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-4 outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-neutral-900" draggable={draggable ? false : undefined} data-testid={`post-open-${post.id}`} onClick={open} onKeyDown={event => (event.key === 'Enter' || event.key === ' ') && (event.preventDefault(), open())}>
            <div className="flex items-center gap-3">
              {platform && <ChannelAvatar account={account} platform={platform} name={channel} />}
              <p className="min-w-0 truncate text-sm font-medium leading-tight">{channel}</p>
              {badge && <Badge variant="secondary" className="ms-auto h-6 gap-1.5 px-2" data-testid={`post-content-type-${post.id}`}>{t(badge)}</Badge>}
            </div>
            {thread.length > 0 ? <CardThread post={post} testKey={post.id} /> : <p className={`line-clamp-4 whitespace-pre-line text-sm ${postPreview(post) ? '' : 'text-neutral-500'}`}>{postPreview(post) || t('No content')}</p>}
          </div>
          {thumbnails.length > 0 && thread.length === 0 && (
            <div className={`relative z-10 grid w-24 shrink-0 content-start gap-2 md:w-[180px] ${thumbnails.length > 1 ? 'grid-cols-2' : ''}`}>
              {thumbnails.map((item, index) => (
                <button key={item.id} type="button" aria-label={t('Open media')} className="group/thumb relative block aspect-square cursor-zoom-in overflow-hidden rounded-md border border-neutral-200 bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900" draggable={draggable ? false : undefined} data-testid={`post-thumbnail-${post.id}-${index}`} onClick={() => setLightbox(index)}>
                  {isImage(item) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.url} alt="" className="size-full object-cover" loading="lazy" draggable={draggable ? false : undefined} />
                  ) : (
                    <span className="flex size-full items-center justify-center" data-testid={`post-thumbnail-video-${post.id}-${index}`}><Send className="size-5 text-neutral-500" aria-hidden="true" /></span>
                  )}
                </button>
              ))}
              {hiddenVisuals > 0 && <button type="button" aria-label={t('Open media')} className="absolute bottom-1.5 right-1.5 inline-flex size-6 items-center justify-center rounded-full bg-neutral-900/60 text-xs font-medium text-white" data-testid={`post-thumbnail-more-${post.id}`} onClick={() => setLightbox(MAX_THUMBNAILS)}>+{hiddenVisuals}</button>}
            </div>
          )}
          {post.origin === 'network' && thumbnails.length === 0 && thread.length === 0 && <ImportedCover postId={post.id} meta={post.meta} platformUrl={post.platformUrl} />}
          <MediaLightbox items={visuals} startIndex={lightbox ?? 0} open={lightbox !== null} onOpenChange={value => !value && setLightbox(null)} />
        </div>
        {!publishing && <PostCardLabels className="-mt-1 px-4 pb-4" postId={post.id} labels={post.labels} testKey={post.id} />}
        {post.status === 'pending_approval' && <div className="mx-2 rounded-xl border border-neutral-200 p-3"><ApprovalActions post={post} timezone={displayTimezone} /></div>}
        <div className="m-2 flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl bg-neutral-50 p-3" data-testid={`post-footer-${post.id}`}>
          <p className={`min-w-0 truncate text-sm ${post.origin === 'network' ? 'max-sm:hidden' : ''}`}>
            {post.origin === 'network' && platform ? (
              <Hint label={t('This was published directly from {network}', {network: networkLabel(platform)})} testId={`post-published-via-tooltip-${post.id}`}>
                <span className="inline-flex cursor-default items-center gap-1" tabIndex={0} data-testid={`post-published-via-${post.id}`}>{t('Published via')}<NetworkIcon platform={platform} colored data-testid={`post-published-via-icon-${post.id}`} />{networkLabel(platform)}</span>
              </Hint>
            ) : post.author ? (
              <span data-testid={`post-created-by-${post.id}`}>{t('Created by {name} {when}', {name: post.author.email, when: relativeTime(post.createdAt, locale)})}</span>
            ) : null}
          </p>
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1 max-sm:ms-auto" data-testid={`post-actions-${post.id}`}>
            {actions.canCreatePost && tab === 'drafts' && account && <AddToQueueButton post={post} account={account} />}
            {permalink && platform && (
              <Hint label={t('Open post on {network}', {network: networkLabel(platform)})} testId={`post-view-tooltip-${post.id}`}>
                <Button asChild variant="outline" data-testid={`post-view-${post.id}`}><a href={permalink} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" />{t('View post')}</a></Button>
              </Hint>
            )}
            {post.canRetry && (
              <Button type="button" variant="outline" data-testid={`post-retry-button-${post.id}`} onClick={() => void actions.retry(post)}><RotateCw className="size-4" />{t('Try again')}</Button>
            )}
            {actions.canPublishDirectly && post.status === 'scheduled' && (
              <Button type="button" variant="outline" data-testid={`post-publish-now-${post.id}`} onClick={() => void actions.schedule(post, 'publish_now')}><Send className="size-4" />{t('Publish Now')}</Button>
            )}
            {actions.canCreatePost && editable && (
              <Hint label={t('Edit')}><Button type="button" variant="outline" size="icon" aria-label={t('Edit')} data-testid={`post-edit-${post.id}`} onClick={() => actions.edit(post)}><Pencil className="size-4" /></Button></Hint>
            )}
            {actions.canCreatePost && !publishing && <PostCardMenu post={post} testKey={post.id} recurrence canMoveToTop={canMoveToTop} canMoveUp={canMoveUp} canMoveDown={canMoveDown} movable={movable} onSelect={select} />}
            {recurrenceOpen && <RecurrenceDialog post={post} open onOpenChange={setRecurrenceOpen} />}
            {actions.canCreatePost && <PostDetailsDialog post={post} testKey={post.id} timezone={displayTimezone} open={detailsOpen} onOpenChange={setDetailsOpen} />}
          </div>
        </div>
      </article>
    </div>
  );
}
