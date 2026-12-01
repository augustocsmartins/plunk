import type {SocialChannelDto} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input} from '@plunk/ui';
import {LayoutGrid, Loader2} from 'lucide-react';
import {useState} from 'react';

import {usePinterestBoards} from '../lib/hooks/usePinterestBoards';
import {useTranslation} from '../lib/i18n';

/** Lowercase and accent-free, so a search for "dis" finds "Dísney". */
const fold = (value: string, locale: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase(locale);

function messageOf(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'Pinterest could not complete this request. Try again.';
}

/**
 * The boards of a Pinterest channel: search, refresh from Pinterest and create. Picking a board for a Pin belongs to
 * the composer, so rows here are informative only.
 */
export function PinterestBoardsDialog({workspaceId, account, onClose}: {workspaceId: string; account: SocialChannelDto; onClose: () => void}) {
  const {t, locale} = useTranslation();
  const {boards, truncated, isLoading, error, refresh, create} = usePinterestBoards(workspaceId, account.id);
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshError, setRefreshError] = useState<string>();
  const [createError, setCreateError] = useState<string>();
  const query = fold(search.trim(), locale);
  const shown = boards.filter(board => fold(board.name, locale).includes(query));

  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(undefined);
    try {
      await refresh();
    } catch (failure) {
      setRefreshError(messageOf(failure));
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setCreateError(undefined);
    try {
      await create(name.trim());
      setName('');
      setSearch('');
    } catch (failure) {
      setCreateError(messageOf(failure));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="w-[calc(100%-1.5rem)] rounded-xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('Pinterest boards')}</DialogTitle>
          <DialogDescription>{account.username ? `@${account.username}` : account.displayName}</DialogDescription>
        </DialogHeader>
        <Input type="search" aria-label={t('Search boards...')} placeholder={t('Search boards...')} value={search} onChange={event => setSearch(event.target.value)} />
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" disabled={refreshing} onClick={() => void handleRefresh()}>
            {refreshing && <Loader2 className="size-3 animate-spin" aria-hidden />}{t('Refresh boards')}
          </Button>
        </div>
        {(refreshError || (error && !boards.length)) && (
          <p role="alert" className="text-sm text-red-600">{t(refreshError ?? messageOf(error))}</p>
        )}
        {isLoading ? <p role="status" className="text-sm text-neutral-500">{t('Loading boards…')}</p> : (
          <ul aria-label={t('Pinterest boards')} className="max-h-72 space-y-1 overflow-y-auto">
            {shown.map(board => (
              <li key={board.id} className="flex items-center gap-3 rounded-md px-2 py-1.5 text-sm">
                {board.coverUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={board.coverUrl} alt="" referrerPolicy="no-referrer" className="size-8 shrink-0 rounded-md object-cover" />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-500"><LayoutGrid className="size-4" aria-hidden /></span>
                )}
                <span className="truncate">{board.name}</span>
              </li>
            ))}
          </ul>
        )}
        {!isLoading && shown.length === 0 && (
          <p className="text-sm text-neutral-500">{t(boards.length ? 'No board matches your search.' : 'No boards yet. Create one below.')}</p>
        )}
        {truncated && <p className="text-xs text-neutral-500">{t('Some boards could not be loaded. If yours is missing, open Pinterest and try again.')}</p>}
        <form className="space-y-2 border-t border-neutral-200 pt-3" onSubmit={event => void handleCreate(event)}>
          <div className="flex items-center gap-2">
            <Input aria-label={t('New board name')} placeholder={t('New board name')} value={name} maxLength={50}
              aria-invalid={createError ? true : undefined} onChange={event => setName(event.target.value)} />
            <Button type="submit" className="shrink-0" disabled={creating || !name.trim()}>
              {creating && <Loader2 className="size-4 animate-spin" aria-hidden />}{t('Create')}
            </Button>
          </div>
          {createError && <p role="alert" className="text-sm text-red-600">{t(createError)}</p>}
        </form>
      </DialogContent>
    </Dialog>
  );
}
