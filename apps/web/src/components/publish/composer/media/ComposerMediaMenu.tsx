import {cardMedia} from '../../../../lib/mediaSources/cardRegistry';
import {useMediaSources} from '../../../../lib/mediaSources/useMediaSources';
import {useConfig} from '../../../../lib/hooks/useConfig';
import {useTranslation} from '../../../../lib/i18n';
import type {ComposerSlotContext} from '../PostComposerDialog';
import {MediaSourceMenu} from './MediaSourceMenu';

/** The toolbar's media button of one card: its upload and imports go to that card's tray (`CardMedia` registers it under the card's key). */
export function ComposerMediaMenu({context}: {context: ComposerSlotContext}) {
  const {locale} = useTranslation();
  const {data: config} = useConfig();
  const key = context.group?.key ?? 'base';
  const prefix = context.group ? `composer-${context.group.anchor.id}` : 'composer-base';
  const sources = useMediaSources(context.workspaceId);
  if (!context.workspaceId) return null;
  return (
    <MediaSourceMenu
      testIdPrefix={prefix}
      workspaceId={context.workspaceId}
      sources={sources}
      heic={config?.features?.storage?.heic ?? false}
      disabled={context.disabled}
      locale={locale}
      onUpload={() => cardMedia(key)?.pickFiles()}
      onImportStarted={started => void cardMedia(key)?.track(started)}
    />
  );
}
