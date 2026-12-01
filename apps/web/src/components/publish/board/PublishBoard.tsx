import type {BoardColumnDto, BoardGroup, BoardPageDto} from '@plunk/types';
import {EmptyState} from '@plunk/ui';
import {Columns3, LayoutGrid, Plus, Users} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {Button} from '@plunk/ui';

import {useTranslation} from '../../../lib/i18n';
import {usePostActions} from './PostActionsContext';
import {BoardColumn} from './BoardColumn';

/**
 * The body of the board (TryPost `pages/posts/Board.vue`): one column per status, label or channel, each with its first page of cards and more
 * as it scrolls (a cursor page of its own, never an offset). A column that is gone leaves and a new one shows when the page reloads.
 */
export function PublishBoard({page, group, loadColumn, onConnect, onInvite, canInvite}: {
  page: BoardPageDto;
  group: BoardGroup;
  loadColumn: (key: string, cursor: string) => Promise<BoardColumnDto>;
  onConnect: () => void;
  onInvite: () => void;
  canInvite: boolean;
}) {
  const {t} = useTranslation();
  const actions = usePostActions();
  const [extra, setExtra] = useState<Record<string, BoardColumnDto['posts']['data']>>({});
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const busy = useRef<Set<string>>(new Set());
  // A reload brings every column back from its first page.
  useEffect(() => {
    setExtra({});
    setCursors({});
  }, [page]);

  const more = useCallback(
    async (key: string) => {
      const cursor = key in cursors ? cursors[key] : page.columns[key]?.posts.nextCursor;
      if (!cursor || busy.current.has(key)) return;
      busy.current.add(key);
      setLoading(current => ({...current, [key]: true}));
      try {
        const next = await loadColumn(key, cursor);
        setExtra(current => ({...current, [key]: [...(current[key] ?? []), ...next.posts.data]}));
        setCursors(current => ({...current, [key]: next.posts.nextCursor}));
      } finally {
        busy.current.delete(key);
        setLoading(current => ({...current, [key]: false}));
      }
    },
    [cursors, loadColumn, page],
  );

  if (!page.hasChannels) {
    return (
      <EmptyState icon={LayoutGrid} title={t('Welcome to Plunk 👋')} description={t('Connect a channel to start planning and publishing your posts.')} action={
        <div className="flex flex-wrap items-center justify-center gap-2" data-testid="publish-welcome">
          {actions.canManageAccounts && <Button data-testid="publish-welcome-connect" onClick={onConnect}><Plus className="size-4" />{t('Connect channel')}</Button>}
          {canInvite && <Button variant="outline" data-testid="publish-welcome-invite" onClick={onInvite}><Users className="size-4" />{t('Invite your team')}</Button>}
        </div>
      } />
    );
  }
  if (page.boardColumns.length === 0) return <div data-testid="board-no-columns"><EmptyState icon={Columns3} title={t('Nothing matches these filters')} description={t('Clear the label or channel filter to see every column.')} /></div>;

  return (
    <div className="flex min-h-0 flex-1 snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 pb-4 pt-4 sm:snap-none" data-testid="board-columns">
      {page.boardColumns.map(column => {
        const base = page.columns[column.key];
        const posts = base ? {...base, posts: {...base.posts, data: [...base.posts.data, ...(extra[column.key] ?? [])], nextCursor: column.key in cursors ? (cursors[column.key] ?? null) : base.posts.nextCursor}} : undefined;
        return <BoardColumn key={column.key} column={column} data={posts} group={group} timezone={page.displayTimezone} loadingMore={Boolean(loading[column.key])} onLoadMore={() => void more(column.key)} />;
      })}
    </div>
  );
}
