import {Dialog, DialogContent, DialogHeader, DialogTitle, Input} from '@plunk/ui';
import {Loader2, Search} from 'lucide-react';
import {type ReactNode, useCallback, useEffect, useRef, useState} from 'react';

import {useTranslation} from '../../../../lib/i18n';
import {network} from '../../../../lib/network';

const SEARCH_DEBOUNCE_MS = 400;

export interface PickerPage<T> {
  results: T[];
  hasMore: boolean;
}

/**
 * The paged grid both the GIPHY and the Unsplash pickers share (TryPost `GiphyDialog.vue`, `UnsplashDialog.vue`): trending while the box
 * is empty, a search as the user types (after a pause), the next page when the end of the grid scrolls into view, and an error (never an
 * empty result) when the provider is down. There is no footer: the pages load as the grid scrolls.
 */
export function SourcePickerDialog<T extends {id: string}>({
  open,
  onOpenChange,
  testId,
  title,
  icon,
  placeholder,
  emptyText,
  errorText,
  searchLabel,
  readPage,
  renderItem,
  footer,
  debounceMs = SEARCH_DEBOUNCE_MS,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `giphy` or `unsplash`: the test ids are `<id>-dialog`, `<id>-search`, `<id>-grid`... */
  testId: string;
  title: string;
  icon: ReactNode;
  placeholder: string;
  emptyText: string;
  errorText: string;
  searchLabel?: string;
  /** Reads one page of the trending list (empty term) or of a search. */
  readPage: (term: string, page: number) => Promise<PickerPage<T>>;
  renderItem: (item: T) => ReactNode;
  footer?: ReactNode;
  debounceMs?: number;
}) {
  const {t} = useTranslation();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<T[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<T[]>([]);
  const reader = useRef(readPage);
  reader.current = readPage;

  const load = useCallback(async (term: string, next: number) => {
    const request = ++latest.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await reader.current(term, next);
      if (request !== latest.current) return;
      const known = new Set(next === 1 ? [] : itemsRef.current.map(item => item.id));
      itemsRef.current = [...(next === 1 ? [] : itemsRef.current), ...result.results.filter(item => !known.has(item.id))];
      setItems(itemsRef.current);
      setPage(next);
      setHasMore(result.hasMore);
    } catch {
      if (request !== latest.current) return;
      if (next === 1) {
        itemsRef.current = [];
        setItems([]);
      }
      setFailed(true);
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    itemsRef.current = [];
    setItems([]);
    setHasMore(false);
    setFailed(false);
    void load('', 1);
    return () => void latest.current++;
  }, [open, load]);

  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onSearch = (value: string) => {
    setQuery(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void load(value.trim(), 1), debounceMs);
  };

  const canLoadMore = hasMore && !loading && !failed;
  const loadMore = useRef(() => {});
  loadMore.current = () => {
    if (canLoadMore) void load(query.trim(), page + 1);
  };
  useEffect(() => {
    const node = sentinel.current;
    if (!open || !node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && loadMore.current(), {root: scroller.current, rootMargin: '200px'});
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, items.length, canLoadMore]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-3xl" data-testid={`${testId}-dialog`} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">{icon}{title}</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-400" aria-hidden="true" />
          <Input type="search" value={query} className="ps-9" data-testid={`${testId}-search`} placeholder={placeholder} aria-label={searchLabel ?? placeholder} onChange={event => onSearch(event.target.value)} />
        </div>
        <div ref={scroller} className="min-h-[200px] flex-1 overflow-y-auto" data-testid={`${testId}-scroller`}>
          {failed && <p className="py-12 text-center text-sm text-red-600" role="alert" data-testid={`${testId}-error`}>{errorText}</p>}
          {!failed && !loading && items.length === 0 && <p className="py-12 text-center text-sm text-neutral-500" data-testid={`${testId}-empty`}>{emptyText}</p>}
          {items.length > 0 && <div className="columns-2 gap-2 sm:columns-3" data-testid={`${testId}-grid`}>{items.map(item => <div key={item.id} className="mb-2 break-inside-avoid">{renderItem(item)}</div>)}</div>}
          {loading && <div className="flex justify-center py-6" role="status" aria-label={t('Loading…')} data-testid={`${testId}-loading`}><Loader2 className="size-5 animate-spin text-neutral-400" /></div>}
          <div ref={sentinel} aria-hidden="true" className="h-px" data-testid={`${testId}-sentinel`} />
        </div>
        {footer}
      </DialogContent>
    </Dialog>
  );
}
