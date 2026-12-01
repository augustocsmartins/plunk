import {Check, Search} from 'lucide-react';

import type {ComposerAccount} from '../../../lib/composer/types';
import {useTranslation} from '../../../lib/i18n';
import {filterBySearch} from '../../../lib/search';
import {AccountAvatar, accountName} from './ComposerAccountChip';

export const NETWORK_LABELS: Record<ComposerAccount['platform'], string> = {INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', THREADS: 'Threads', TIKTOK: 'TikTok', YOUTUBE: 'YouTube', PINTEREST: 'Pinterest', TELEGRAM: 'Telegram'};

/** The channels one can pick: a search over the name, the handle and the network name (accents and word order ignored), select all of what the search shows. */
export function ComposerAccountOptions({accounts, selectedIds, search, onSearch, onToggle, onToggleAll}: {accounts: ComposerAccount[]; selectedIds: string[]; search: string; onSearch: (value: string) => void; onToggle: (account: ComposerAccount) => void; onToggleAll: (accounts: ComposerAccount[]) => void}) {
  const {t} = useTranslation();
  const visible = filterBySearch(accounts, search, account => [account.display_name, account.username, NETWORK_LABELS[account.platform]]);
  const allSelected = visible.every(account => selectedIds.includes(account.id));
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-md border px-2">
        <Search className="size-4 text-neutral-400" aria-hidden="true" />
        <input
          type="search"
          value={search}
          onChange={event => onSearch(event.target.value)}
          data-testid="composer-account-search"
          aria-label={t('Search channels...')}
          placeholder={t('Search channels...')}
          className="h-9 w-full bg-transparent text-sm outline-none"
        />
      </div>
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">{t('Channels')}</span>
        {visible.length > 0 && (
          <button type="button" data-testid="composer-select-all" className="text-neutral-600 underline-offset-2 hover:underline" onClick={() => onToggleAll(visible)}>
            {allSelected ? t('Deselect all') : t('Select all')}
          </button>
        )}
      </div>
      <div className="max-h-72 space-y-1 overflow-y-auto">
        {visible.map(account => {
          const selected = selectedIds.includes(account.id);
          return (
            <button
              key={account.id}
              type="button"
              data-testid={`composer-account-option-${account.id}`}
              aria-pressed={selected}
              onClick={() => onToggle(account)}
              className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-neutral-100"
            >
              <AccountAvatar account={account} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{accountName(account)}</span>
                <span className="block truncate text-xs text-neutral-500">{NETWORK_LABELS[account.platform]}</span>
              </span>
              {selected && <Check className="size-4 text-primary" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
