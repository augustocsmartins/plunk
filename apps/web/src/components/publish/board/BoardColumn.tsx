import type {BoardColumnDefinition, BoardColumnDto, BoardGroup, CampaignCardDto, PostCardDto} from '@plunk/types';
import {Badge} from '@plunk/ui';
import {Mail} from 'lucide-react';
import Link from 'next/link';
import {useEffect, useRef} from 'react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {formatCompactCount} from '../../../lib/publish/postCard';
import {LabelBadge} from '../LabelBadge';
import {ChannelAvatar} from './ChannelAvatar';
import {PostBoardCard} from './PostBoardCard';

const STATUS_NAMES: Record<string, string> = {draft: 'Draft', approvals: 'Approvals', scheduled: 'Scheduled', published: 'Published', failed: 'Failed'};

/** The name of a column: the label's or the channel's own, else the status's, Untagged or No channel. */
export function columnName(column: BoardColumnDefinition, t: (key: string) => string): string {
  if (column.type === 'label') return column.label.name;
  if (column.type === 'channel') return column.channel.displayName || column.channel.username || t('No channel');
  if (column.type === 'untagged') return t('Untagged');
  return t(STATUS_NAMES[column.key] ?? column.key);
}

/** An e-mail campaign next to the posts: read-only, with its "E-mail" mark and a link to the campaign (design §5, decision D8). */
function CampaignBoardCard({campaign, timezone}: {campaign: CampaignCardDto; timezone: string}) {
  const {t, locale} = useTranslation();
  return (
    <Link href={`/campaigns/${campaign.id}`} className="flex flex-col gap-1.5 rounded-lg border border-neutral-200 bg-white p-3 text-sm shadow-sm hover:bg-neutral-50" data-testid={`board-campaign-${campaign.id}`}>
      <span className="flex items-center gap-1.5 text-xs text-neutral-500"><Badge variant="secondary" className="h-5 gap-1 px-1.5"><Mail className="size-3" aria-hidden="true" />{t('E-mail')}</Badge>{campaign.calendarAt ? formatMonthDayTime(campaign.calendarAt, timezone, locale) : t('No time')}</span>
      <span className="line-clamp-2 font-medium">{campaign.name || campaign.subject}</span>
    </Link>
  );
}

/** One column of the board (TryPost `BoardColumn`): its name and count (short from 1,000), a skeleton until its cards arrive, and its cards, loading more as it scrolls. */
export function BoardColumn({column, data, group, timezone, loadingMore, onLoadMore}: {column: BoardColumnDefinition; data: BoardColumnDto | undefined; group: BoardGroup; timezone: string; loadingMore: boolean; onLoadMore: () => void}) {
  const {t} = useTranslation();
  const posts: PostCardDto[] = data?.posts.data ?? [];
  const campaigns = data?.campaigns?.data ?? [];
  const count = (data?.total ?? 0) + (data?.campaigns?.total ?? 0);
  const hasMore = Boolean(data?.posts.nextCursor);
  const name = columnName(column, t);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinel.current;
    if (!element || !hasMore || loadingMore || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && onLoadMore(), {rootMargin: '200px'});
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, onLoadMore, posts.length]);

  return (
    <section className="flex h-full w-[85vw] shrink-0 snap-start flex-col rounded-lg bg-neutral-100 sm:w-80" aria-label={count === 1 ? t('{name}, {count} post', {name, count}) : t('{name}, {count} posts', {name, count})} data-testid={`board-column-${column.key}`}>
      <header className="flex h-12 shrink-0 items-center gap-2 px-3 pt-2">
        {column.type === 'label' ? <LabelBadge label={column.label} data-testid={`board-column-label-${column.key}`} /> : column.type === 'channel' ? (
          <>
            <ChannelAvatar account={column.channel} size={20} name={name} />
            <h2 className="min-w-0 truncate text-sm font-medium leading-5" title={name}>{name}</h2>
          </>
        ) : <h2 className="min-w-0 truncate text-sm font-medium leading-5">{name}</h2>}
        {data && <span className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-neutral-200 px-1 text-xs font-medium" title={count >= 1000 ? String(count) : undefined} data-testid={`board-column-count-${column.key}`}>{formatCompactCount(count)}</span>}
      </header>
      {!data ? (
        <div className="flex flex-col gap-2 px-2 pt-1" aria-hidden="true" data-testid={`board-column-skeleton-${column.key}`}>
          {[0, 1, 2].map(index => <div key={index} className="h-32 animate-pulse rounded-lg bg-neutral-200" />)}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-2 pb-2 pt-1" data-testid={`board-column-scroll-${column.key}`}>
          <div className="flex flex-col gap-2">
            {campaigns.map(campaign => <CampaignBoardCard key={campaign.id} campaign={campaign} timezone={timezone} />)}
            {posts.map(post => <PostBoardCard key={post.id} post={post} showStatus={group !== 'status'} timezone={timezone} />)}
            {posts.length === 0 && campaigns.length === 0 && <p className="px-1 py-2 text-sm text-neutral-500" data-testid={`board-column-empty-${column.key}`}>{t('Nothing here')}</p>}
            {hasMore && <div ref={sentinel} className="py-2 text-center text-xs text-neutral-500" role="status" data-testid={`board-column-more-${column.key}`}>{loadingMore ? t('Loading more...') : null}</div>}
          </div>
        </div>
      )}
    </section>
  );
}
