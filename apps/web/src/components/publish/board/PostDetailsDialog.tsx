import type {PostCardDto} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Skeleton} from '@plunk/ui';
import {ExternalLink, FileText, MessageSquare, Pencil, Play, RotateCw, Send} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {isDocument, isVideo} from '../../../lib/media/mediaType';
import {isDeletedOnNetwork, isEditablePost, postChannelLabel, postDisplayStatus, postPermalink, postPreview, postThreadOf, relativeTime} from '../../../lib/publish/postCard';
import {MediaLightbox} from '../composer/media/MediaLightbox';
import {ApprovalActions} from '../approvals/ApprovalActions';
import {PostNotes} from '../notes/PostNotes';
import {PostMetricsBand} from './PostMetricsBand';
import {RecurrenceBanner} from '../recurrence/RecurrenceDialog';
import {useUser} from '../../../lib/hooks/useUser';
import {NetworkIcon, networkLabel} from '../NetworkIcon';
import {ChannelAvatar} from './ChannelAvatar';
import {Hint} from './Hint';
import {usePostActions} from './PostActionsContext';
import {PostCardLabels} from './PostCardLabels';
import {PostCardMenu, type PostCardMenuAction} from './PostCardMenu';
import {PostStatusBadge} from './PostStatusBadge';

/** The media of the post in one scrollable row below its text; a picture or video opens the lightbox, a document its file (TryPost `PostDetailsMedia`). */
function PostDetailsMedia({items, testKey, onOpen}: {items: PostCardDto['media']; testKey: string; onOpen: (index: number) => void}) {
  const {t} = useTranslation();
  return (
    <div className="flex gap-2 overflow-x-auto pb-1" data-testid={`post-details-media-${testKey}`}>
      {items.map((item, index) => {
        const base = 'relative size-[88px] shrink-0 overflow-hidden rounded-md border border-neutral-200 bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900';
        const id = `post-details-media-item-${testKey}-${index}`;
        if (isDocument(item)) {
          return (
            <a key={item.id} href={item.url} target="_blank" rel="noopener noreferrer" className={`${base} flex flex-col items-center justify-center gap-1 p-2 text-center`} data-testid={id}>
              <FileText className="size-6 text-neutral-500" aria-hidden="true" />
              <span className="line-clamp-2 break-all text-xs text-neutral-500">{item.original_filename || 'PDF'}</span>
            </a>
          );
        }
        return (
          <button key={item.id} type="button" aria-label={t('Open media')} className={`${base} cursor-zoom-in`} data-testid={id} onClick={() => onOpen(index)}>
            {isVideo(item) ? <span className="flex size-full items-center justify-center"><Play className="size-6 rounded-full bg-neutral-900/60 p-1.5 text-white" aria-hidden="true" /></span> : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={item.url} alt={typeof item.meta?.alt_text === 'string' ? item.meta.alt_text : ''} className="size-full object-cover" loading="lazy" />
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The details of a post (TryPost `PostDetailsDialog`): its status and time, the channel, the text (or its thread) and media, labels, and the
 * actions of its status. A post made together with others lists them in a rail on the left; picking one shows that post. The dialog opens
 * read-only; "Edit" hands the post to the composer.
 */
export function PostDetailsDialog({post, testKey, timezone, open, onOpenChange}: {post: PostCardDto; testKey: string; timezone: string; open: boolean; onOpenChange: (open: boolean) => void}) {
  const {t, locale} = useTranslation();
  const actions = usePostActions();
  const [group, setGroup] = useState<PostCardDto[] | null>(null);
  const [selectedId, setSelectedId] = useState(post.id);
  const [lightbox, setLightbox] = useState<{items: PostCardDto['media']; index: number} | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [noteCount, setNoteCount] = useState<number | null>(null);
  const {data: viewer} = useUser();
  const text = useRef<HTMLParagraphElement>(null);
  const grouped = (post.groupPostsCount ?? 0) > 1;

  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedId(post.id);
    setGroup(null);
    if (!grouped) return;
    let live = true;
    actions.loadGroup(post).then(rows => live && setGroup(rows), () => live && setGroup([]));
    return () => {
      live = false;
    };
  }, [open, post.id, grouped, post.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const siblings = group && group.length > 1 ? group : [];
  const current = selectedId === post.id ? post : (siblings.find(row => row.id === selectedId) ?? post);
  const key = current.id === post.id ? testKey : current.id;
  const channel = current.platform ? {platform: current.platform, account: current.socialAccount} : null;
  const permalink = postPermalink(current);
  const thread = postThreadOf(current);
  const content = postPreview(current);
  const moment = current.publishedAt ? {label: 'Published on {date}', at: current.publishedAt} : current.scheduledAt ? {label: 'Scheduled for {date}', at: current.scheduledAt} : null;
  const editable = isEditablePost(current);
  const at = (value: string) => formatMonthDayTime(value, timezone, locale);
  const label = (row: PostCardDto) => postChannelLabel(row) || (row.platform ? networkLabel(row.platform) : '');

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setExpanded(false);
  }, [current.id]);
  useEffect(() => {
    const element = text.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setClamped(element !== null && element.scrollHeight > element.clientHeight + 1);
  }, [content, open, expanded]);

  const select = (action: PostCardMenuAction) => {
    if (action === 'retry') void actions.retry(current);
    else if (action === 'publish_now') void actions.schedule(current, 'publish_now');
    else if (action === 'move_drafts') void actions.schedule(current, 'draft');
    else if (action === 'duplicate') void actions.duplicate(current);
    else if (action === 'share_link') actions.shareLink(current);
    else if (action === 'copy_link') actions.copyLink(current);
    else if (action === 'delete') actions.remove(current);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`gap-0 p-0 sm:overflow-hidden ${grouped ? 'sm:max-w-4xl' : 'sm:max-w-xl'}`} data-testid={`post-details-${testKey}`}>
        <div className="flex min-h-0 min-w-0 flex-col sm:max-h-[85dvh] sm:flex-row">
          {siblings.length > 0 ? (
            <aside className="flex shrink-0 flex-col gap-2 border-b border-neutral-200 p-4 sm:w-64 sm:overflow-y-auto sm:border-b-0 sm:border-e" data-testid={`post-details-rail-${testKey}`}>
              <p className="text-sm text-neutral-500">{t('Channels ({count})', {count: siblings.length})}</p>
              {siblings.map(sibling => {
                const status = postDisplayStatus(sibling);
                const when = sibling.publishedAt ?? sibling.scheduledAt;
                return (
                  <button key={sibling.id} type="button" className={`flex items-center gap-3 rounded-lg p-2 text-start hover:bg-neutral-100 ${sibling.id === current.id ? 'bg-neutral-100' : ''}`} aria-current={sibling.id === current.id ? 'true' : undefined} data-testid={`post-details-rail-item-${sibling.id}`} onClick={() => setSelectedId(sibling.id)}>
                    <ChannelAvatar account={sibling.socialAccount} platform={sibling.platform} name={label(sibling)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{label(sibling)}</span>
                      <span className="inline-flex items-center gap-1 text-xs text-neutral-500" data-testid={`post-details-rail-status-${sibling.id}`} data-status={sibling.status} data-display-status={status}>
                        {when ? at(when) : t('Unscheduled')}
                      </span>
                    </span>
                  </button>
                );
              })}
            </aside>
          ) : grouped && group === null ? (
            <div className="hidden shrink-0 flex-col gap-3 border-e border-neutral-200 p-4 sm:flex sm:w-64" data-testid={`post-details-rail-loading-${testKey}`}>
              <Skeleton className="h-4 w-24" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" />
            </div>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col gap-4 px-6 pb-4 pt-6 sm:overflow-y-auto" data-testid={`post-details-body-${testKey}`}>
            <DialogHeader className="pe-8">
              <DialogTitle>{t('Post Details')}</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-wrap items-center gap-2">
                  {isDeletedOnNetwork(current) ? <PostStatusBadge status="deleted_on_network" data-testid={`post-details-deleted-on-network-${testKey}`} /> : <PostStatusBadge status={postDisplayStatus(current)} data-testid={`post-details-status-${testKey}`} />}
                  <span className="text-sm text-neutral-500" data-testid={`post-details-time-${testKey}`}>{moment ? t(moment.label, {date: at(moment.at)}) : t('Unscheduled')}</span>
                </div>
              </DialogDescription>
            </DialogHeader>
            {thread.length === 0 && channel && (
              <section className="flex items-center gap-3" data-testid={`post-details-target-${current.id}`}>
                <ChannelAvatar account={channel.account} platform={channel.platform} name={label(current)} size={40} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{label(current)}</span>
                  {channel.account?.username && <span className="truncate text-xs text-neutral-500">@{channel.account.username}</span>}
                </span>
              </section>
            )}
            {thread.length > 0 ? (
              <div className="flex flex-col gap-3" data-testid={`post-details-thread-${key}`}>
                {[{text: content, media: current.media}, ...thread].map((row, index) => (
                  <div key={index} className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3" data-testid={`post-details-thread-post-${key}-${index}`}>
                    <p className="whitespace-pre-line break-words text-sm">{row.text || t('No content')}</p>
                    {row.media.length > 0 && <PostDetailsMedia items={row.media} testKey={`${key}-${index}`} onOpen={at_ => setLightbox({items: row.media, index: at_})} />}
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div className="flex flex-col items-start gap-1">
                  <p ref={text} className={`w-full whitespace-pre-line break-words text-sm ${content ? '' : 'text-neutral-500'} ${expanded ? '' : 'line-clamp-6'}`} data-testid={`post-details-text-${key}`}>{content || t('No content')}</p>
                  {clamped && !expanded && <button type="button" className="text-sm font-medium text-neutral-500 hover:text-neutral-900" data-testid={`post-details-see-more-${key}`} onClick={() => setExpanded(true)}>{t('See more')}</button>}
                </div>
                {current.media.length > 0 && <PostDetailsMedia items={current.media} testKey={key} onOpen={index => setLightbox({items: current.media, index})} />}
              </>
            )}
            <PostCardLabels key={current.id} postId={current.id} labels={current.labels} testKey={`details-${key}`} />
            {current.recurrence && <RecurrenceBanner post={current} timezone={timezone} />}
            {current.status === 'pending_approval' && <ApprovalActions post={current} timezone={timezone} />}
            {current.status === 'published' && current.publishStatus === 'published' && current.platform && <PostMetricsBand key={current.id} workspaceId={actions.workspaceId} postId={current.id} platform={current.platform} contentType={current.contentType ?? null} />}
            <div className="space-y-2" data-testid={`post-details-notes-${key}`}>
              <Button type="button" variant="ghost" size="sm" aria-expanded={notesOpen} data-testid={`post-details-notes-toggle-${key}`} onClick={() => setNotesOpen(open => !open)}>
                <MessageSquare className="size-4" />{notesOpen ? t('Hide notes') : t('Show notes')}{noteCount !== null && ` (${noteCount})`}
              </Button>
              {notesOpen && <PostNotes key={current.id} workspaceId={actions.workspaceId} postId={current.id} viewerId={viewer?.id} timezone={timezone} onCount={setNoteCount} />}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2" data-testid={`post-details-footer-${key}`}>
              <p className={`min-w-0 truncate text-sm ${current.origin === 'network' ? 'max-sm:hidden' : ''}`}>
                {current.origin === 'network' && channel ? (
                  <Hint label={t('This was published directly from {network}', {network: networkLabel(channel.platform)})} testId={`post-details-published-via-tooltip-${key}`}>
                    <span className="inline-flex cursor-default items-center gap-1" tabIndex={0} data-testid={`post-details-published-via-${key}`}>{t('Published via')}<NetworkIcon platform={channel.platform} colored data-testid={`post-details-published-via-icon-${key}`} />{networkLabel(channel.platform)}</span>
                  </Hint>
                ) : current.author ? <span data-testid={`post-details-created-by-${key}`}>{t('Created by {name} {when}', {name: current.author.email, when: relativeTime(current.createdAt, locale)})}</span> : null}
              </p>
              <div className="flex shrink-0 items-center gap-1 max-sm:ms-auto" data-testid={`post-details-actions-${key}`}>
                {permalink && <Button asChild variant="outline" data-testid={`post-details-view-${key}`}><a href={permalink} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" />{t('View post')}</a></Button>}
                {current.canRetry && <Button type="button" variant="outline" data-testid={`post-details-retry-${key}`} onClick={() => void actions.retry(current)}><RotateCw className="size-4" />{t('Try again')}</Button>}
                {current.status === 'scheduled' && actions.canPublishDirectly && <Button type="button" variant="outline" data-testid={`post-details-publish-now-${key}`} onClick={() => void actions.schedule(current, 'publish_now')}><Send className="size-4" />{t('Publish Now')}</Button>}
                {editable && <Button type="button" variant="outline" size="icon" aria-label={t('Edit')} data-testid={`post-details-edit-${key}`} onClick={() => { onOpenChange(false); actions.edit(current); }}><Pencil className="size-4" /></Button>}
                <PostCardMenu post={current} testKey={`details-${key}`} movable={false} details={false} onSelect={select} />
              </div>
            </div>
          </div>
        </div>
        <MediaLightbox items={lightbox?.items ?? []} startIndex={lightbox?.index ?? 0} open={lightbox !== null} onOpenChange={value => !value && setLightbox(null)} />
      </DialogContent>
    </Dialog>
  );
}
