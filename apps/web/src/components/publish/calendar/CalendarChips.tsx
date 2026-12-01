import type {CampaignCardDto, PostCardDto, PublishChannelSummary} from '@plunk/types';
import {Tooltip, TooltipContent, TooltipTrigger} from '@plunk/ui';
import {AlertCircle, CheckCircle2, Hourglass, ListOrdered, Mail, Pencil, Pin, Play, Plus, Send, Trash2} from 'lucide-react';
import type {ComponentType, CSSProperties} from 'react';

import {campaignStatusKey, postStatusKey} from '../../../lib/calendar/cards';
import {formatTime} from '../../../lib/calendar/dates';
import {calendarTargetKey} from '../../../lib/calendar/drop';
import {useTranslation} from '../../../lib/i18n';
import {NetworkIcon, networkLabel} from '../NetworkIcon';
import {useCalendarDragState, useCalendarEnv, useDragPost, useDropTarget} from './CalendarContext';

const STATUS_MARKERS: Record<string, {icon: ComponentType<{className?: string; 'aria-hidden'?: boolean}>; tone: string; testId: string; label: string}> = {
  draft: {icon: Pencil, tone: 'text-neutral-500', testId: 'calendar-post-draft', label: 'Draft'},
  pending_approval: {icon: Hourglass, tone: 'text-neutral-500', testId: 'calendar-post-pending', label: 'Pending approval'},
  queue: {icon: ListOrdered, tone: 'text-neutral-500', testId: 'post-schedule-mode', label: 'In the queue'},
  custom: {icon: Pin, tone: 'text-neutral-500', testId: 'post-schedule-mode', label: 'Custom time'},
  publishing: {icon: Send, tone: 'text-neutral-500', testId: 'calendar-post-publishing', label: 'Publishing'},
  published: {icon: CheckCircle2, tone: 'text-green-600', testId: 'calendar-post-published', label: 'Published'},
  deleted: {icon: Trash2, tone: 'text-red-600', testId: 'calendar-post-deleted', label: 'Deleted'},
  failed: {icon: AlertCircle, tone: 'text-red-600', testId: 'calendar-post-failed', label: 'Failed'},
  campaign_draft: {icon: Pencil, tone: 'text-neutral-500', testId: 'calendar-campaign-draft', label: 'Draft'},
  campaign_scheduled: {icon: Pin, tone: 'text-neutral-500', testId: 'calendar-campaign-scheduled', label: 'Scheduled'},
  campaign_sending: {icon: Send, tone: 'text-neutral-500', testId: 'calendar-campaign-sending', label: 'Sending'},
  campaign_sent: {icon: CheckCircle2, tone: 'text-green-600', testId: 'calendar-campaign-sent', label: 'Sent'},
};

const plain = (text: string | null): string => (text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

const channelName = (channel: PublishChannelSummary | null, platform: string | null): string => channel?.displayName || channel?.username || (platform ? networkLabel(platform) : '');

function StatusMarker({statusKey, id, compact}: {statusKey: string; id: string; compact: boolean}) {
  const {t} = useTranslation();
  const marker = STATUS_MARKERS[statusKey]!;
  const Icon = marker.icon;
  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>
        <span className={`flex shrink-0 items-center ${marker.tone}`} aria-label={t(marker.label)} data-testid={`${marker.testId}-${id}`} data-mode={statusKey}>
          <Icon className={compact ? 'size-3' : 'size-3.5'} aria-hidden />
        </span>
      </TooltipTrigger>
      <TooltipContent>{t(marker.label)}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A post on the calendar (TryPost `CalendarPostChip`): the network in color, the time, a status icon with a tooltip and the first picture.
 * A click opens the post's details; a draft or a post more than a minute from going out can be dragged to another time.
 */
export function CalendarPostChip({post, compact = false, className = ''}: {post: PostCardDto; compact?: boolean; className?: string}) {
  const {t} = useTranslation();
  const env = useCalendarEnv();
  const {draggingPostId} = useCalendarDragState();
  const label = channelName(post.socialAccount, post.platform);
  const ref = useDragPost<HTMLButtonElement>(post, label);
  const dragging = draggingPostId === post.id;
  const statusKey = postStatusKey(post);
  const time = post.calendarAt ? formatTime(post.calendarAt, env.timezone, env.locale) : '';
  const text = plain(post.content);
  const thumbnail = post.media.find(item => item.type === 'image') ?? post.media[0] ?? null;
  return (
    <button
      ref={ref}
      type="button"
      className={`flex h-7 min-w-0 shrink-0 items-center rounded-lg border bg-white px-1 text-start transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-1 [&[data-calendar-draggable=true]]:cursor-grab ${compact ? 'justify-center gap-0.5' : 'gap-1.5'} ${dragging ? 'border-transparent bg-neutral-100 *:invisible' : ''} ${className}`}
      aria-label={[label, time, t(STATUS_MARKERS[statusKey]!.label), text || t('No content')].join(' · ')}
      data-dragging={dragging || undefined}
      data-testid={`calendar-post-${post.id}`}
      onClick={() => env.onOpenPost(post)}
    >
      <span className={`flex min-w-0 items-center gap-1 ${compact ? '' : 'flex-1'}`}>
        {post.platform && <NetworkIcon platform={post.platform} colored className="size-4 shrink-0" data-testid={`calendar-post-platform-${post.id}`} />}
        {!compact && <span className="min-w-0 truncate text-xs font-medium text-neutral-500">{time}</span>}
      </span>
      <StatusMarker statusKey={statusKey} id={post.id} compact={compact} />
      {!compact && thumbnail && (
        <span className="relative size-5 shrink-0 overflow-hidden rounded bg-neutral-100" data-testid={`calendar-post-thumbnail-${post.id}`}>
          {thumbnail.type === 'image' ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={thumbnail.url} alt="" loading="lazy" className="size-full object-cover" />
          ) : (
            <Play aria-hidden className="absolute left-1/2 top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/60 p-0.5 text-white" />
          )}
        </span>
      )}
    </button>
  );
}

/** An e-mail campaign on the calendar: read-only (decision D8), marked "Email", a link to the campaign and never draggable. */
export function CalendarCampaignChip({campaign, compact = false, className = ''}: {campaign: CampaignCardDto; compact?: boolean; className?: string}) {
  const {t} = useTranslation();
  const env = useCalendarEnv();
  const statusKey = campaignStatusKey(campaign);
  const time = campaign.calendarAt ? formatTime(campaign.calendarAt, env.timezone, env.locale) : '';
  return (
    <a
      href={`/campaigns/${campaign.id}`}
      className={`flex h-7 min-w-0 shrink-0 items-center rounded-lg border border-dashed bg-white px-1 text-start transition-colors hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-1 ${compact ? 'justify-center gap-0.5' : 'gap-1.5'} ${className}`}
      aria-label={[t('Email'), campaign.name, time, t(STATUS_MARKERS[statusKey]!.label)].join(' · ')}
      title={`${t('Email')}: ${campaign.name}`}
      data-testid={`calendar-campaign-${campaign.id}`}
    >
      <span className={`flex min-w-0 items-center gap-1 ${compact ? '' : 'flex-1'}`}>
        <Mail className="size-4 shrink-0 text-neutral-600" aria-hidden />
        {!compact && <span className="min-w-0 truncate text-xs font-medium text-neutral-500">{time}</span>}
        {!compact && <span className="shrink-0 rounded bg-neutral-100 px-1 text-[10px] font-medium uppercase text-neutral-600" data-testid={`calendar-campaign-badge-${campaign.id}`}>{t('Email')}</span>}
      </span>
      <StatusMarker statusKey={statusKey} id={campaign.id} compact={compact} />
    </a>
  );
}

const HATCH: CSSProperties = {backgroundImage: 'linear-gradient(135deg, transparent 45%, rgba(0,0,0,.08) 45% 55%, transparent 55%)', backgroundSize: '8px 8px'};

/** A free posting time of a channel: hatched and empty, it opens the composer on that time and takes a queued post dropped on it. */
export function CalendarSlotChip({slot, channel, compact = false, className = ''}: {slot: {at: string; channelId: string; queueable: boolean}; channel: PublishChannelSummary | null; compact?: boolean; className?: string}) {
  const {t} = useTranslation();
  const env = useCalendarEnv();
  const {overTarget} = useCalendarDragState();
  const target = {kind: 'slot', at: slot.at, channelId: slot.channelId, queueable: slot.queueable} as const;
  const ref = useDropTarget<HTMLButtonElement>(target);
  const over = overTarget === calendarTargetKey(target);
  const time = formatTime(slot.at, env.timezone, env.locale);
  const testKey = `${slot.channelId}-${Math.floor(Date.parse(slot.at) / 1000)}`;
  const label = channel ? channelName(channel, channel.platform) : '';
  return (
    <button
      ref={ref}
      type="button"
      disabled={!env.canCreatePost}
      style={HATCH}
      className={`group/slot flex shrink-0 items-center rounded-lg border border-dashed text-xs font-medium text-neutral-500 transition-colors enabled:hover:bg-neutral-100 enabled:hover:text-neutral-900 ${compact ? 'size-7 justify-center' : 'h-7 w-full min-w-0 gap-1.5 px-1.5'} ${over ? 'bg-neutral-200' : ''} ${className}`}
      data-drop-over={over || undefined}
      title={label}
      aria-label={channel ? t('Add a post to {channel} on {network} at {time}', {channel: label, network: networkLabel(channel.platform), time}) : undefined}
      data-testid={`calendar-posting-slot-${testKey}`}
      onClick={() => env.canCreatePost && env.onComposeSlot(slot.channelId, slot.at)}
    >
      {channel && <NetworkIcon platform={channel.platform} className={`opacity-60 ${compact ? 'size-3.5' : 'shrink-0 size-4'}`} data-testid={`calendar-posting-slot-icon-${testKey}`} />}
      {!compact && (
        <>
          <span className={`truncate ${env.canCreatePost ? 'group-hover/slot:hidden group-focus-visible/slot:hidden' : ''}`}>{time}</span>
          {env.canCreatePost && <span className="hidden truncate group-hover/slot:inline group-focus-visible/slot:inline"><Plus className="mr-0.5 inline size-3" aria-hidden />{t('Add a post')}</span>}
        </>
      )}
    </button>
  );
}
