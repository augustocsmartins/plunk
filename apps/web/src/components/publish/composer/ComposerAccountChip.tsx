import {Button} from '@plunk/ui';
import {X} from 'lucide-react';

import type {ComposerAccount} from '../../../lib/composer/types';
import {useTranslation} from '../../../lib/i18n';

const initials = (account: ComposerAccount): string => (account.display_name || account.username || '?').slice(0, 2).toUpperCase();

export const accountName = (account: ComposerAccount): string => account.display_name || account.username;

/** The channel's avatar (its initials when it has no picture), a ring marks the network. */
export function AccountAvatar({account, className = 'size-8'}: {account: ComposerAccount; className?: string}) {
  return account.avatar_url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={account.avatar_url} alt="" className={`${className} rounded-full object-cover`} />
  ) : (
    <span aria-hidden="true" className={`${className} inline-flex items-center justify-center rounded-full bg-neutral-200 text-xs font-medium text-neutral-700`}>{initials(account)}</span>
  );
}

/** A selected channel: focus it to open its network card, remove it with the X (not while editing a saved post). */
export function ComposerAccountChip({account, active, removable, onFocus, onRemove}: {account: ComposerAccount; active: boolean; removable: boolean; onFocus: () => void; onRemove: () => void}) {
  const {t} = useTranslation();
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-testid={`composer-account-${account.id}`}
        aria-pressed={active}
        title={accountName(account)}
        onClick={onFocus}
        className={`rounded-full ring-2 ring-offset-2 ${active ? 'ring-primary' : 'ring-transparent'}`}
      >
        <AccountAvatar account={account} />
        <span className="sr-only">{accountName(account)}</span>
      </button>
      {removable && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="absolute -top-1.5 -right-1.5 size-4 rounded-full p-0"
          data-testid={`composer-remove-account-${account.id}`}
          aria-label={t('Remove {name}', {name: accountName(account)})}
          onClick={onRemove}
        >
          <X className="size-3" />
        </Button>
      )}
    </div>
  );
}

/** Overlapping avatars of several channels. */
export function ComposerAccountStack({accounts, ...rest}: {accounts: ComposerAccount[]} & React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className="flex -space-x-2" {...rest}>
      {accounts.slice(0, 4).map(account => (
        <AccountAvatar key={account.id} account={account} className="size-6 ring-2 ring-white" />
      ))}
      {accounts.length > 4 && <span className="ml-3 self-center text-xs text-neutral-500">+{accounts.length - 4}</span>}
    </span>
  );
}
