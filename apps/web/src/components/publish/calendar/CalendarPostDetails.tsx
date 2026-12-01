import type {PostCardDto} from '@plunk/types';
import {Badge, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@plunk/ui';

import {postStatusKey} from '../../../lib/calendar/cards';
import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {LabelBadge} from '../LabelBadge';
import {NetworkIcon, networkLabel} from '../NetworkIcon';

const STATUS_LABELS: Record<string, string> = {draft: 'Draft', pending_approval: 'Pending approval', queue: 'In the queue', custom: 'Custom time', publishing: 'Publishing', published: 'Published', deleted: 'Deleted', failed: 'Failed'};

/**
 * What a click on a post of the calendar opens: its channel, status, time, labels, text and pictures. The post card menu with its actions
 * (edit, publish now, move to drafts, delete) is the details dialog of the Publish page and the board (D8), which replaces this one.
 */
export function CalendarPostDetails({post, timezone, onOpenChange}: {post: PostCardDto | null; timezone: string; onOpenChange: (open: boolean) => void}) {
  const {t, locale} = useTranslation();
  const channel = post ? post.socialAccount?.displayName || post.socialAccount?.username || (post.platform ? networkLabel(post.platform) : null) : null;
  const statusKey = post ? postStatusKey(post) : 'draft';
  return (
    <Dialog open={post !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid={post ? `post-details-${post.id}` : 'post-details'}>
        {post && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base">
                {post.platform && <NetworkIcon platform={post.platform} colored className="size-4" />}
                <span className="truncate">{channel ?? t('No channel')}</span>
              </DialogTitle>
              <DialogDescription data-testid="post-details-when">
                {post.calendarAt ? formatMonthDayTime(post.calendarAt, timezone, locale) : t('No time')}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="neutral" data-testid="post-details-status">{t(STATUS_LABELS[statusKey] ?? 'Draft')}</Badge>
              {post.labels.map(label => <LabelBadge key={label.id} label={label} />)}
            </div>
            <p className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm" data-testid="post-details-content">{post.content?.trim() || t('No content')}</p>
            {post.media.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {post.media.slice(0, 4).map(item => item.type === 'image' && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={item.id} src={item.url} alt="" className="size-16 rounded object-cover" />
                ))}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
