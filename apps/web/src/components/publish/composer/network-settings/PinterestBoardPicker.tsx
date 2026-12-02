import {Button, Input, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {Check, ChevronDown, LayoutGrid, Loader2} from 'lucide-react';
import {useState} from 'react';

import {usePinterestBoards} from '../../../../lib/hooks/usePinterestBoards';
import {useTranslation} from '../../../../lib/i18n';

/** Lowercase and accent-free, so a search for "dis" finds "Dísney". */
const fold = (value: string, locale: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase(locale);

const messageOf = (error: unknown): string => (error instanceof Error && error.message ? error.message : 'Pinterest could not complete this request. Try again.');

function Cover({url, className}: {url: string | null; className: string}) {
  return url ? (
    <img src={url} alt="" className={`shrink-0 object-cover ${className}`} />
  ) : (
    <span className={`flex shrink-0 items-center justify-center bg-neutral-100 text-neutral-500 ${className}`}>
      <LayoutGrid className="size-3" aria-hidden />
    </span>
  );
}

/**
 * The board a pin goes to (TryPost `PinterestBoardPicker.vue`): the boards of the channel as the API kept them for five minutes, a search,
 * a refresh from Pinterest and the creation of a board, which becomes the pick. Reading never blocks the composer.
 */
export function PinterestBoardPicker({workspaceId, accountId, username, value, triggerId, disabled = false, invalid = false, onChange}: {
  workspaceId: string;
  accountId: string;
  username?: string | null;
  value: string | null;
  triggerId?: string;
  disabled?: boolean;
  invalid?: boolean;
  onChange: (boardId: string) => void;
}) {
  const {t, locale} = useTranslation();
  const {boards, truncated, isLoading, error, refresh, create} = usePinterestBoards(workspaceId, accountId);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [refreshError, setRefreshError] = useState<string>();
  const [createError, setCreateError] = useState<string>();
  const selected = boards.find(board => board.id === value);
  const query = fold(search.trim(), locale);
  const shown = boards.filter(board => fold(board.name, locale).includes(query));

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
  };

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
    if (creating || name.trim() === '') return;
    setCreating(true);
    setCreateError(undefined);
    try {
      const board = await create(name.trim());
      setName('');
      setSearch('');
      pick(board.id);
    } catch (failure) {
      setCreateError(messageOf(failure));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={triggerId}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-invalid={invalid ? true : undefined}
          disabled={disabled}
          data-testid="pinterest-board-trigger"
          className="flex min-h-8 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-1.5 py-1 text-left text-sm outline-none focus-visible:ring-1 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-red-600"
        >
          {selected ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border px-1.5 py-0.5" data-testid="pinterest-board-selected">
              <Cover url={selected.coverUrl} className="size-5 rounded-sm" />
              <span className="truncate">{selected.name}</span>
            </span>
          ) : (
            <span className="px-0.5 text-neutral-500">{value !== null && value !== '' && isLoading ? t('Loading boards…') : t('Select a board')}</span>
          )}
          <ChevronDown className="size-4 shrink-0 text-neutral-500" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(18rem,calc(100vw-2rem))] p-2" data-testid="pinterest-board-picker">
        <Input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={t('Search boards...')} aria-label={t('Search boards...')} data-testid="pinterest-board-search" />
        <div className="mt-2 flex items-center justify-between gap-2 px-1">
          <span className="truncate text-xs text-neutral-500">{username ? `@${username}` : ''}</span>
          <button type="button" className="inline-flex shrink-0 items-center gap-1 text-xs font-medium disabled:opacity-50" disabled={refreshing} data-testid="pinterest-boards-refresh" onClick={() => void handleRefresh()}>
            {refreshing && <Loader2 className="size-3 animate-spin" aria-hidden />}
            {t('Refresh boards')}
          </button>
        </div>
        {(refreshError || (error && boards.length === 0)) && <p role="alert" className="px-1 text-sm text-red-600" data-testid="pinterest-boards-error">{t(refreshError ?? messageOf(error))}</p>}
        {isLoading ? (
          <p role="status" className="px-1 py-2 text-sm text-neutral-500">{t('Loading boards…')}</p>
        ) : (
          <ul role="listbox" aria-label={t('Pinning to')} className="mt-1 max-h-56 overflow-y-auto">
            {shown.map(board => (
              <li key={board.id} role="option" aria-selected={board.id === value}>
                <button type="button" className={`flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm hover:bg-neutral-100 ${board.id === value ? 'bg-neutral-100' : ''}`} data-testid={`pinterest-board-option-${board.id}`} onClick={() => pick(board.id)}>
                  <Check className={`size-4 shrink-0 ${board.id === value ? '' : 'invisible'}`} aria-hidden />
                  <Cover url={board.coverUrl} className="size-7 rounded-md" />
                  <span className="truncate">{board.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!isLoading && shown.length === 0 && <p className="px-1 py-2 text-sm text-neutral-500" data-testid="pinterest-boards-empty">{boards.length > 0 ? t('No board matches your search.') : t('No boards yet. Create one below.')}</p>}
        {truncated && <p className="px-1 py-1 text-xs text-neutral-500">{t('Some boards could not be loaded. If yours is missing, open Pinterest and try again.')}</p>}
        <form className="mt-2 border-t pt-2" onSubmit={event => void handleCreate(event)}>
          <div className="flex items-center gap-2">
            <Input value={name} onChange={event => setName(event.target.value)} placeholder={t('New board name')} aria-label={t('New board name')} aria-invalid={createError ? true : undefined} data-testid="pinterest-board-new-name" />
            <Button type="submit" className="shrink-0" disabled={creating} data-testid="pinterest-board-create">
              {creating && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {t('Create board')}
            </Button>
          </div>
          {createError && <p role="alert" className="mt-1 text-sm text-red-600" data-testid="pinterest-board-create-error">{t(createError)}</p>}
        </form>
      </PopoverContent>
    </Popover>
  );
}
