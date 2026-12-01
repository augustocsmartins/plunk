import type {PostCardDto} from '@plunk/types';
import {Badge, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {AlertTriangle} from 'lucide-react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {postChannelLabel} from '../../../lib/publish/postCard';
import {networkLabel} from '../NetworkIcon';
import {PostStatusBadge} from './PostStatusBadge';

const TRIGGER = 'rounded-full focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900';

/** A warning badge on a post that went out with something left off, opening its explanation (TryPost `PostWarningPopover`). */
export function PostWarningPopover({testId, testKey, badge, title, description}: {testId: string; testKey: string; badge: string; title: string; description: string}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={TRIGGER} aria-label={title} data-testid={`${testId}-${testKey}`}>
          <Badge variant="warning" className="cursor-pointer gap-1"><AlertTriangle className="size-3.5" aria-hidden="true" />{badge}</Badge>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 flex-col gap-2" data-testid={`${testId}-popover-${testKey}`}>
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-sm">{description}</p>
      </PopoverContent>
    </Popover>
  );
}

/** The badge a post carries once its network deleted it after publishing, with what that means (TryPost `PostDeletedOnNetworkPopover`). */
export function PostDeletedOnNetworkPopover({post, testKey}: {post: Pick<PostCardDto, 'platform'>; testKey: string}) {
  const {t} = useTranslation();
  const network = post.platform ? networkLabel(post.platform) : '';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={TRIGGER} aria-label={t('Deleted on {network}', {network})} data-testid={`post-deleted-on-network-${testKey}`}>
          <PostStatusBadge status="deleted_on_network" className="cursor-pointer" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 flex-col gap-2" data-testid={`post-deleted-on-network-popover-${testKey}`}>
        <p className="text-sm font-semibold">{t('Deleted on {network}', {network})}</p>
        <p className="text-sm" data-testid={`post-deleted-on-network-hint-${testKey}`}>{t('It was removed after it was published, so its link and insights are no longer available.')}</p>
      </PopoverContent>
    </Popover>
  );
}

const FAILURE_REASONS: Record<string, string> = {
  media_format: "The network didn't accept the media format, size or length.",
  rate_limit: 'The network is limiting how often this channel can post. Try again later.',
  permission: "The channel doesn't have permission to publish this post.",
  content_policy: 'The network rejected the content under its posting rules.',
  server_error: 'The network had an error while receiving the post.',
  platform_unavailable: 'The network was unavailable when we tried to publish.',
  timeout: 'The network took too long to respond.',
  token_expired: "The channel's connection expired. Reconnect it to publish again.",
  job_failed: 'Publishing stopped before the network confirmed the post.',
  refused: 'The network refused this post every time we tried. To publish it, use Duplicate Post and schedule it again.',
};

/** Why a post failed: the network's reason by category, its own message when it sent one, and when (TryPost `PostFailurePopover`). */
export function PostFailurePopover({post, testKey, attemptedAt, timezone}: {post: PostCardDto; testKey: string; attemptedAt: string | null; timezone: string}) {
  const {t, locale} = useTranslation();
  if (!post.platform || (post.publishStatus !== 'failed' && post.publishStatus !== 'rejected')) return <PostStatusBadge status="failed" data-testid={`post-status-${testKey}`} />;
  const category = post.failure?.category ?? '';
  const at = post.failure?.failedAt ?? attemptedAt;
  const details = post.errorMessage?.trim() || null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={TRIGGER} aria-label={t('Why it failed')} data-testid={`post-failure-${testKey}`}>
          <PostStatusBadge status="failed" className="cursor-pointer" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 flex-col gap-2" data-testid={`post-failure-popover-${testKey}`}>
        <p className="text-sm font-semibold">{t('Why it failed')}</p>
        <p className="text-xs text-neutral-500">{[postChannelLabel(post), at ? formatMonthDayTime(at, timezone, locale) : null].filter(Boolean).join(' · ')}</p>
        <p className="text-sm" data-testid={`post-failure-reason-${testKey}`}>{t(FAILURE_REASONS[category] ?? "We couldn't publish this post.")}</p>
        {details && (
          <div className="rounded-md bg-neutral-50 p-2 text-xs" data-testid={`post-failure-details-${testKey}`}>
            <p className="font-medium text-neutral-500">{t('Message from the network')}</p>
            <p className="mt-0.5 whitespace-pre-wrap break-words">{details}</p>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
