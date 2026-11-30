import type {InstagramConnectionOffer, InstagramLoginMethod} from '@plunk/types';
import {Badge, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@plunk/ui';
import {AlertTriangle, ArrowLeft, Clock, Instagram, X} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../lib/i18n';
import {INSTAGRAM_GUIDE, InstagramHelp} from './InstagramConnectDialog';

const FAILURES: Record<string, string> = {
  missing_permission: 'Plunk needs permission to publish your posts. Connect again and keep that permission checked.',
  no_pages: 'No Facebook Pages with linked Instagram accounts found.',
  page_access: 'We found Pages, but none you can post to. You need a role on the Page itself, and every permission accepted.',
  incomplete: 'We could not finish reading your Pages. Please try again in a moment.',
  wrong_account: 'That is a different account. Authorize the one you are reconnecting.',
  all_connected: 'Every account on this login is already connected.',
};

type Props = {
  method: InstagramLoginMethod;
  loading: boolean;
  offer?: InstagramConnectionOffer;
  result: 'select' | 'cancelled' | 'error';
  expired: boolean;
  failure?: string;
  pending: boolean;
  notice?: string;
  onClose: () => void;
  onRetry: (switchAccount?: boolean) => void;
  onFinish: (ids: string[]) => void;
};

function AccountChoices({offer, pending, onFinish}: {
  offer: InstagramConnectionOffer; pending: boolean; onFinish: (ids: string[]) => void;
}) {
  const {t} = useTranslation();
  const eligible = offer.identities.filter(identity => !identity.locked);
  const multiple = offer.identities.length > 1;
  const [selection, setSelection] = useState(() => multiple && !offer.accountId ? [] : eligible.map(identity => identity.id));
  const selected = eligible.filter(identity => selection.includes(identity.id)).map(identity => identity.id);
  const allSelected = eligible.length > 0 && selected.length === eligible.length;

  return (
    <>
      {eligible.length === 0 && <p className="text-sm text-neutral-600">{t('All your Instagram accounts are already connected.')}</p>}
      {multiple && (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span aria-live="polite">{t('{count} selected', {count: selected.length})}</span>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={allSelected} disabled={pending || eligible.length === 0}
              ref={input => {if (input) input.indeterminate = !allSelected && selected.length > 0;}}
              onChange={() => setSelection(allSelected ? [] : eligible.map(identity => identity.id))} />
            {t('Select all accounts')}
          </label>
        </div>
      )}
      <ul className="space-y-2">
        {offer.identities.map(identity => (
          <li key={identity.id}>
            <label className="flex items-center gap-3 rounded-lg border border-neutral-200 p-3 text-sm has-[:checked]:border-neutral-600">
              {identity.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={identity.avatarUrl} alt="" className="size-10 rounded-full object-cover" referrerPolicy="no-referrer" />
              ) : <Instagram className="size-8 shrink-0 text-neutral-500" aria-hidden />}
              <span className="flex flex-1 flex-col">
                <strong>{identity.displayName || identity.username || identity.id}</strong>
                {identity.username && <span className="text-neutral-600">@{identity.username}</span>}
                <span className="text-neutral-600">{t('Profile')}</span>
              </span>
              {identity.locked ? <Badge variant="success">{t('Connected')}</Badge> : (
                <input type="checkbox" checked={selected.includes(identity.id)} disabled={pending}
                  onChange={() => setSelection(current => current.includes(identity.id)
                    ? current.filter(id => id !== identity.id)
                    : [...current, identity.id])} />
              )}
            </label>
          </li>
        ))}
      </ul>
      <div className="flex justify-end">
        <Button disabled={pending || selected.length === 0} onClick={() => onFinish(selected)}>{t('Finish connection')}</Button>
      </div>
    </>
  );
}

export function InstagramConnectionFinish(props: Props) {
  const {t} = useTranslation();
  const {method, loading, offer, result, expired, failure, pending, notice, onClose, onRetry, onFinish} = props;
  const [switching, setSwitching] = useState(false);
  const site = method === 'UNIFIED' ? 'Facebook' : 'Instagram';
  const multiple = (offer?.identities.length ?? 0) > 1;
  const title = switching ? 'Connect a different account'
    : expired ? 'This connection expired'
    : result === 'cancelled' ? 'Connection cancelled'
    : failure === 'missing_permission' ? 'Permission needed'
    : result === 'error' ? 'Could not connect'
    : multiple ? 'Select accounts' : 'Connect your account';
  const description = switching
    ? t('Go to {site} and switch to the account you want, then click “Connect to Instagram” below.', {site})
    : expired ? t('For your security, a connection expires after 15 minutes. Start again to connect your account.')
    : result === 'cancelled' ? t('Nothing was connected. You can try again whenever you are ready.')
    : result === 'error' ? t((failure && FAILURES[failure]) || 'Error connecting account. Please try again.')
    : t(multiple ? 'Choose the accounts Plunk will publish to on Instagram.' : 'Choose the account Plunk will publish to on Instagram.');

  const ErrorIcon = expired ? Clock : result === 'cancelled' ? X : AlertTriangle;

  return (
    <Dialog open onOpenChange={open => !open && !pending && onClose()}>
      <DialogContent className="w-[calc(100%-1.5rem)] rounded-xl">
        <DialogHeader className="pr-8">
          {(result !== 'select' || expired) && <ErrorIcon className="mb-2 size-6 text-neutral-600" aria-hidden />}
          <DialogTitle>{t(title)}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {notice && <p role="alert" className="text-sm text-red-600">{t(notice)}</p>}
        {switching ? (
          <div className="flex justify-between gap-2">
            <Button variant="ghost" onClick={() => setSwitching(false)} disabled={pending}><ArrowLeft className="size-4" />{t('Back')}</Button>
            <Button onClick={() => onRetry(true)} disabled={pending}>{t('Connect to Instagram')}</Button>
          </div>
        ) : loading ? <p role="status" className="text-sm text-neutral-500">{t('Loading social channels…')}</p>
        : result === 'select' && offer && !expired ? (
          <>
            {!offer.accountId && (
              <div className="flex justify-end">
                <Button variant="outline" size="sm" onClick={() => setSwitching(true)} disabled={pending}>{t('Switch account')}</Button>
              </div>
            )}
            <AccountChoices offer={offer} pending={pending} onFinish={onFinish} />
          </>
        ) : (
          <div className="flex justify-between gap-2">
            <Button variant="ghost" onClick={onClose} disabled={pending}>{t('Back')}</Button>
            <Button onClick={() => onRetry()} disabled={pending}>
              {t(expired ? 'Start again' : failure === 'missing_permission' ? 'Connect again' : 'Try again')}
            </Button>
          </div>
        )}
        <footer className="border-t border-neutral-200 pt-3">
          <InstagramHelp label="Need help"
            links={[
              ['Connecting your Instagram account', INSTAGRAM_GUIDE],
              ['TryPost documentation', 'https://docs.trypost.it'],
            ]}
            note="Missing an account? Check that you manage it, then try again and allow every permission." />
        </footer>
      </DialogContent>
    </Dialog>
  );
}
