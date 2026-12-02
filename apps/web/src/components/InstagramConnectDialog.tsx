import type {InstagramLoginMethod, TelegramConnectStart, TelegramConnectStatus} from '@plunk/types';
import {
  Badge, Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@plunk/ui';
import {ArrowLeft, AtSign, Check, ChevronDown, ExternalLink, Facebook, Info, Instagram, Music2, Pin, RefreshCw, Send, Youtube} from 'lucide-react';
import type {ComponentType} from 'react';
import {useState} from 'react';

import {useTranslation} from '../lib/i18n';
import {TelegramConnectStep} from './TelegramConnectStep';

export const INSTAGRAM_METHODS: readonly InstagramLoginMethod[] = ['INSTAGRAM', 'UNIFIED'];

export const INSTAGRAM_GUIDE = 'https://docs.trypost.it/platforms/instagram';
const MEDIA_GUIDE = 'https://docs.trypost.it/knowledge-base/media#instagram';
export const THREADS_GUIDE = 'https://docs.trypost.it/platforms/threads';
export const TIKTOK_GUIDE = 'https://docs.trypost.it/platforms/tiktok';
export const PINTEREST_GUIDE = 'https://docs.trypost.it/platforms/pinterest';
export const TELEGRAM_GUIDE = 'https://docs.trypost.it/platforms/telegram';
export const YOUTUBE_GUIDE = 'https://docs.trypost.it/platforms/youtube';
const DOCS = ['TryPost documentation', 'https://docs.trypost.it'] as const;

type OAuthNetwork = 'pinterest' | 'telegram' | 'threads' | 'tiktok' | 'youtube';

/** Networks offered in the grid, each with the copy of its details step. Telegram connects through a bot, not a redirect. */
const OAUTH_NETWORKS: Record<OAuthNetwork, {
  name: string; subtitle: string; Icon: ComponentType<{className?: string; 'aria-hidden'?: boolean}>;
  detailsLabel: string; why: string; reasons: string[]; tip: string; features: string[]; connect: string;
  help: ReadonlyArray<readonly [string, string]>;
}> = {
  pinterest: {
    name: 'Pinterest', subtitle: 'Profile', Icon: Pin,
    detailsLabel: 'More details about Pinterest', why: 'Why Pinterest', connect: 'Connect Pinterest',
    reasons: [
      'Inspire and get discovered by 482 million active users.',
      'Drive high-quality referral traffic straight to your site.',
      'Reach people who are actively planning what to buy.',
    ],
    tip: '80% of weekly Pinners have discovered a new brand or product on Pinterest. That makes it a great place to introduce yours.',
    features: ['Images', 'Videos', 'Analytics'],
    help: [['Connecting your Pinterest account', PINTEREST_GUIDE], ['Pinterest media requirements', 'https://docs.trypost.it/knowledge-base/media#pinterest'], DOCS],
  },
  telegram: {
    name: 'Telegram', subtitle: 'Channel or group', Icon: Send,
    detailsLabel: 'More details about Telegram', why: 'Why Telegram', connect: 'Connect Telegram',
    reasons: [
      'Publish straight to your channels and groups.',
      'Your posts reach subscribers directly, with no algorithm in between.',
      'Share text, images and videos in one place.',
    ],
    tip: 'Telegram connects through a bot: add it as an admin of your channel or group, post the command we give you, and you are ready to publish.',
    features: ['Text', 'Images', 'Videos'],
    help: [['Connecting your Telegram account', TELEGRAM_GUIDE], ['Telegram media requirements', 'https://docs.trypost.it/knowledge-base/media#telegram'], DOCS],
  },
  threads: {
    name: 'Threads', subtitle: 'Profile', Icon: AtSign,
    detailsLabel: 'More details about Threads', why: 'Why Threads', connect: 'Connect Threads',
    reasons: [
      'Reach a fast-growing community of more than 150 million people.',
      'Build a community through real, two-way conversations.',
      'Jump into news and trends as they happen.',
    ],
    tip: 'When you join Threads, your Instagram followers who are already there get notified, so you rarely start from zero.',
    features: ['Text', 'Images', 'Videos', 'Analytics'],
    help: [['Connecting your Threads account', THREADS_GUIDE], ['Threads media requirements', 'https://docs.trypost.it/knowledge-base/media#threads'], DOCS],
  },
  tiktok: {
    name: 'TikTok', subtitle: 'Business or Personal', Icon: Music2,
    detailsLabel: 'More details about TikTok', why: 'Why TikTok', connect: 'Connect TikTok',
    reasons: [
      'Get in front of 1 billion active users.',
      'Ride an average engagement rate of 6.92%.',
      'Create for an audience that spends about 52 minutes a day in the app.',
    ],
    tip: 'TikTok was the most downloaded app in the world in 2020, ahead of Facebook and WhatsApp. Short, vertical videos are the way in.',
    features: ['Images', 'Videos', 'Analytics'],
    help: [['Connecting your TikTok account', TIKTOK_GUIDE], ['TikTok media requirements', 'https://docs.trypost.it/knowledge-base/media#tiktok'], DOCS],
  },
  youtube: {
    name: 'YouTube', subtitle: 'Channel', Icon: Youtube,
    detailsLabel: 'More details about YouTube', why: 'Why YouTube', connect: 'Connect YouTube',
    reasons: [
      'Reach an audience of 2 billion people.',
      'Get found on the world’s second-largest search engine.',
      'Tap into more than a billion hours of video watched every day.',
    ],
    tip: 'Shorts are vertical videos of up to three minutes. A clear title helps, since it is what people see first in search and in the Shorts feed.',
    features: ['Videos', 'Analytics'],
    help: [['Connecting your YouTube account', YOUTUBE_GUIDE], ['YouTube media requirements', 'https://docs.trypost.it/knowledge-base/media#youtube'], DOCS],
  },
};
/** The networks each details step suggests, as the reference lists them; only those the install offers are shown. */
const WORKS_WELL_WITH: Record<OAuthNetwork, ReadonlyArray<'Instagram' | 'TikTok' | 'YouTube' | 'Facebook'>> = {
  pinterest: ['Instagram', 'TikTok'],
  telegram: [],
  threads: ['Instagram'],
  tiktok: ['YouTube', 'Instagram'],
  youtube: ['TikTok', 'Instagram', 'Facebook'],
};
const LINK_PAGE_HELP = 'https://www.facebook.com/business/help/connect-instagram-to-page';
const METHOD_HELP = [
  ['Finding your Instagram account type', 'https://help.instagram.com/138925576505882'],
  ['Converting your Instagram account to a Professional account', 'https://help.instagram.com/502981923235522'],
] as const;
const FEATURE_LIST = [
  ['Automatic posting', "You schedule and we'll post"],
  ['Sent post metrics', 'View past post performance'],
  ['Music on reels', "Add a track from Instagram's library"],
] as const;
const FACEBOOK_REQUIREMENTS = [
  ['Business or Creator', 'Instagram, not a Personal Instagram profile.'],
  ['Linked to a Facebook page,', 'not a Facebook profile. Need to link Instagram to Facebook on Meta?'],
  ['Logged in as Facebook Page admin', 'with “full control”.'],
  ['All permissions selected for all Pages and Instagram accounts', "when connecting, even ones you won't connect to Plunk."],
] as const;
const REASONS = [
  'Reach an audience of more than a billion people every month.',
  'About 130 million people tap on shopping posts every month.',
  'Share feed posts, Reels and Stories from one place.',
];

export function InstagramHelp({label = 'Help', links, note}: {
  label?: string;
  links: readonly (readonly [string, string])[];
  note?: string;
}) {
  const {t} = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm">{t(label)} <ChevronDown className="size-4" aria-hidden /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top">
        {links.map(([text, href]) => (
          <DropdownMenuItem key={text} asChild>
            <a href={href} target="_blank" rel="noopener noreferrer">{t(text)} <ExternalLink className="size-3.5" aria-hidden /></a>
          </DropdownMenuItem>
        ))}
        {note && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="max-w-60 whitespace-normal text-xs font-normal text-neutral-500">
              {t(note)}
            </DropdownMenuLabel>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FacebookRequirements() {
  const {t} = useTranslation();
  return (
    <ul className="space-y-2">
      {FACEBOOK_REQUIREMENTS.map(([lead, rest], index) => (
        <li key={lead} className="flex items-start gap-2">
          <Check className="mt-0.5 size-4 shrink-0 text-green-600" aria-hidden />
          <span>
            <strong className="font-medium">{t(lead)}</strong> {t(rest)}
            {index === 1 && (
              <> <a href={LINK_PAGE_HELP} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                {t('Learn how.')} <ExternalLink className="size-3" aria-hidden />
              </a></>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function MethodCard({method, disabled, onConnect}: {
  method: InstagramLoginMethod; disabled: boolean; onConnect: () => void;
}) {
  const {t} = useTranslation();
  const facebook = method === 'UNIFIED';
  const [expanded, setExpanded] = useState(true);
  const requirementsId = `instagram-requirements-${method}`;
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-neutral-200 p-5">
      <header className="space-y-2">
        <div className="flex items-center gap-1.5 text-neutral-800" aria-hidden>
          <Instagram className="size-6" />
          {facebook && <>+ <Facebook className="size-6" /></>}
        </div>
        <h3 className="text-lg leading-snug">
          <strong className="font-semibold">{t('Professional')}</strong>{' '}
          {t(facebook ? '(linked to a Facebook Page)' : '(Business & Creator)')}
        </h3>
        <Badge variant="neutral"><RefreshCw className="mr-1 size-3" aria-hidden />{t('Automatic posting')}</Badge>
      </header>
      <ul className="flex-1 space-y-2 text-sm">
        {FEATURE_LIST.slice(0, facebook ? 3 : 2).map(([title, description]) => (
          <li key={title} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-green-600" aria-hidden />
            <span><strong className="font-medium">{t(title)}</strong> - {t(description)}</span>
          </li>
        ))}
      </ul>
      <Button className="w-full" disabled={disabled} onClick={onConnect}>
        {t(facebook ? 'Connect through Facebook' : 'Connect to Instagram')}
      </Button>
      <div className="border-t border-neutral-200 pt-3">
        <button type="button" aria-expanded={expanded} aria-controls={requirementsId}
          onClick={() => setExpanded(value => !value)} className="flex w-full items-center gap-2 rounded text-left text-sm font-medium">
          <Info className="size-4" aria-hidden /> {t('Requirements')}
          <ChevronDown className={`ml-auto size-4 ${expanded ? 'rotate-180' : ''}`} aria-hidden />
        </button>
        <div id={requirementsId} hidden={!expanded} className="pt-3 text-xs">
          {facebook ? <FacebookRequirements /> : (
            <p className="flex items-start gap-2">
              <Check className="size-4 shrink-0 text-green-600" aria-hidden />
              {t('Instagram will prompt you to easily convert to a professional account if needed.')}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function OAuthNetworkDetails({network, available, error, pending, onConnect}: {
  network: OAuthNetwork; available: ReadonlySet<string>; error?: string; pending: boolean; onConnect?: () => void;
}) {
  const {t} = useTranslation();
  const copy = OAUTH_NETWORKS[network];
  const siblings = WORKS_WELL_WITH[network].filter(name => available.has(name));
  return (
    <>
      <DialogHeader className="px-8 text-center">
        <DialogTitle>{copy.name}</DialogTitle>
        <DialogDescription id="instagram-connect-description">{t(copy.subtitle)}</DialogDescription>
      </DialogHeader>
      <div className="mx-auto w-full max-w-xl space-y-5 text-sm">
        <h3 className="font-semibold">{t(copy.why)}</h3>
        <ul className="space-y-2">{copy.reasons.map(reason => (
          <li key={reason} className="flex gap-2"><Check className="size-4 shrink-0" aria-hidden />{t(reason)}</li>
        ))}</ul>
        <figure className="rounded-lg bg-neutral-100 p-4">
          <blockquote>{t(copy.tip)}</blockquote>
          <figcaption className="mt-2 font-medium">{t('Paulo from TryPost.it')}</figcaption>
        </figure>
        <div className="grid gap-4 sm:grid-cols-2">
          <section>
            <h3 className="mb-2 font-semibold">{t('Supported features')}</h3>
            <ul className="flex flex-wrap gap-1">{copy.features.map(feature => (
              <li key={feature}><Badge variant="neutral">{t(feature)}</Badge></li>
            ))}</ul>
          </section>
          {siblings.length > 0 && (
            <section>
              <h3 className="mb-2 font-semibold">{t('{network} works well with', {network: copy.name})}</h3>
              <ul className="flex flex-wrap gap-1">{siblings.map(name => <li key={name}><Badge variant="neutral">{name}</Badge></li>)}</ul>
            </section>
          )}
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{t(error)}</p>}
      <footer className="flex justify-between border-t border-neutral-200 pt-3">
        <InstagramHelp links={copy.help} />
        <Button disabled={pending} onClick={onConnect}>{t(copy.connect)}</Button>
      </footer>
    </>
  );
}

export function InstagramConnectDialog({methods, linking, pending, error, onClose, onConnect, onFacebook, onThreads, onTikTok, onYouTube, onPinterest, telegram, telegramEnabled = true, telegramReconnectId, facebookEnabled = true, threadsEnabled = true, tiktokEnabled = true, youtubeEnabled = true, pinterestEnabled = true}: {
  methods: readonly InstagramLoginMethod[];
  onFacebook?: () => void;
  onThreads?: () => void;
  onTikTok?: () => void;
  onYouTube?: () => void;
  onPinterest?: () => void;
  /** Starts, follows and finishes a Telegram connect; without it the network is not offered. */
  telegram?: {
    onStart: (reconnectId?: string) => Promise<TelegramConnectStart>;
    onStatus: (nonce: string) => Promise<TelegramConnectStatus>;
    onConnected: (result: {accountId: string; created: boolean}) => void;
  };
  telegramEnabled?: boolean;
  /** Opens straight on the Telegram step, to reconnect this card. */
  telegramReconnectId?: string;
  facebookEnabled?: boolean;
  threadsEnabled?: boolean;
  tiktokEnabled?: boolean;
  youtubeEnabled?: boolean;
  pinterestEnabled?: boolean;
  linking: boolean;
  pending: boolean;
  error?: string;
  onClose: () => void;
  onConnect: (method: InstagramLoginMethod) => void;
}) {
  const {t} = useTranslation();
  const [step, setStep] = useState<'grid' | 'details' | 'methods' | 'telegram-connect' | OAuthNetwork>(telegramReconnectId ? 'telegram-connect' : linking ? 'methods' : 'grid');
  const [confirmExit, setConfirmExit] = useState<'close' | 'back' | null>(null);
  const platformTitle = t('Business, Creator or Personal');
  const OAUTH_CARDS = [
    {id: 'pinterest', enabled: pinterestEnabled, connect: onPinterest},
    {id: 'telegram', enabled: telegramEnabled && !!telegram, connect: () => setStep('telegram-connect')},
    {id: 'threads', enabled: threadsEnabled, connect: onThreads},
    {id: 'tiktok', enabled: tiktokEnabled, connect: onTikTok},
    {id: 'youtube', enabled: youtubeEnabled, connect: onYouTube},
  ] as const;
  const available = new Set([
    ...(methods.length > 0 ? ['Instagram'] : []), ...(facebookEnabled && onFacebook ? ['Facebook'] : []),
    ...OAUTH_CARDS.filter(card => card.enabled && card.connect).map(card => OAUTH_NETWORKS[card.id].name),
  ]);
  const requestClose = () => {
    if (pending) return;
    if (step === 'methods' || step === 'telegram-connect') setConfirmExit('close');
    else onClose();
  };
  return (
    <Dialog open onOpenChange={open => !open && requestClose()}>
      <DialogContent className="w-[calc(100%-1.5rem)] rounded-xl sm:max-w-3xl"
        aria-describedby={step === 'grid' ? undefined : 'instagram-connect-description'}>
        {step !== 'grid' && !linking && !telegramReconnectId && (
          <Button aria-label={t('Back')} variant="ghost" size="sm" onClick={() => step === 'telegram-connect' ? setConfirmExit('back') : setStep('grid')} className="absolute left-4 top-4">
            <ArrowLeft className="size-4" />
          </Button>
        )}
        {step === 'grid' ? (
          <>
            <DialogHeader className="px-8 text-center"><DialogTitle>{t('Connect a new channel')}</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-3 sm:gap-4" data-testid="channel-platform-grid">
            {facebookEnabled && onFacebook && (
              <button type="button" disabled={pending} onClick={onFacebook} className="flex w-full flex-col items-center gap-2 rounded-lg border border-neutral-200 px-6 py-7 hover:bg-neutral-50">
                <Facebook className="size-7" aria-hidden /><span className="font-medium">Facebook</span><span className="text-sm text-neutral-600">{t('Page')}</span>
              </button>
            )}
            {methods.length > 0 && (
              <div className="relative w-full">
                <button type="button" onClick={() => setStep('methods')}
                  className="flex w-full flex-col items-center gap-2 rounded-lg border border-neutral-200 px-6 py-7 hover:bg-neutral-50">
                  <Instagram className="size-7" aria-hidden />
                  <span className="font-medium">Instagram</span>
                  <span className="text-sm text-neutral-600">{platformTitle}</span>
                </button>
                <button type="button" aria-label={t('More details about Instagram')} title={t('More details about Instagram')}
                  onClick={() => setStep('details')} className="absolute left-2 top-2 rounded p-1.5 text-neutral-600 hover:bg-neutral-100">
                  <Info className="size-4" aria-hidden />
                </button>
              </div>
            )}
            {OAUTH_CARDS.map(({id, enabled, connect}) => {
              if (!enabled || !connect) return null;
              const {Icon, name, subtitle, detailsLabel} = OAUTH_NETWORKS[id];
              return (
                <div key={id} className="relative w-full">
                  <button type="button" disabled={pending} onClick={connect}
                    className="flex w-full flex-col items-center gap-2 rounded-lg border border-neutral-200 px-6 py-7 hover:bg-neutral-50">
                    <Icon className="size-7" aria-hidden />
                    <span className="font-medium">{name}</span>
                    <span className="text-sm text-neutral-600">{t(subtitle)}</span>
                  </button>
                  <button type="button" aria-label={t(detailsLabel)} title={t(detailsLabel)}
                    onClick={() => setStep(id)} className="absolute left-2 top-2 rounded p-1.5 text-neutral-600 hover:bg-neutral-100">
                    <Info className="size-4" aria-hidden />
                  </button>
                </div>
              );
            })}
            </div>
          </>
        ) : step === 'telegram-connect' && telegram ? (
          <TelegramConnectStep reconnectId={telegramReconnectId} onStart={telegram.onStart} onStatus={telegram.onStatus} onConnected={telegram.onConnected} />
        ) : step !== 'details' && step !== 'methods' && step !== 'telegram-connect' ? (
          <OAuthNetworkDetails network={step} available={available} error={error} pending={pending}
            onConnect={{pinterest: onPinterest, telegram: () => setStep('telegram-connect'), threads: onThreads, tiktok: onTikTok, youtube: onYouTube}[step]} />
        ) : step === 'details' ? (
          <>
            <DialogHeader className="px-8 text-center">
              <DialogTitle>Instagram</DialogTitle>
              <DialogDescription id="instagram-connect-description">{platformTitle}</DialogDescription>
            </DialogHeader>
            <div className="mx-auto w-full max-w-xl space-y-5 text-sm">
              <h3 className="font-semibold">{t('Why Instagram')}</h3>
              <ul className="space-y-2">{REASONS.map(reason => (
                <li key={reason} className="flex gap-2"><Check className="size-4 shrink-0" aria-hidden />{t(reason)}</li>
              ))}</ul>
              <figure className="rounded-lg bg-neutral-100 p-4">
                <blockquote>{t('Instagram users spend about 53 minutes a day in the app. That is plenty of time to reach them, especially with a steady mix of Reels and Stories.')}</blockquote>
                <figcaption className="mt-2 font-medium">{t('Paulo from TryPost.it')}</figcaption>
              </figure>
              <h3 className="font-semibold">{t('Supported features')}</h3>
              <ul className="flex flex-wrap gap-1">{['Images', 'Videos', 'Post', 'Reel', 'Story', 'Analytics'].map(feature => (
                <li key={feature}><Badge variant="neutral">{t(feature)}</Badge></li>
              ))}</ul>
            </div>
            <footer className="flex justify-between border-t border-neutral-200 pt-3">
              <InstagramHelp links={[['Connecting your Instagram account', INSTAGRAM_GUIDE], ['Instagram media requirements', MEDIA_GUIDE]]} />
              <Button onClick={() => setStep('methods')}>{t('Connect Instagram')}</Button>
            </footer>
          </>
        ) : linking ? (
          <>
            <DialogHeader className="px-8 text-center">
              <DialogTitle>{t('Connect Instagram through Facebook')}</DialogTitle>
              <DialogDescription id="instagram-connect-description">{t("Here's what you need to know 👇")}</DialogDescription>
            </DialogHeader>
            <section className="mx-auto w-full max-w-lg space-y-4 rounded-xl border border-neutral-200 p-5 text-sm">
              <h3 className="flex items-center gap-2 font-semibold">
                <span className="flex items-center gap-1" aria-hidden><Instagram className="size-4" /> + <Facebook className="size-4" /></span>
                {t('Requirements')}
              </h3>
              <FacebookRequirements />
              <p className="border-t border-neutral-200 pt-3 text-xs text-neutral-600">
                {t("The connection won't work if any of these requirements aren't met.")}
              </p>
            </section>
            {error && <p role="alert" className="text-sm text-red-600">{t(error)}</p>}
            <footer className="flex items-center justify-between border-t border-neutral-200 pt-3">
              <InstagramHelp links={METHOD_HELP} />
              <Button onClick={() => onConnect('UNIFIED')} disabled={pending}>{t('Connect through Facebook')}</Button>
            </footer>
          </>
        ) : (
          <>
            <DialogHeader className="px-8 text-center">
              <DialogTitle>{t('How would you like to connect your Instagram account?')}</DialogTitle>
              <DialogDescription id="instagram-connect-description">
                {t('Features depend on the type of Instagram account you have and the connection you choose.')}
              </DialogDescription>
            </DialogHeader>
            <div className={`grid gap-3 ${methods.length > 1 ? 'sm:grid-cols-2' : 'mx-auto max-w-md'}`}>
              {methods.map(method => <MethodCard key={method} method={method} disabled={pending} onConnect={() => onConnect(method)} />)}
            </div>
            {error && <p role="alert" className="text-sm text-red-600">{t(error)}</p>}
            <footer className="border-t border-neutral-200 pt-3"><InstagramHelp links={METHOD_HELP} /></footer>
          </>
        )}
        <ConfirmDialog open={confirmExit !== null} onOpenChange={open => !open && setConfirmExit(null)}
          onConfirm={() => { const next = confirmExit; setConfirmExit(null); if (next === 'back') setStep('grid'); else onClose(); }}
          variant="destructive" icon={step === 'telegram-connect' ? Send : Instagram}
          title={t(step === 'telegram-connect' ? 'Telegram Connection in Progress' : 'Instagram Connection in Progress')}
          description={t(step === 'telegram-connect' ? 'Telegram is not fully connected yet. If you exit now, you will lose all progress.' : 'Instagram is not fully connected yet. If you exit now, you will lose all progress.')}
          cancelText={t('Continue Connection')} confirmText={t('Exit Channel Connection')} />
      </DialogContent>
    </Dialog>
  );
}
