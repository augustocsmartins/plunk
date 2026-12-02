import type {SocialNetwork} from '@plunk/shared';
import {type ComponentType, createElement} from 'react';

import type {ComposerIssue} from '../../../../lib/composer/validation';
import type {ComposerAccount, MediaItem} from '../../../../lib/composer/types';

/** What every network's option panel receives (TryPost `ComposerNetworkSettings`'s props). */
export interface NetworkSettingsProps {
  workspaceId?: string;
  userId?: string;
  account: ComposerAccount;
  /** Every channel of the card (one network's channels share a card); `account` is the first. */
  accounts?: ComposerAccount[];
  contentType: string;
  /** The media of the card (TikTok reads the video's length against what its creator may post). */
  media?: MediaItem[];
  /** The text of the card (HTML as the editor keeps it); YouTube's title follows its first line. */
  content?: string;
  meta: Record<string, unknown>;
  /** The rule violations of this card's channel; `meta.<key>` fields are shown under their row. */
  issues: ComposerIssue[];
  disabled?: boolean;
  onMeta: (meta: Record<string, unknown>) => void;
  /** Switches the post type of the card (removing a poll goes back to the plain post). */
  onContentType?: (contentType: string) => void;
  /** Music needs the account connected through Facebook: save the post as a draft and open that connection. */
  onLinkFacebook?: () => void;
  /** Whoever manages channels gets a reconnect action on a permission warning; anyone else is told to ask. */
  canManageAccounts?: boolean;
  onReconnect?: () => void;
}

/**
 * The network settings registry: a network's option panel is registered once and the composer asks for it by network, so a stage 5
 * network plugs in with `registerNetworkSettings('THREADS', ThreadsSettings)` and no `if (platform)` in the composer.
 */
const registry = new Map<SocialNetwork, ComponentType<NetworkSettingsProps>>();

export function registerNetworkSettings(network: SocialNetwork, component: ComponentType<NetworkSettingsProps>): void {
  registry.set(network, component);
}

/** The registered panel of the account's network, rendered where it is asked for (a module-level component, so none is created while rendering). */
export function NetworkSettingsPanel(props: NetworkSettingsProps) {
  const Panel = registry.get(props.account.platform);
  return Panel ? createElement(Panel, props) : null;
}

export const networkSettingsFor = (network: SocialNetwork): ComponentType<NetworkSettingsProps> | null => registry.get(network) ?? null;

/** The message of the first violation of a meta key (`meta.collaborators`, `meta.collaborators.1`), if any. */
export const metaIssue = (issues: ComposerIssue[], key: string): string | null => issues.find(issue => issue.field === `meta.${key}` || issue.field.startsWith(`meta.${key}.`))?.message ?? null;
