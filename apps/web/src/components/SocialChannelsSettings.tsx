import type {InstagramAutomationMode, SocialChannelDto, SocialChannelStatus} from '@plunk/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Skeleton,
} from '@plunk/ui';
import {Instagram, Plus, RefreshCw, Unplug} from 'lucide-react';
import {useRouter} from 'next/router';
import {useEffect, useRef, useState} from 'react';

import {useSocialChannels} from '../lib/hooks/useSocialChannels';
import {useTranslation} from '../lib/i18n';

const STATUS: Record<SocialChannelStatus, {label: string; variant: 'success' | 'warning' | 'neutral'}> = {
  CONNECTED: {label: 'Connected', variant: 'success'},
  TOKEN_EXPIRED: {label: 'Token expired', variant: 'warning'},
  DISCONNECTED: {label: 'Not connected', variant: 'neutral'},
};

const OAUTH_NOTICE = {
  connected: {message: 'Instagram connected.', error: false},
  cancelled: {message: 'Instagram connection cancelled.', error: false},
  error: {message: 'Could not connect Instagram. Try again.', error: true},
};

function readOAuthResult(value: string | string[] | undefined) {
  return value === 'connected' || value === 'cancelled' || value === 'error' ? value : null;
}

function webhookLabel(account: SocialChannelDto) {
  if (!account.capabilities.webhooks) return 'Webhooks unavailable';
  if (account.status !== 'CONNECTED') return 'Webhook inactive';
  return account.webhookSubscribed ? 'Webhook active' : 'Webhook pending';
}

export function SocialChannelsSettings({workspaceId, canManage}: {workspaceId: string; canManage: boolean}) {
  const {t, locale} = useTranslation();
  const router = useRouter();
  const {channels, error, isLoading, mutate, connect, disconnect, setAutomation} = useSocialChannels(workspaceId);
  const [automationPending, setAutomationPending] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [disconnectId, setDisconnectId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{message: string; error: boolean} | null>(null);
  const mounted = useRef(false);
  const oauthResult = readOAuthResult(router.query.socialResult);
  const oauthWorkspaceId = router.query.workspaceId;
  const actionPending = isConnecting || automationPending || disconnectId !== null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!router.isReady || !oauthResult || oauthWorkspaceId !== workspaceId) return;
    const timer = window.setTimeout(() => {
      setNotice(OAUTH_NOTICE[oauthResult]);
      void router.replace('/settings?tab=social', undefined, {shallow: true});
      if (oauthResult === 'connected') void mutate();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [router, oauthResult, oauthWorkspaceId, workspaceId, mutate]);

  async function handleConnect(accountId?: string) {
    setNotice(null);
    setIsConnecting(true);
    try {
      const {data} = await connect(accountId);
      if (mounted.current) window.location.assign(data.url);
    } catch {
      if (mounted.current) setNotice(OAUTH_NOTICE.error);
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handleDisconnect() {
    if (!canManage || !disconnectId) return;
    setNotice(null);
    try {
      await disconnect(disconnectId);
      void mutate();
      if (mounted.current) setNotice({message: 'Instagram disconnected.', error: false});
    } catch {
      if (mounted.current) setNotice({message: 'Could not disconnect. Try again.', error: true});
    }
  }

  async function handleAutomation(accountId: string, mode: InstagramAutomationMode) {
    setNotice(null);
    setAutomationPending(true);
    try {
      await setAutomation(accountId, mode);
    } catch (error) {
      const conflict = typeof error === 'object' && error !== null && 'status' in error && error.status === 409;
      if (mounted.current) setNotice({error: true, message: conflict
        ? 'Instagram automation is currently unavailable for this workspace.'
        : 'Could not update Instagram automation. Try again.'});
    } finally {
      if (mounted.current) setAutomationPending(false);
    }
  }

  const formatter = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short'});
  const renderDate = (date: string | null) =>
    date ? <time dateTime={date}>{formatter.format(new Date(date))}</time> : '—';

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Instagram className="h-5 w-5" />
              Instagram
            </CardTitle>
            <CardDescription className="mt-1.5">
              {t('Connect professional Instagram accounts to this workspace.')}
            </CardDescription>
          </div>
          {canManage && (
            <Button size="sm" disabled={actionPending} onClick={() => void handleConnect()}>
              <Plus className="h-4 w-4" />
              {t('Connect Instagram')}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {notice && (
          <p
            role={notice.error ? 'alert' : 'status'}
            className={`text-sm ${notice.error ? 'text-red-600' : 'text-neutral-600'}`}
          >
            {t(notice.message)}
          </p>
        )}
        {error ? (
          <div className="space-y-3">
            <p role="alert" className="text-sm text-red-600">
              {t('Could not load social channels.')}
            </p>
            <Button variant="outline" size="sm" onClick={() => void mutate()}>
              {t('Try again')}
            </Button>
          </div>
        ) : isLoading ? (
          <div
            role="status"
            aria-label={t('Loading social channels…')}
            className="space-y-3 rounded-lg border border-neutral-200 p-4"
          >
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-56 max-w-full" />
          </div>
        ) : channels.length === 0 ? (
          <p className="text-sm text-neutral-500">{t('No Instagram accounts yet.')}</p>
        ) : (
          <ul className="space-y-3">
            {channels.map(account => {
              const {label, variant} = STATUS[account.status];
              return (
                <li key={account.id} className="space-y-4 rounded-lg border border-neutral-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      {account.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={account.avatarUrl}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="h-10 w-10 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-neutral-600">
                          <Instagram className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-neutral-900">
                          {account.displayName || (account.username ? `@${account.username}` : account.platformUserId)}
                        </p>
                        {account.displayName && account.username && (
                          <p className="truncate text-xs text-neutral-500">@{account.username}</p>
                        )}
                      </div>
                    </div>
                    <Badge variant={variant}>{t(label)}</Badge>
                  </div>
                  <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-xs text-neutral-500">{t('Token expiry')}</dt>
                      <dd>{renderDate(account.tokenExpiresAt)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-neutral-500">{t('Last verified')}</dt>
                      <dd>{renderDate(account.lastVerifiedAt)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-neutral-500">{t('Webhooks')}</dt>
                      <dd>{t(webhookLabel(account))}</dd>
                    </div>
                  </dl>
                  {account.status === 'CONNECTED' && account.automation && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-3">
                      <div>
                        <label htmlFor={`automation-${account.id}`} className="text-sm font-medium">{t('Instagram automation')}</label>
                        {account.automation.draining && <p className="text-xs text-neutral-500">{t('Waiting for outstanding sends…')}</p>}
                        {!account.automation.available && !account.automation.draining && (
                          <p className="text-xs text-neutral-500">{t('Instagram automation is currently unavailable for this workspace.')}</p>
                        )}
                      </div>
                      {canManage ? (
                        <select id={`automation-${account.id}`} className="h-9 rounded-md border border-neutral-200 bg-white px-3 text-sm"
                          value={account.automation.mode} disabled={actionPending || account.automation.draining || !account.automation.available}
                          onChange={event => void handleAutomation(account.id, event.target.value as InstagramAutomationMode)}>
                          <option value="OFF">{t('Off')}</option>
                          <option value="SHADOW">{t('Shadow mode')}</option>
                          <option value="ACTIVE">{t('Active')}</option>
                        </select>
                      ) : <span className="text-sm text-neutral-600">{t({OFF: 'Off', SHADOW: 'Shadow mode', ACTIVE: 'Active'}[account.automation.mode])}</span>}
                    </div>
                  )}
                  {canManage && (
                    <div className="flex flex-wrap gap-2">
                      {account.status !== 'CONNECTED' && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={actionPending}
                          onClick={() => void handleConnect(account.id)}
                        >
                          <RefreshCw className="h-4 w-4" />
                          {t('Reconnect')}
                        </Button>
                      )}
                      {account.status !== 'DISCONNECTED' && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={actionPending}
                          onClick={() => setDisconnectId(account.id)}
                        >
                          <Unplug className="h-4 w-4" />
                          {t('Disconnect')}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      <ConfirmDialog
        open={canManage && !!disconnectId}
        onOpenChange={open => !open && setDisconnectId(null)}
        onConfirm={handleDisconnect}
        title={t('Disconnect Instagram?')}
        description={t('This workspace will stop receiving Instagram updates for this account.')}
        confirmText={t('Disconnect')}
        loadingText={t('Disconnecting…')}
        icon={Unplug}
        variant="destructive"
      />
    </Card>
  );
}
