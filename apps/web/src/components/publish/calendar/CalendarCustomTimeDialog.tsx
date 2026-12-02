import {Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogTitle} from '@plunk/ui';
import {Fragment, type ReactNode, useCallback, useRef, useState} from 'react';

import {formatMonthDayTime} from '../../../lib/calendar/dates';
import {readUserItem, writeUserItem} from '../../../lib/composer/browserStorage';
import {useTranslation} from '../../../lib/i18n';

export const SKIP_CUSTOM_TIME_KEY = 'calendar.skipCustomTimeConfirm';

interface Pending {
  from: string;
  to: string;
  zone: string;
}

/** The text of a sentence with `{from}` and `{to}` placeholders, each replaced by a node. */
function slotted(template: string, slots: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{from\}|\{to\})/).map((part, index) => <Fragment key={index}>{part === '{from}' ? slots.from : part === '{to}' ? slots.to : part}</Fragment>);
}

/**
 * Moving a queued post to a time that is not one of its channel's posting times takes it out of the queue, so the calendar asks first
 * (TryPost `CalendarCustomTimeDialog`). "Don't show this again" is kept per user in this browser; Esc and Cancel answer no.
 * Returns the question as a promise and the dialog to render.
 */
export function useCustomTimeDialog(userId: string | undefined, now: () => Date = () => new Date()): {confirm: (from: string, to: string, timezone: string) => Promise<boolean>; dialog: ReactNode} {
  const {t, locale} = useTranslation();
  const [pending, setPending] = useState<Pending | null>(null);
  const [skipNext, setSkipNext] = useState(false);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);

  const settle = useCallback((confirmed: boolean) => {
    setPending(null);
    resolver.current?.(confirmed);
    resolver.current = null;
  }, []);

  const confirm = useCallback(
    (from: string, to: string, zone: string): Promise<boolean> => {
      if (userId && readUserItem(userId, SKIP_CUSTOM_TIME_KEY) === true) return Promise.resolve(true);
      resolver.current?.(false);
      setSkipNext(false);
      setPending({from, to, zone});
      return new Promise(resolve => {
        resolver.current = resolve;
      });
    },
    [userId],
  );

  const accept = () => {
    if (skipNext && userId) writeUserItem(userId, SKIP_CUSTOM_TIME_KEY, true);
    settle(true);
  };

  const dialog = (
    <Dialog open={pending !== null} onOpenChange={open => !open && settle(false)}>
      <DialogContent className="gap-4 px-0 pb-4 pt-6 sm:max-w-[480px]" data-testid="calendar-custom-time-dialog">
        <DialogTitle className="px-6 text-base font-semibold leading-5">{t('Moving post to a custom time')}</DialogTitle>
        {pending && (
          <DialogDescription asChild>
            <div className="flex flex-col gap-4 px-6 text-sm leading-[21px] text-neutral-900">
              <p data-testid="calendar-custom-time-description">
                {slotted(t("You're moving this post from its time in the queue, {from}, to a custom time, {to}."), {
                  from: <strong className="font-semibold" data-testid="calendar-custom-time-from">{formatMonthDayTime(pending.from, pending.zone, locale, now())} <i data-testid="calendar-custom-time-from-zone">({pending.zone})</i></strong>,
                  to: <strong className="font-semibold" data-testid="calendar-custom-time-to">{formatMonthDayTime(pending.to, pending.zone, locale, now())} <i>({pending.zone})</i></strong>,
                })}
              </p>
              <p>{t("The post will be published at the new time you picked, but it won't use a spot in your queue.")}</p>
            </div>
          </DialogDescription>
        )}
        <div className="flex items-center justify-end gap-2 border-t px-6 pt-4 max-sm:flex-wrap" data-testid="calendar-custom-time-footer">
          <label className="me-auto flex shrink-0 items-center gap-2 whitespace-nowrap text-sm text-neutral-900 max-sm:me-0 max-sm:w-full">
            <Checkbox checked={skipNext} onCheckedChange={value => setSkipNext(value === true)} data-testid="calendar-custom-time-skip" />
            {t("Don't show this again")}
          </label>
          <Button type="button" variant="ghost" data-testid="calendar-custom-time-cancel" onClick={() => settle(false)}>{t('Cancel')}</Button>
          <Button type="button" data-testid="calendar-custom-time-confirm" onClick={accept}>{t('Move to custom time')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return {confirm, dialog};
}
