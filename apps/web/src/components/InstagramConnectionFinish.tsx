import type {InstagramConnectionOffer, InstagramLoginMethod} from '@plunk/types';
import {Badge, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@plunk/ui';
import {AlertTriangle, ArrowLeft, AtSign, Clock, Instagram, Music2, Pin, X, Youtube} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../lib/i18n';
import {INSTAGRAM_GUIDE, InstagramHelp, PINTEREST_GUIDE, THREADS_GUIDE, TIKTOK_GUIDE, YOUTUBE_GUIDE} from './InstagramConnectDialog';

const FAILURES: Record<string, string> = {
  publish_permission_missing: 'Permission to publish on Facebook Pages is required. Connect again and allow it.',
  pages_read_incomplete: 'We could not finish reading your Pages. Please try again in a moment.',
  page_not_found: 'The Facebook Page you are reconnecting was not found.',
  missing_permission: 'Plunk needs permission to publish your posts. Connect again and keep that permission checked.',
  no_pages: 'No Facebook Pages with linked Instagram accounts found.',
  page_access: 'We found Pages, but none you can post to. You need a role on the Page itself, and every permission accepted.',
  incomplete: 'We could not finish reading your Pages. Please try again in a moment.',
  wrong_account: 'That is a different account. Authorize the one you are reconnecting.',
  all_connected: 'Every account on this login is already connected.',
};

const THREADS_FAILURES: Record<string, string> = {
  publish_permission_missing: 'Permission to publish on Threads is required. Connect again and allow it.',
  wrong_account: 'That is a different account. Authorize the one you are reconnecting.',
  error_connecting: 'Error connecting account. Please try again.',
};

const TIKTOK_FAILURES: Record<string, string> = {
  ...THREADS_FAILURES,
  publish_permission_missing: 'Permission to publish on TikTok is required. Connect again and allow it.',
};

const PINTEREST_FAILURES: Record<string, string> = {
  ...THREADS_FAILURES,
  publish_permission_missing: 'Permission to publish on Pinterest is required. Connect again and allow it.',
};

const YOUTUBE_FAILURES: Record<string, string> = {
  ...THREADS_FAILURES,
  publish_permission_missing: 'Permission to publish on YouTube is required. Connect again and allow it.',
  no_youtube_channels: 'No YouTube channels found. Please create a channel first.',
  channel_not_found: 'The YouTube channel you are reconnecting was not found.',
};

type Props = {
  facebook?: boolean;
  threads?: boolean;
  tiktok?: boolean;
  youtube?: boolean;
  pinterest?: boolean;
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

function AccountChoices({offer, pending, onFinish, facebook, threads, tiktok, youtube, pinterest}: {
  facebook?: boolean;
  threads?: boolean;
  tiktok?: boolean;
  youtube?: boolean;
  pinterest?: boolean;
  offer: InstagramConnectionOffer; pending: boolean; onFinish: (ids: string[]) => void;
}) {
  const {t} = useTranslation();
  const eligible = offer.identities.filter(identity => !identity.locked);
  const multiple = offer.identities.length > 1;
  const [selection, setSelection] = useState(() => multiple && !offer.accountId ? [] : eligible.map(identity => identity.id));
  const eligibleIds = [...new Set(eligible.map(identity => identity.id))];
  const selected = eligibleIds.filter(id => selection.includes(id));
  const allSelected = eligibleIds.length > 0 && selected.length === eligibleIds.length;

  return (
    <>
      {eligible.length === 0 && <p className="text-sm text-neutral-600">{t(facebook ? 'All your Facebook Pages are already connected.' : threads ? 'This Threads profile is already connected.' : tiktok ? 'This TikTok account is already connected.' : youtube ? 'All your YouTube channels are already connected.' : pinterest ? 'This Pinterest profile is already connected.' : 'All your Instagram accounts are already connected.')}</p>}
      {multiple && (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span aria-live="polite">{t('{count} selected', {count: selected.length})}</span>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={allSelected} disabled={pending || eligible.length === 0}
              ref={input => {if (input) input.indeterminate = !allSelected && selected.length > 0;}}
              onChange={() => setSelection(allSelected ? [] : eligibleIds)} />
            {t('Select all accounts')}
          </label>
        </div>
      )}
      <ul className="space-y-2">
        {offer.identities.map((identity, index) => (
          <li key={`${identity.id}:${index}`}>
            <label className="flex items-center gap-3 rounded-lg border border-neutral-200 p-3 text-sm has-[:checked]:border-neutral-600">
              {identity.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={identity.avatarUrl} alt="" className="size-10 rounded-full object-cover" referrerPolicy="no-referrer" />
              ) : threads ? <AtSign className="size-8 shrink-0 text-neutral-500" aria-hidden /> : tiktok ? <Music2 className="size-8 shrink-0 text-neutral-500" aria-hidden /> : youtube ? <Youtube className="size-8 shrink-0 text-neutral-500" aria-hidden /> : pinterest ? <Pin className="size-8 shrink-0 text-neutral-500" aria-hidden /> : <Instagram className="size-8 shrink-0 text-neutral-500" aria-hidden />}
              <span className="flex flex-1 flex-col">
                <strong>{identity.displayName || identity.username || identity.id}</strong>
                {identity.username && <span className="text-neutral-600">@{identity.username}</span>}
                <span className="text-neutral-600">{t(facebook ? 'Page' : youtube ? 'Channel' : 'Profile')}</span>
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
  const {method, loading, offer, result, expired, failure, pending, notice, onClose, onRetry, onFinish, facebook, threads, tiktok, youtube, pinterest} = props;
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
    ? t(facebook ? 'Go to Facebook and switch to the account you want, then click “Connect to Facebook” below.'
      : threads ? 'Go to Threads and switch to the account you want, then click “Connect to Threads” below.'
      : tiktok ? 'Go to TikTok and switch to the account you want, then click “Connect to TikTok” below.'
      : youtube ? 'Go to YouTube and switch to the account you want, then click “Connect to YouTube” below.'
      : pinterest ? 'Go to Pinterest and switch to the account you want, then click “Connect to Pinterest” below.'
      : 'Go to {site} and switch to the account you want, then click “Connect to Instagram” below.', {site})
    : expired ? t('For your security, a connection expires after 15 minutes. Start again to connect your account.')
    : result === 'cancelled' ? t('Nothing was connected. You can try again whenever you are ready.')
    : result === 'error' ? t((facebook && failure === 'no_pages' ? 'No Facebook Pages found.' : failure && (threads ? THREADS_FAILURES : tiktok ? TIKTOK_FAILURES : youtube ? YOUTUBE_FAILURES : pinterest ? PINTEREST_FAILURES : FAILURES)[failure]) || 'Error connecting account. Please try again.')
    : t(facebook ? 'Choose the Facebook Pages Plunk will publish to.' : threads ? 'Choose the Threads profile Plunk will publish to.' : tiktok ? 'Choose the TikTok account Plunk will publish to.' : youtube ? 'Choose the YouTube channels Plunk will publish to.' : pinterest ? 'Choose the Pinterest profile Plunk will publish to.' : multiple ? 'Choose the accounts Plunk will publish to on Instagram.' : 'Choose the account Plunk will publish to on Instagram.');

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
            <Button onClick={() => onRetry(true)} disabled={pending}>{t(facebook ? 'Connect to Facebook' : threads ? 'Connect to Threads' : tiktok ? 'Connect to TikTok' : youtube ? 'Connect to YouTube' : pinterest ? 'Connect to Pinterest' : 'Connect to Instagram')}</Button>
          </div>
        ) : loading ? <p role="status" className="text-sm text-neutral-500">{t('Loading social channels…')}</p>
        : result === 'select' && offer && !expired ? (
          <>
            {!offer.accountId && (
              <div className="flex justify-end">
                <Button variant="outline" size="sm" onClick={() => setSwitching(true)} disabled={pending}>{t('Switch account')}</Button>
              </div>
            )}
            <AccountChoices facebook={facebook} threads={threads} tiktok={tiktok} youtube={youtube} pinterest={pinterest} offer={offer} pending={pending} onFinish={onFinish} />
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
              threads ? ['Connecting your Threads account', THREADS_GUIDE]
                : tiktok ? ['Connecting your TikTok account', TIKTOK_GUIDE] : youtube ? ['Connecting your YouTube account', YOUTUBE_GUIDE] : pinterest ? ['Connecting your Pinterest account', PINTEREST_GUIDE] : ['Connecting your Instagram account', INSTAGRAM_GUIDE],
              ['TryPost documentation', 'https://docs.trypost.it'],
            ]}
            note="Missing an account? Check that you manage it, then try again and allow every permission." />
        </footer>
      </DialogContent>
    </Dialog>
  );
}
