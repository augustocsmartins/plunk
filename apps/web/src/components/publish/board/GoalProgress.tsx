import {Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {Pencil} from 'lucide-react';
import Link from 'next/link';

import {useTranslation} from '../../../lib/i18n';

/** A channel's weekly goal beside its name: a pie of what was sent, and a popover with sent, scheduled and what is left (TryPost `GoalProgress`). */
export function GoalProgress({channelId, sent, scheduled, goal, testId = 'publish-goal', editHref}: {channelId: string; sent: number; scheduled: number; goal: number; testId?: string; editHref?: string | null}) {
  const {t} = useTranslation();
  const percent = Math.min(100, Math.round((sent / Math.max(goal, 1)) * 100));
  const toDo = Math.max(0, goal - sent - scheduled);
  const summary = (
    <>
      <svg viewBox="0 0 14 14" className="size-3.5 shrink-0 -rotate-90" aria-hidden="true" data-testid={`${testId}-pie`} data-percent={percent}>
        <circle cx="7" cy="7" r="6.25" fill="none" strokeWidth="1.5" className="stroke-green-600" />
        {percent > 0 && <circle cx="7" cy="7" r="2.25" fill="none" strokeWidth="4.5" pathLength="100" strokeDasharray={`${percent} 100`} className="stroke-green-600" />}
      </svg>
      <span className="truncate" data-testid={`${testId}-label`}>{t('{sent}/{goal} posts sent this week', {sent, goal})}</span>
    </>
  );
  const href = editHref === undefined ? `/settings?tab=social&channel=${encodeURIComponent(channelId)}` : editHref;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="mt-0.5 inline-flex max-w-full items-center gap-1.5 text-sm text-neutral-500 hover:text-neutral-900" data-testid={testId}>{summary}</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-3" data-testid={`${testId}-popover`}>
        <div>
          <p className="text-sm font-semibold">{t('Posting goal')}</p>
          <p className="text-xs text-neutral-500">{goal === 1 ? t('{count} post per week', {count: goal}) : t('{count} posts per week', {count: goal})}</p>
        </div>
        <dl className="space-y-1 text-sm">
          {([['Sent', sent], ['Scheduled', scheduled], ['To do', toDo]] as const).map(([label, value]) => (
            <div key={label} className="flex items-center justify-between"><dt className="text-neutral-500">{t(label)}</dt><dd className="font-medium" data-testid={`${testId}-${label === 'To do' ? 'todo' : label.toLowerCase()}`}>{value}</dd></div>
          ))}
        </dl>
        {href && <Link href={href} className="inline-flex items-center gap-1 text-sm font-medium hover:underline" data-testid={`${testId}-edit`}><Pencil className="size-3.5" />{t('Edit posting goal')}</Link>}
      </PopoverContent>
    </Popover>
  );
}
