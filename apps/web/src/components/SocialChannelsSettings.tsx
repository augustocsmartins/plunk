import type {InstagramAutomationMode, InstagramLoginMethod, SocialChannelDto, SocialChannelStatus} from '@plunk/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Input,
  Skeleton,
} from '@plunk/ui';
import {AtSign, ExternalLink, Instagram, LayoutGrid, Link2, Music2, Pin, Plus, RefreshCw, Send, Unplug, Youtube} from 'lucide-react';
import {useRouter} from 'next/router';
import {useEffect, useRef, useState} from 'react';

import {useInstagramConnectionOffer, useSocialChannels} from '../lib/hooks/useSocialChannels';
import {useTranslation} from '../lib/i18n';
import {INSTAGRAM_METHODS, InstagramConnectDialog} from './InstagramConnectDialog';
import {InstagramConnectionFinish} from './InstagramConnectionFinish';
import {PinterestBoardsDialog} from './PinterestBoardsDialog';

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

export function SocialChannelsSettings({workspaceId, canManage, methods = INSTAGRAM_METHODS, facebookEnabled = true, threadsEnabled = true, tiktokEnabled = true, youtubeEnabled = true, pinterestEnabled = true, telegramEnabled = true}: {
  workspaceId: string; canManage: boolean; methods?: readonly InstagramLoginMethod[]; facebookEnabled?: boolean; threadsEnabled?: boolean; tiktokEnabled?: boolean; youtubeEnabled?: boolean; pinterestEnabled?: boolean; telegramEnabled?: boolean;
}) {
  const {t, locale} = useTranslation();
  const router = useRouter();
  const {channels, error, isLoading, mutate, connect, disconnect, setAutomation, finishOffer, connectFacebook, finishFacebookOffer, connectThreads, finishThreadsOffer, connectTikTok, finishTikTokOffer, connectYouTube, finishYouTubeOffer, connectPinterest, finishPinterestOffer, connectTelegram, telegramStatus} = useSocialChannels(workspaceId);
  const [automationPending, setAutomationPending] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [connecting, setConnecting] = useState<{accountId?: string; telegram?: boolean} | null>(null);
  const [search, setSearch] = useState('');
  const [connectionError, setConnectionError] = useState<string>();
  const [disconnectId, setDisconnectId] = useState<string | null>(null);
  const [boardsFor, setBoardsFor] = useState<SocialChannelDto | null>(null);
  const [notice, setNotice] = useState<{message: string; error: boolean} | null>(null);
  const mounted = useRef(false);
  const oauthResult = readOAuthResult(router.query.socialResult);
  const queryMethod = router.query.socialMethod;
  const returnMethod = queryMethod === 'INSTAGRAM' || queryMethod === 'UNIFIED' ? queryMethod : undefined;
  const returnsHere = router.isReady && router.query.workspaceId === workspaceId && canManage;
  const ticket = returnsHere && router.query.socialResult === 'select' && typeof router.query.socialConnection === 'string'
    ? router.query.socialConnection : undefined;
  const isFacebook = router.query.socialPlatform === 'FACEBOOK';
  const isThreads = router.query.socialPlatform === 'THREADS';
  const isTikTok = router.query.socialPlatform === 'TIKTOK';
  const isYouTube = router.query.socialPlatform === 'YOUTUBE';
  const isPinterest = router.query.socialPlatform === 'PINTEREST';
  const {data: offer, isLoading: loadingOffer, error: offerError, mutate: refreshOffer} = useInstagramConnectionOffer(
    workspaceId, ticket, isFacebook ? 'facebook' : isThreads ? 'threads' : isTikTok ? 'tiktok' : isYouTube ? 'youtube' : isPinterest ? 'pinterest' : 'instagram');
  const flowResult = ticket ? 'select' : returnsHere && (returnMethod || isFacebook || isThreads || isTikTok || isYouTube || isPinterest) && (oauthResult === 'error' || oauthResult === 'cancelled')
    ? oauthResult : undefined;
  const failure = typeof router.query.socialFailure === 'string' ? router.query.socialFailure : undefined;
  const offerExpired = offerError?.status === 404;
  const returnAccount = typeof router.query.socialAccount === 'string' ? router.query.socialAccount : undefined;
  const oauthWorkspaceId = router.query.workspaceId;
  const actionPending = isConnecting || automationPending || disconnectId !== null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!router.isReady || !oauthResult || oauthWorkspaceId !== workspaceId || flowResult) return;
    const timer = window.setTimeout(() => {
      setNotice(OAUTH_NOTICE[oauthResult]);
      void router.replace('/settings?tab=social', undefined, {shallow: true});
      if (oauthResult === 'connected') void mutate();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [router, oauthResult, oauthWorkspaceId, workspaceId, mutate, flowResult]);

  function openTelegram(accountId: string) {
    setNotice(null);
    setConnectionError(undefined);
    setConnecting({accountId, telegram: true});
  }

  function handleTelegramConnected() {
    setConnecting(null);
    setNotice({message: 'Telegram connected.', error: false});
    void mutate();
  }

  function openConnect(accountId?: string) {
    setConnectionError(undefined);
    setConnecting({accountId});
  }

  async function handleConnect(accountId?: string, method?: InstagramLoginMethod, switchAccount?: boolean) {
    setNotice(null);
    setConnectionError(undefined);
    setIsConnecting(true);
    try {
      const {data} = await connect({...accountId && {accountId}, ...method && {method}, ...switchAccount && {switchAccount}});
      if (mounted.current) window.location.assign(data.url);
    } catch (error) {
      if (mounted.current) {
        const message = typeof error === 'object' && error !== null && 'status' in error && error.status === 503
          ? 'Instagram is not configured.' : OAUTH_NOTICE.error.message;
        if (connecting || flowResult) setConnectionError(message);
        else setNotice({message, error: true});
      }
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handleFacebookConnect(accountId?: string, switchAccount?: boolean) {
    setConnectionError(undefined);
    setIsConnecting(true);
    try {
      const {data} = await connectFacebook({...accountId && {accountId}, ...switchAccount && {switchAccount}});
      if (mounted.current) window.location.assign(data.url);
    } catch {
      if (mounted.current) setConnectionError('Could not connect Facebook. Try again.');
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handleThreadsConnect(accountId?: string, switchAccount?: boolean) {
    setConnectionError(undefined);
    setIsConnecting(true);
    try {
      const {data} = await connectThreads({...accountId && {accountId}, ...switchAccount && {switchAccount}});
      if (mounted.current) window.location.assign(data.url);
    } catch {
      if (mounted.current) setConnectionError('Could not connect Threads. Try again.');
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handleTikTokConnect(accountId?: string, switchAccount?: boolean) {
    setConnectionError(undefined);
    setIsConnecting(true);
    try {
      const {data} = await connectTikTok({...accountId && {accountId}, ...switchAccount && {switchAccount}});
      if (mounted.current) window.location.assign(data.url);
    } catch {
      if (mounted.current) setConnectionError('Could not connect TikTok. Try again.');
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handleYouTubeConnect(accountId?: string, switchAccount?: boolean) {
    setConnectionError(undefined);
    setIsConnecting(true);
    try {
      const {data} = await connectYouTube({...accountId && {accountId}, ...switchAccount && {switchAccount}});
      if (mounted.current) window.location.assign(data.url);
    } catch {
      if (mounted.current) setConnectionError('Could not connect YouTube. Try again.');
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handlePinterestConnect(accountId?: string, switchAccount?: boolean) {
    setConnectionError(undefined);
    setIsConnecting(true);
    try {
      const {data} = await connectPinterest({...accountId && {accountId}, ...switchAccount && {switchAccount}});
      if (mounted.current) window.location.assign(data.url);
    } catch {
      if (mounted.current) setConnectionError('Could not connect Pinterest. Try again.');
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  function closeOffer() {
    setConnectionError(undefined);
    void router.replace('/settings?tab=social', undefined, {shallow: true});
  }

  async function handleFinish(ids: string[]) {
    if (!ticket) return;
    setIsConnecting(true);
    setConnectionError(undefined);
    try {
      await (isFacebook ? finishFacebookOffer(ticket, ids) : isThreads ? finishThreadsOffer(ticket, ids) : isTikTok ? finishTikTokOffer(ticket, ids) : isYouTube ? finishYouTubeOffer(ticket, ids) : isPinterest ? finishPinterestOffer(ticket, ids) : finishOffer(ticket, ids));
      if (mounted.current) {
        setNotice(isFacebook ? {message: 'Facebook connected.', error: false}
          : isThreads ? {message: 'Threads connected.', error: false}
          : isTikTok ? {message: 'TikTok connected.', error: false}
          : isYouTube ? {message: 'YouTube connected.', error: false}
          : isPinterest ? {message: 'Pinterest connected.', error: false} : OAUTH_NOTICE.connected);
        closeOffer();
        void mutate();
      }
    } catch (error) {
      if (mounted.current) {
        if (typeof error === 'object' && error !== null && 'status' in error && error.status === 404) {
          void refreshOffer().catch(() => undefined);
        } else {
          setConnectionError(isFacebook ? 'Could not connect Facebook. Try again.' : isThreads ? 'Could not connect Threads. Try again.' : isTikTok ? 'Could not connect TikTok. Try again.' : isYouTube ? 'Could not connect YouTube. Try again.' : isPinterest ? 'Could not connect Pinterest. Try again.' : OAUTH_NOTICE.error.message);
        }
      }
    } finally {
      if (mounted.current) setIsConnecting(false);
    }
  }

  async function handleDisconnect() {
    if (!canManage || !disconnectId) return;
    const platform = channels.find(account => account.id === disconnectId)?.platform;
    setNotice(null);
    try {
      await disconnect(disconnectId);
      void mutate();
      if (mounted.current) setNotice({message: platform === 'FACEBOOK' ? 'Facebook disconnected.' : platform === 'THREADS' ? 'Threads disconnected.' : platform === 'TIKTOK' ? 'TikTok disconnected.' : platform === 'YOUTUBE' ? 'YouTube disconnected.' : platform === 'PINTEREST' ? 'Pinterest disconnected.' : platform === 'TELEGRAM' ? 'Telegram disconnected.' : 'Instagram disconnected.', error: false});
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

  const disconnectPlatform = channels.find(account => account.id === disconnectId)?.platform;
  const query = search.trim().toLocaleLowerCase(locale).replace(/^@/, '');
  const filtered = channels.filter(account => [account.displayName, account.username, account.platform]
    .some(value => value?.toLocaleLowerCase(locale).includes(query)));
  const canConnect = canManage && (methods.length > 0 || facebookEnabled || threadsEnabled || tiktokEnabled || youtubeEnabled || pinterestEnabled || telegramEnabled);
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
              {t('Channels')}
            </CardTitle>
            <CardDescription className="mt-1.5">
              {t("Manage this workspace's connected channels.")}
            </CardDescription>
          </div>
          {canConnect && (
            <Button size="sm" disabled={actionPending} onClick={() => openConnect()}>
              <Plus className="h-4 w-4" />
              {t('Connect channel')}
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
          <div className="space-y-2 rounded-lg border border-dashed border-neutral-200 p-8 text-center">
            <Instagram className="mx-auto size-8 text-neutral-500" aria-hidden />
            <p className="font-medium">{t('No channels connected')}</p>
            <p className="text-sm text-neutral-500">{t('Connect your first channel to start publishing.')}</p>
            {canConnect && <Button size="sm" disabled={actionPending} onClick={() => openConnect()}>
              <Plus className="size-4" />{t('Connect channel')}
            </Button>}
          </div>
        ) : (
          <>
            <Input aria-label={t('Search by name, @username or network')} value={search} onChange={event => setSearch(event.target.value)}
              placeholder={t('Search by name, @username or network')} />
            {!filtered.length && <p className="text-sm text-neutral-500">{t('No channels match your search.')}</p>}
            <ul className="space-y-3">
              {filtered.map(account => {
                const {label, variant} = STATUS[account.status];
                // Members of the workspace can read and create boards; only admins change the connection.
                const boardsButton = account.platform === 'PINTEREST' && account.status === 'CONNECTED' && (
                  <Button variant="outline" size="sm" disabled={actionPending} onClick={() => setBoardsFor(account)}>
                    <LayoutGrid className="size-4" />{t('Boards')}
                  </Button>
                );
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
                            {account.platform === 'THREADS' ? <AtSign className="h-5 w-5" /> : account.platform === 'TIKTOK' ? <Music2 className="h-5 w-5" /> : account.platform === 'YOUTUBE' ? <Youtube className="h-5 w-5" /> : account.platform === 'PINTEREST' ? <Pin className="h-5 w-5" /> : account.platform === 'TELEGRAM' ? <Send className="h-5 w-5" /> : <Instagram className="h-5 w-5" />}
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
                      <div className="flex items-center gap-2">
                        {account.platform === 'INSTAGRAM' && account.metaLogin === 'UNIFIED' && <Badge variant="neutral">{t('Instagram via Facebook')}</Badge>}
                        <Badge variant={variant}>{t(label)}</Badge>
                      {account.username && (
                        <a href={account.platform === 'THREADS'
                          ? `https://www.threads.net/@${encodeURIComponent(account.username)}`
                          : account.platform === 'TIKTOK' ? `https://www.tiktok.com/@${encodeURIComponent(account.username)}`
                          : account.platform === 'PINTEREST' ? `https://www.pinterest.com/${encodeURIComponent(account.username)}/`
                          : account.platform === 'TELEGRAM' ? `https://t.me/${encodeURIComponent(account.username)}`
                          : account.platform === 'YOUTUBE' ? `https://www.youtube.com/${account.username === account.platformUserId ? 'channel/' : '@'}${encodeURIComponent(account.username)}`
                          : `https://www.${account.platform === 'FACEBOOK' ? 'facebook' : 'instagram'}.com/${encodeURIComponent(account.username)}/`}
                          target="_blank" rel="noopener noreferrer" title={t('View profile')} aria-label={t('View profile')}
                          className="inline-flex size-8 items-center justify-center rounded-md text-neutral-600 hover:bg-neutral-100">
                          <ExternalLink className="size-4" aria-hidden />
                        </a>
                      )}
                      </div>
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
                    {account.platform === 'INSTAGRAM' && account.status === 'CONNECTED' && account.automation && (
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
                    {!canManage && boardsButton && <div className="flex flex-wrap gap-2">{boardsButton}</div>}
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        {(account.platform === 'FACEBOOK' || (account.platform === 'THREADS' && threadsEnabled) || (account.platform === 'TIKTOK' && tiktokEnabled) || (account.platform === 'YOUTUBE' && youtubeEnabled) || (account.platform === 'PINTEREST' && pinterestEnabled) || (account.platform === 'TELEGRAM' && telegramEnabled) || (account.platform === 'INSTAGRAM' && methods.includes(account.metaLogin ?? 'INSTAGRAM'))) && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={actionPending}
                            onClick={() => account.platform === 'TELEGRAM' ? openTelegram(account.id) : void (account.platform === 'FACEBOOK' ? handleFacebookConnect(account.id)
                              : account.platform === 'THREADS' ? handleThreadsConnect(account.id)
                              : account.platform === 'TIKTOK' ? handleTikTokConnect(account.id)
                              : account.platform === 'YOUTUBE' ? handleYouTubeConnect(account.id)
                              : account.platform === 'PINTEREST' ? handlePinterestConnect(account.id) : handleConnect(account.id, account.metaLogin))}
                          >
                            <RefreshCw className="h-4 w-4" />
                            {t(account.status === 'CONNECTED' ? 'Refresh connection' : 'Reconnect')}
                          </Button>
                        )}
                        {boardsButton}
                        {account.platform === 'INSTAGRAM' && account.status === 'CONNECTED' && account.metaLogin === 'INSTAGRAM' && methods.includes('UNIFIED') && (
                          <Button variant="outline" size="sm" disabled={actionPending} onClick={() => openConnect(account.id)}>
                            <Link2 className="size-4" />{t('Link to a Facebook Page')}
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
          </>
        )}
      </CardContent>
      {canManage && connecting && (
        <InstagramConnectDialog facebookEnabled={facebookEnabled} threadsEnabled={threadsEnabled} tiktokEnabled={tiktokEnabled} youtubeEnabled={youtubeEnabled} pinterestEnabled={pinterestEnabled} methods={methods} linking={!!connecting.accountId && !connecting.telegram} pending={isConnecting}
          error={connectionError} onClose={() => setConnecting(null)} telegramEnabled={telegramEnabled} telegramReconnectId={connecting.telegram ? connecting.accountId : undefined}
          telegram={{onStart: connectTelegram, onStatus: telegramStatus, onConnected: handleTelegramConnected}}
          onFacebook={() => void handleFacebookConnect()} onThreads={() => void handleThreadsConnect()} onTikTok={() => void handleTikTokConnect()} onYouTube={() => void handleYouTubeConnect()} onPinterest={() => void handlePinterestConnect()} onConnect={method => void handleConnect(connecting.accountId, method)} />
      )}
      {flowResult && (returnMethod || isFacebook || isThreads || isTikTok || isYouTube || isPinterest) && (
        <InstagramConnectionFinish facebook={isFacebook} threads={isThreads} tiktok={isTikTok} youtube={isYouTube} pinterest={isPinterest} key={ticket ?? flowResult} method={returnMethod ?? 'UNIFIED'}
          loading={loadingOffer} offer={offer?.data} result={offerError && !offerExpired ? 'error' : flowResult} expired={offerExpired}
          failure={failure}
          pending={isConnecting} notice={connectionError} onClose={closeOffer}
          onRetry={switchAccount => void (isFacebook ? handleFacebookConnect(offer?.data.accountId ?? returnAccount, switchAccount)
            : isThreads ? handleThreadsConnect(offer?.data.accountId ?? returnAccount, switchAccount)
            : isTikTok ? handleTikTokConnect(offer?.data.accountId ?? returnAccount, switchAccount)
            : isYouTube ? handleYouTubeConnect(offer?.data.accountId ?? returnAccount, switchAccount)
            : isPinterest ? handlePinterestConnect(offer?.data.accountId ?? returnAccount, switchAccount) : handleConnect(offer?.data.accountId ?? returnAccount, returnMethod, switchAccount))}
          onFinish={ids => void handleFinish(ids)} />
      )}
      {boardsFor && <PinterestBoardsDialog workspaceId={workspaceId} account={boardsFor} onClose={() => setBoardsFor(null)} />}
      <ConfirmDialog
        open={canManage && !!disconnectId}
        onOpenChange={open => !open && setDisconnectId(null)}
        onConfirm={handleDisconnect}
        title={t(disconnectPlatform === 'FACEBOOK' ? 'Disconnect Facebook?' : disconnectPlatform === 'THREADS' ? 'Disconnect Threads?' : disconnectPlatform === 'TIKTOK' ? 'Disconnect TikTok?' : disconnectPlatform === 'YOUTUBE' ? 'Disconnect YouTube?' : disconnectPlatform === 'PINTEREST' ? 'Disconnect Pinterest?' : disconnectPlatform === 'TELEGRAM' ? 'Disconnect Telegram?' : 'Disconnect Instagram?')}
        description={t(disconnectPlatform === 'FACEBOOK'
          ? 'This workspace will no longer be connected to this Facebook Page.'
          : disconnectPlatform === 'THREADS' ? 'This workspace will no longer be connected to this Threads profile.'
          : disconnectPlatform === 'TIKTOK' ? 'This workspace will no longer be connected to this TikTok account.'
          : disconnectPlatform === 'YOUTUBE' ? 'This workspace will no longer be connected to this YouTube channel.'
          : disconnectPlatform === 'PINTEREST' ? 'This workspace will no longer be connected to this Pinterest profile.'
          : disconnectPlatform === 'TELEGRAM' ? 'This workspace will no longer be connected to this Telegram channel or group.'
          : 'This workspace will stop receiving Instagram updates for this account.')}
        confirmText={t('Disconnect')}
        loadingText={t('Disconnecting…')}
        icon={Unplug}
        variant="destructive"
      />
    </Card>
  );
}
