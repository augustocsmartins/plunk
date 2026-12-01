import type {FetchLinkCard} from '../../../lib/composer/linkCard';
import {ComposerNetworkSettings} from './network-settings/ComposerNetworkSettings';
import {addFilesToTray, CardMedia} from './media/CardMedia';
import {ComposerPreviews} from './previews/ComposerPreviews';
import type {ComposerSlots} from './PostComposerDialog';

/**
 * The slots of the composer shell that stage 4 fills (D4 and D5): each card's media tray with its editor, lightbox and link card; a
 * network's options (registered by network, so stage 5 networks plug in without touching the composer); and the network previews.
 * The writing assistant and templates panels (D6) are added by their own tasks.
 */
export function composerSlots(options: {fetchLinkCard?: FetchLinkCard} = {}): ComposerSlots {
  return {
    mediaTray: context => <CardMedia context={context} fetchLinkCard={options.fetchLinkCard} />,
    networkSettings: context => {
      if (!context.destination) return null;
      const anchor = context.group.anchor;
      return (
        <ComposerNetworkSettings
          workspaceId={context.workspaceId}
          userId={context.userId}
          account={anchor}
          accounts={context.group.accounts}
          contentType={context.destination.content_type}
          meta={context.destination.meta}
          issues={context.issues}
          disabled={context.disabled}
          canManageAccounts={context.canManageAccounts}
          onMeta={context.setMeta}
          onLinkFacebook={() => context.linkFacebook(anchor)}
          onReconnect={() => context.linkFacebook(anchor)}
        />
      );
    },
    pasteFiles: (context, files) => addFilesToTray(context.group?.key ?? 'base', files),
    preview: context => <ComposerPreviews {...context} />,
  };
}
