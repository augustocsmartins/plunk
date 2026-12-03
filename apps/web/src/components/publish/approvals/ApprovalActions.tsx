import type {PostCardDto} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input} from '@plunk/ui';
import {Check, Hourglass, Undo2, X} from 'lucide-react';
import {useState} from 'react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {nextFullHour} from '../../../lib/composer/schedule';
import {useTranslation} from '../../../lib/i18n';
import {needsNewTime, requestedWhen, typedTimeToInstant} from '../../../lib/publish/approvals';
import {usePostActions} from '../board/PostActionsContext';

/** What a pending post asked for, in words: its queue position, its time (in the display zone), or "Publish now". */
export function RequestedWhen({post, timezone}: {post: PostCardDto; timezone: string}) {
  const {t, locale} = useTranslation();
  const when = requestedWhen(post);
  return (
    <span className="text-xs text-neutral-500" data-testid={`post-approval-requested-${post.id}`} data-kind={when.kind}>
      {t('Approval requested')}
      {': '}
      {when.kind === 'queue' ? (when.position === 'top' ? t('Top of the queue') : t('Next in the queue')) : when.kind === 'time' ? formatMonthDayTime(when.at, timezone, locale) : t('Publish now')}
    </span>
  );
}

/**
 * The new time a late request asks for (its time passed, or it asked to publish now): typed in the channel's zone, or publish now
 * (TryPost's approval "Schedule" dialog).
 */
export function ApprovalTimeDialog({post, open, onOpenChange}: {post: PostCardDto; open: boolean; onOpenChange: (open: boolean) => void}) {
  const {t} = useTranslation();
  const actions = usePostActions();
  const zone = post.socialAccount?.timezone ?? 'UTC';
  const [time, setTime] = useState(() => nextFullHour(zone));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (choice: {scheduled_at?: string; publish_now?: boolean}) => {
    setBusy(true);
    setError(null);
    try {
      await actions.approve(post, choice);
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t('Something went wrong!'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid={`approval-time-dialog-${post.id}`}>
        <DialogHeader>
          <DialogTitle>{t('Time has passed')}</DialogTitle>
          <DialogDescription>{t('The requested time has passed. Choose a new time.')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`approval-time-${post.id}`}>{t('Select Time')}</label>
          <Input id={`approval-time-${post.id}`} type="datetime-local" value={time} data-testid={`approval-time-input-${post.id}`} onChange={event => setTime(event.target.value)} />
          <p className="text-xs text-neutral-500" data-testid={`approval-time-zone-${post.id}`}>{zone.replaceAll('_', ' ')}</p>
        </div>
        {error && <p role="alert" className="text-sm text-red-600" data-testid={`approval-time-error-${post.id}`}>{error}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} data-testid={`approval-publish-now-${post.id}`} onClick={() => void send({publish_now: true})}>{t('Publish Now')}</Button>
          <Button type="button" disabled={busy || !time} data-testid={`approval-schedule-${post.id}`} onClick={() => void send({scheduled_at: typedTimeToInstant(time, zone)})}>{t('Schedule')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The footer actions of a pending post (TryPost `PostApprovalActions`): who may approve sees Approve (Schedule when the time passed) and
 * Reject; a member who needs approval sees what the request asked for and may revert it.
 */
export function ApprovalActions({post, timezone}: {post: PostCardDto; timezone: string}) {
  const {t} = useTranslation();
  const actions = usePostActions();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (post.status !== 'pending_approval') return null;
  const late = needsNewTime(post);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch {
      /* the provider already told the user */
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={`post-approval-${post.id}`}>
      <Hourglass className="size-4 text-neutral-500" aria-hidden="true" />
      <RequestedWhen post={post} timezone={timezone} />
      {actions.canApprove ? (
        <>
          <Button type="button" variant="outline" disabled={busy} data-testid={`post-approve-${post.id}`} onClick={() => (late ? setAsking(true) : void run(() => actions.approve(post)))}>
            <Check className="size-4" />{late ? t('Schedule') : t('Approve')}
          </Button>
          <Button type="button" variant="outline" disabled={busy} data-testid={`post-reject-${post.id}`} onClick={() => void run(() => actions.reject(post))}>
            <X className="size-4" />{t('Reject')}
          </Button>
          {asking && <ApprovalTimeDialog post={post} open onOpenChange={setAsking} />}
        </>
      ) : (
        <Button type="button" variant="outline" disabled={busy} data-testid={`post-revert-${post.id}`} onClick={() => void run(() => actions.schedule(post, 'draft'))}>
          <Undo2 className="size-4" />{t('Revert approval request')}
        </Button>
      )}
    </div>
  );
}
