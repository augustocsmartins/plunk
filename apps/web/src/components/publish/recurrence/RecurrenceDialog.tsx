import type {PostCardDto} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input} from '@plunk/ui';
import {Repeat} from 'lucide-react';
import {useState} from 'react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {useTranslation} from '../../../lib/i18n';
import {RECURRENCE_LIMITS, type RecurrenceInput, seriesEnd} from '../../../lib/publish/recurrence';
import {usePostActions} from '../board/PostActionsContext';

const FREQUENCIES = ['day', 'week', 'month', 'year'] as const;

/** The marker a recurring card shows (TryPost `posts.recurrence.marker`). */
export function RecurrenceMarker({post}: {post: PostCardDto}) {
  const {t} = useTranslation();
  return (
    <span className="inline-flex items-center gap-0.5 text-xs text-neutral-500" data-testid={`post-recurrence-marker-${post.id}`}>
      <Repeat className="size-3" aria-hidden="true" />{t('Recurring')}
    </span>
  );
}

/** "Every 2 weeks until Jan 9, 3:00 PM (3 posts left)": the rule and where the series ends, counted from the series origin in the channel zone. */
export function RecurrenceBanner({post, timezone, channelZone}: {post: PostCardDto; timezone: string; channelZone?: string}) {
  const {t, locale} = useTranslation();
  const end = post.recurrence ? seriesEnd(post, channelZone ?? post.socialAccount?.timezone ?? 'UTC') : null;
  if (!post.recurrence || !end) return null;
  const rule = post.recurrence;
  const unit = t(rule.frequency === 'day' ? 'Days' : rule.frequency === 'week' ? 'Weeks' : rule.frequency === 'month' ? 'Months' : 'Years');
  return (
    <p className="rounded-lg bg-neutral-50 px-3 py-2 text-sm" data-testid={`post-recurrence-banner-${post.id}`}>
      {t('This post will be shared every {count} {unit}, until {until} ({left} left).', {count: rule.interval, unit: unit.toLowerCase(), until: formatMonthDayTime(end.toISOString(), timezone, locale), left: rule.remaining})}
    </p>
  );
}

/**
 * Makes a scheduled post repeat, edits its rule or stops it (TryPost `PostRecurrenceDialog`): every N days/weeks/months/years, a number of
 * times; the end date shows in the channel's zone. The server checks the 2038 ceiling and says so under the field.
 */
export function RecurrenceDialog({post, open, onOpenChange}: {post: PostCardDto; open: boolean; onOpenChange: (open: boolean) => void}) {
  const {t} = useTranslation();
  const actions = usePostActions();
  const zone = post.socialAccount?.timezone ?? 'UTC';
  const [interval, setInterval] = useState(post.recurrence?.interval ?? 1);
  const [frequency, setFrequency] = useState<RecurrenceInput['frequency']>(post.recurrence?.frequency ?? 'week');
  const [times, setTimes] = useState(post.recurrence?.remaining ?? 4);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = seriesEnd({scheduledAt: post.scheduledAt, recurrence: {interval, frequency, remaining: times, originAt: null, anchorAt: null}}, zone);

  const submit = async (rule: RecurrenceInput | null) => {
    setBusy(true);
    setError(null);
    try {
      await actions.setRecurrence(post, rule);
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t('Something went wrong!'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid={`recurrence-dialog-${post.id}`}>
        <DialogHeader>
          <DialogTitle>{t('Recurring Post')}</DialogTitle>
          <DialogDescription>{t("We'll schedule future occurrences based on this post's date and time.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{t('Repeat every')}</span>
          <Input className="w-20" type="number" min={1} max={RECURRENCE_LIMITS.interval} value={interval} aria-label={t('Repeat interval')} data-testid={`recurrence-interval-${post.id}`} onChange={event => setInterval(Number(event.target.value))} />
          <select className="h-9 rounded-md border border-neutral-200 bg-white px-2 text-sm" value={frequency} aria-label={t('Repeat unit')} data-testid={`recurrence-frequency-${post.id}`} onChange={event => setFrequency(event.target.value as RecurrenceInput['frequency'])}>
            {FREQUENCIES.map(value => <option key={value} value={value}>{t(value === 'day' ? 'Days' : value === 'week' ? 'Weeks' : value === 'month' ? 'Months' : 'Years')}</option>)}
          </select>
          <span className="text-sm">{t('for')}</span>
          <Input className="w-20" type="number" min={1} max={RECURRENCE_LIMITS.times} value={times} aria-label={t('Number of times')} data-testid={`recurrence-times-${post.id}`} onChange={event => setTimes(Number(event.target.value))} />
          <span className="text-sm">{t('times')}</span>
        </div>
        {preview && <p className="text-sm text-neutral-600" data-testid={`recurrence-summary-${post.id}`}>{t('Until {until}', {until: formatMonthDayTime(preview.toISOString(), zone, 'en')})} ({zone.replaceAll('_', ' ')})</p>}
        {error && <p role="alert" className="text-sm text-red-600" data-testid={`recurrence-error-${post.id}`}>{error}</p>}
        <DialogFooter className="gap-2">
          {post.recurrence && <Button type="button" variant="outline" disabled={busy} data-testid={`recurrence-stop-${post.id}`} onClick={() => void submit(null)}>{t('Stop Recurring')}</Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          <Button type="button" disabled={busy || interval < 1 || times < 1} data-testid={`recurrence-save-${post.id}`} onClick={() => void submit({interval, frequency, times})}>{t('Save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
