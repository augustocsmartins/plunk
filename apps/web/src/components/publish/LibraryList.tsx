import {Button, Tooltip, TooltipContent, TooltipTrigger} from '@plunk/ui';
import {useEffect, useRef} from 'react';
import type {ReactNode} from 'react';

import {useTranslation} from '../../lib/i18n';

/** One row of a settings list: media, text and actions (TryPost `SettingsListRow`). */
export function SettingsListRow({testId, media, children, actions}: {testId: string; media: ReactNode; children: ReactNode; actions: ReactNode}) {
  return (
    <li data-testid={testId} className="flex items-center gap-3 rounded-lg border border-neutral-200 bg-white px-3 py-2.5">
      <div className="shrink-0">{media}</div>
      <div className="min-w-0 flex-1">{children}</div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </li>
  );
}

/** An icon button whose short tooltip names what it does (the cog says "Settings", the trash "Delete"). */
export function IconAction({label, testId, tooltipTestId, onClick, destructive = false, children}: {
  label: string; testId: string; tooltipTestId: string; onClick?: () => void; destructive?: boolean; children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={label} data-testid={testId} className={destructive ? 'shrink-0 text-red-600 hover:bg-red-50 hover:text-red-600' : 'shrink-0 text-neutral-500'} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent data-testid={tooltipTestId}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Loads the next page when the end of the list scrolls into view; the button does the same where there is no observer. */
export function LoadMore({hasMore, loading, onLoad}: {hasMore: boolean; loading: boolean; onLoad: () => void}) {
  const {t} = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || !ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && !loading && onLoad());
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [hasMore, loading, onLoad]);
  if (!hasMore) return null;
  return (
    <div ref={ref} className="flex justify-center pt-2">
      <Button type="button" variant="ghost" size="sm" disabled={loading} data-testid="load-more" onClick={onLoad}>{loading ? t('Loading...') : t('Load more')}</Button>
    </div>
  );
}
