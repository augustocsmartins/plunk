import type {PostCardDto} from '@plunk/types';
import {Badge, Button} from '@plunk/ui';
import {Pencil, X} from 'lucide-react';

import {calendarTargetKey} from '../../../lib/calendar/drop';
import {HINT_ID_PREFIX} from '../../../lib/calendar/dragEngine';
import {useTranslation} from '../../../lib/i18n';
import {NetworkIcon, networkLabel} from '../NetworkIcon';
import {useCalendarDragState, useCalendarEnv, useDragPost, useDropTarget} from './CalendarContext';

const UNDATED = {kind: 'undated'} as const;
const plain = (text: string | null): string => (text ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const channelOf = (draft: PostCardDto): string | null => draft.socialAccount?.displayName || draft.socialAccount?.username || (draft.platform ? networkLabel(draft.platform) : null);

function UndatedCard({draft}: {draft: PostCardDto}) {
  const {t} = useTranslation();
  const env = useCalendarEnv();
  const {draggingPostId} = useCalendarDragState();
  const channel = channelOf(draft);
  const ref = useDragPost<HTMLButtonElement>(draft, channel ?? '');
  const text = plain(draft.content);
  const thumbnail = draft.media.find(item => item.type === 'image')?.url ?? null;
  return (
    <>
      {channel && <span id={`${HINT_ID_PREFIX}${draft.id}`} hidden data-testid={`calendar-drag-hint-${draft.id}`}>{t('Drag No Date draft for {channel} to schedule', {channel})}</span>}
      <button
        ref={ref}
        type="button"
        className={`flex flex-col gap-1 rounded-lg border px-2 py-2 text-start transition-colors [&[data-calendar-draggable=true]]:cursor-grab ${draggingPostId === draft.id ? 'border-transparent bg-neutral-100 *:invisible' : 'border-dashed bg-white hover:bg-neutral-100'}`}
        data-testid={`calendar-undated-${draft.id}`}
        onClick={() => env.onOpenPost(draft)}
      >
        <div className="flex min-w-0 items-center gap-2">
          {draft.platform && <NetworkIcon platform={draft.platform} colored className="size-4 shrink-0" />}
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{channel ?? t('No channel')}</span>
          <Badge variant="neutral" className="shrink-0 gap-1"><Pencil className="size-3" />{t('Draft')}</Badge>
        </div>
        {(text || thumbnail) && (
          <div className="flex min-w-0 items-end gap-2">
            <p className="line-clamp-2 min-w-0 flex-1 break-words text-sm">{text}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {thumbnail && <img src={thumbnail} alt="" loading="lazy" className="size-8 shrink-0 rounded object-cover" />}
          </div>
        )}
      </button>
    </>
  );
}

/**
 * The No Date panel (TryPost `CalendarUndatedPanel`): drafts without a time, newest first, each draggable onto the grid; the panel itself takes
 * a scheduled post dropped on it and turns it into an undated draft. `drafts` is null while it loads.
 */
export function CalendarUndatedPanel({drafts, hasMore, loadingMore, onLoadMore, onClose}: {drafts: PostCardDto[] | null; hasMore: boolean; loadingMore: boolean; onLoadMore: () => void; onClose: () => void}) {
  const {t} = useTranslation();
  const {overTarget} = useCalendarDragState();
  const ref = useDropTarget<HTMLElement>(UNDATED);
  const over = overTarget === calendarTargetKey(UNDATED);
  return (
    <aside ref={ref} className={`flex min-h-0 w-full shrink-0 flex-col rounded-t-xl border bg-neutral-50 md:w-[360px] ${over ? 'border-primary' : 'border-transparent'}`} data-drop-over={over || undefined} data-testid="calendar-undated-panel">
      <div className="flex shrink-0 items-start gap-4 px-4 pb-3 pt-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-sm font-medium leading-[17.5px]">{t('Undated drafts')}</h2>
          <p className="text-xs leading-[18px] text-neutral-500">{t('Drafts without a scheduled date.')}</p>
        </div>
        <Button type="button" variant="ghost" size="icon" className="-me-2 -mt-2 shrink-0" aria-label={t('Close')} data-testid="calendar-undated-close" onClick={onClose}><X className="size-4" /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
        {drafts === null ? (
          <div className="flex flex-col gap-2" aria-hidden="true">{[0, 1, 2].map(index => <div key={index} className="h-[59px] animate-pulse rounded-lg bg-neutral-200" />)}</div>
        ) : drafts.length === 0 ? (
          <p className="py-6 text-center text-sm text-neutral-500" data-testid="calendar-undated-empty">{t('No undated drafts.')}</p>
        ) : (
          <div id="calendar-undated-list" className="flex flex-col gap-2">
            {drafts.map(draft => <UndatedCard key={draft.id} draft={draft} />)}
            {hasMore && <Button type="button" variant="ghost" size="sm" disabled={loadingMore} data-testid="calendar-undated-more" onClick={onLoadMore}>{loadingMore ? t('Loading more…') : t('Load more')}</Button>}
          </div>
        )}
      </div>
    </aside>
  );
}
