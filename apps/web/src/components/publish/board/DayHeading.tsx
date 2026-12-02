import {useTranslation} from '../../../lib/i18n';
import {dayHeading} from '../../../lib/publish/postCard';

/** A day's heading on the list and the queue: Today, Tomorrow, Yesterday or the date, in the display zone. */
export function DayHeading({dayKey, timezone, now}: {dayKey: string; timezone: string; now?: () => Date}) {
  const {t, locale} = useTranslation();
  const heading = dayHeading(dayKey, timezone, locale, now?.());
  const text = heading.kind === 'date' ? heading.text : heading.kind === 'today' ? t('Today') : heading.kind === 'tomorrow' ? t('Tomorrow') : t('Yesterday');
  return <h2 className="text-base font-medium capitalize leading-5" data-testid={`day-heading-${dayKey}`}>{text}</h2>;
}
