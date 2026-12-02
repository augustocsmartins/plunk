import type {SocialNetwork} from '@plunk/shared';
import type {ComponentType} from 'react';

import {resolvedDestination} from '../../../../lib/composer/composition';
import type {ComposerAccount, MediaItem} from '../../../../lib/composer/types';
import {useTranslation} from '../../../../lib/i18n';
import {NETWORK_LABELS} from '../ComposerAccountOptions';
import type {ComposerSlotContext} from '../PostComposerDialog';
import {FacebookPreview} from './FacebookPreview';
import {InstagramPreview} from './InstagramPreview';
import {PinterestPreview} from './PinterestPreview';
import {TelegramPreview} from './TelegramPreview';
import {ThreadsPreview} from './ThreadsPreview';
import {TikTokPreview} from './TikTokPreview';
import {YouTubePreview} from './YouTubePreview';
import type {PreviewProps} from './PreviewParts';

/** The preview registry: a network's chrome is registered once, like its settings; stage 5 adds its networks the same way. */
const previews = new Map<SocialNetwork, ComponentType<PreviewProps>>();
export const registerNetworkPreview = (network: SocialNetwork, component: ComponentType<PreviewProps>): void => void previews.set(network, component);

// One row per network; a network block of stage 5 fills in its own file and never touches this list.
registerNetworkPreview('INSTAGRAM', InstagramPreview);
registerNetworkPreview('FACEBOOK', FacebookPreview);
registerNetworkPreview('THREADS', ThreadsPreview);
registerNetworkPreview('TIKTOK', TikTokPreview);
registerNetworkPreview('YOUTUBE', YouTubePreview);
registerNetworkPreview('PINTEREST', PinterestPreview);
registerNetworkPreview('TELEGRAM', TelegramPreview);

/** The preview registered for a network, or null. */
export const previewFor = (network: SocialNetwork): ComponentType<PreviewProps> | null => previews.get(network) ?? null;

/** One labelled card per selected network (TryPost `PlatformPreview`), or the card of the one network being edited. */
export function ComposerPreviews({state, accounts, previewAccountId}: ComposerSlotContext & {previewAccountId: string | null}) {
  const {t} = useTranslation();
  const selected = state.selectedAccountIds.map(id => accounts.find(account => account.id === id)).filter((account): account is ComposerAccount => Boolean(account));
  const shown = previewAccountId ? selected.filter(account => account.id === previewAccountId) : selected.slice(0, 1);
  if (shown.length === 0) return <p className="text-sm text-neutral-500" data-testid="composer-empty-preview">{t('Your post preview will appear here.')}</p>;
  return (
    <>
      {shown.map(account => {
        const destination = resolvedDestination(state, account);
        const Chrome = previews.get(account.platform);
        const media: MediaItem[] = destination.media;
        if (!destination.content.trim() && media.length === 0) return <p key={account.id} className="text-sm text-neutral-500" data-testid="composer-empty-preview">{t('Your post preview will appear here.')}</p>;
        return (
          <div key={account.id} className="overflow-hidden rounded-xl border bg-white" data-testid={`composer-preview-${account.id}`} aria-label={NETWORK_LABELS[account.platform]}>
            {Chrome ? <Chrome socialAccount={account} content={destination.content} media={media} contentType={destination.content_type} meta={destination.meta} /> : <div className="whitespace-pre-wrap p-4 text-sm" data-testid="composer-preview-card">{destination.content}</div>}
          </div>
        );
      })}
    </>
  );
}
