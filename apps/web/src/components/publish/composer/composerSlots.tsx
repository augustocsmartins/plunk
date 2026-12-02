import type {FetchLinkCard} from '../../../lib/composer/linkCard';
import {ComposerTemplatesPanel} from './ComposerTemplatesPanel';
import {ComposerNetworkSettings} from './network-settings/ComposerNetworkSettings';
import {NETWORK_LABELS} from './ComposerAccountOptions';
import {WritingAssistant} from './WritingAssistant';
import {addFilesToTray, CardMedia} from './media/CardMedia';
import {ComposerMediaMenu} from './media/ComposerMediaMenu';
import {ComposerPreviews} from './previews/ComposerPreviews';
import type {ComposerSlots} from './PostComposerDialog';

/**
 * The slots of the composer shell that stage 4 fills (D4 and D5): each card's media tray with its editor, lightbox and link card; a
 * network's options (registered by network, so stage 5 networks plug in without touching the composer); and the network previews.
 * The templates and writing assistant panels (D6) hand their text to the card that is open (or the shared step).
 */
export function composerSlots(options: {fetchLinkCard?: FetchLinkCard} = {}): ComposerSlots {
  return {
    mediaTray: context => <CardMedia context={context} fetchLinkCard={options.fetchLinkCard} />,
    mediaMenu: context => <ComposerMediaMenu context={context} />,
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
          media={context.destination.media}
          content={context.destination.content ?? context.state.content}
          meta={context.destination.meta}
          issues={context.issues}
          disabled={context.disabled}
          canManageAccounts={context.canManageAccounts}
          onMeta={context.setMeta}
          onContentType={context.setContentType}
          onLinkFacebook={() => context.linkFacebook(anchor)}
          onReconnect={() => context.linkFacebook(anchor)}
        />
      );
    },
    templatesPanel: context => (context.workspaceId ? <ComposerTemplatesPanel workspaceId={context.workspaceId} onSelect={context.insert} /> : null),
    assistantPanel: context => {
      const anchor = context.group?.anchor;
      const limit = anchor?.max_content_length ?? null;
      return context.workspaceId ? (
        <div data-testid="composer-assistant-panel">
          <WritingAssistant
            key={anchor?.id ?? 'shared'}
            workspaceId={context.workspaceId}
            content={context.destination?.content ?? context.state.content}
            channel={anchor ? {accountId: anchor.id, platform: anchor.platform, contentType: context.destination?.content_type ?? null, label: NETWORK_LABELS[anchor.platform], limit} : null}
            onInsert={context.insert}
            onReplace={context.replace}
          />
        </div>
      ) : null;
    },
    pasteFiles: (context, files) => addFilesToTray(context.group?.key ?? 'base', files),
    preview: context => <ComposerPreviews {...context} />,
  };
}
