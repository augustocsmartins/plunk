import {Skeleton} from '@plunk/ui';

import {useTranslation} from '../../../lib/i18n';

type Row = 'card' | 'media' | 'slot';
const LIST_DAYS: Row[][] = [['media', 'card'], ['card', 'media', 'card']];
const TIMELINE_DAYS: Row[][] = [['media', 'slot', 'slot'], ['slot', 'card', 'slot']];

/** What the list shows until its cards arrive: days of placeholder cards, with free-time rows on the timeline (TryPost `PostListSkeleton`). */
export function PostListSkeleton({tab, variant = 'list'}: {tab: 'queue' | 'drafts' | 'sent' | 'approvals'; variant?: 'list' | 'timeline'}) {
  const {t} = useTranslation();
  const days = variant === 'timeline' ? TIMELINE_DAYS : LIST_DAYS;
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-hidden pb-px" role="status" aria-busy="true" aria-label={t('Loading...')} data-testid={`publish-list-skeleton-${tab}`} data-variant={variant}>
      <div aria-hidden="true" className="mx-auto flex w-full max-w-[900px] flex-col gap-10 px-4 pb-12 pt-6 md:px-12">
        {days.map((rows, day) => (
          <section key={day} className="flex flex-col gap-6">
            <Skeleton className="h-5 w-48" />
            {rows.map((row, index) => row === 'slot' ? (
              <div key={index} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-4 md:grid-cols-[71px_minmax(0,1fr)] md:gap-x-8" data-testid="publish-list-skeleton-slot">
                <Skeleton className="h-5 w-14" />
                <div className="flex h-12 items-center gap-2 rounded-xl border border-neutral-200 bg-white px-2"><Skeleton className="size-5 rounded-md" /><Skeleton className="h-4 w-24" /></div>
              </div>
            ) : (
              <div key={index} className="grid grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-2 md:grid-cols-[71px_minmax(0,1fr)] md:gap-x-8" data-testid="publish-list-skeleton-card">
                <div className="flex items-center gap-2 md:flex-col md:items-start"><Skeleton className="h-5 w-14" /></div>
                <div className="min-w-0 overflow-hidden rounded-xl border border-neutral-200 bg-white">
                  <div className="flex gap-4 p-4 md:gap-6">
                    <div className="flex min-w-0 flex-1 flex-col gap-4">
                      <div className="flex items-center gap-3"><Skeleton className="size-8 rounded-lg" /><Skeleton className="h-4 w-32" /></div>
                      <div className="flex flex-col gap-2"><Skeleton className="h-3.5 w-full" /><Skeleton className="h-3.5 w-11/12" /><Skeleton className="h-3.5 w-2/3" /></div>
                    </div>
                    {row === 'media' && <Skeleton className="aspect-square w-24 shrink-0 md:w-[180px]" />}
                  </div>
                  <div className="m-2 flex min-h-14 items-center justify-between gap-4 rounded-xl bg-neutral-50 p-3"><Skeleton className="h-4 w-40" /><Skeleton className="h-8 w-24" /></div>
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
