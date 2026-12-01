export type SocialPlatform = 'INSTAGRAM' | 'FACEBOOK' | 'THREADS' | 'TIKTOK' | 'YOUTUBE' | 'PINTEREST' | 'TELEGRAM';

export type InstagramLoginMethod = 'INSTAGRAM' | 'UNIFIED';

export interface InstagramConnectionIdentity {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  locked: boolean;
}

export interface InstagramConnectionOffer {
  method: InstagramLoginMethod;
  accountId: string | null;
  identities: InstagramConnectionIdentity[];
}


export type SocialChannelStatus = 'CONNECTED' | 'TOKEN_EXPIRED' | 'DISCONNECTED';

export type InstagramAutomationMode = 'OFF' | 'SHADOW' | 'ACTIVE';

export interface InstagramAutomationState {
  mode: InstagramAutomationMode;
  available: boolean;
  draining: boolean;
  activatedAt: string | null;
}

export interface SocialChannelCapabilities {
  refresh: boolean;
  webhooks: boolean;
  publish: boolean;
  insights: boolean;
}

export interface SocialChannelDto {
  id: string;
  platform: SocialPlatform;
  platformUserId: string;
  metaLogin?: InstagramLoginMethod;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  status: SocialChannelStatus;
  connectedAt: string | null;
  tokenExpiresAt: string | null;
  lastVerifiedAt: string | null;
  webhookSubscribed: boolean;
  capabilities: SocialChannelCapabilities;
  automation: InstagramAutomationState;
}

/** `data` of POST /workspaces/:workspaceId/social-channels/instagram/connect (body `{}` or `{accountId}`). */
export interface SocialChannelConnectResponse {
  url: string;
}

/** Value of the `socialResult` query parameter on the dashboard redirect after the Instagram callback. */
export type SocialChannelResult = 'connected' | 'cancelled' | 'error';

export const INSTAGRAM_WEBHOOK_FIELDS = ['comments', 'messages', 'messaging_postbacks', 'messaging_seen'] as const;
export const INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION = 2;

export type InstagramFollowStatus = boolean | 'unknown';

export interface InstagramWorkflowMediaPage {
  data: Array<{id: string; caption?: string | null; timestamp?: string | null}>;
  nextCursor: string | null;
}

export interface InstagramInboxContact {
  id: string;
  username: string | null;
}

export interface InstagramInboxConversation {
  id: string;
  detailsUnavailable: boolean;
  contact: InstagramInboxContact | null;
  updatedTime: string | null;
  lastMessage: {text: string; fromMe: boolean; createdTime: string | null} | null;
}

export interface InstagramInboxPage {
  account: {id: string; username: string | null; instagramId: string};
  conversations: InstagramInboxConversation[];
  nextCursor: string | null;
}

export interface InstagramInboxMessage {
  id: string;
  text: string;
  fromMe: boolean;
  fromUsername: string | null;
  createdTime: string | null;
}

export interface InstagramInboxSend {
  id: string;
  status: 'SCHEDULED' | 'RESERVED' | 'SENT' | 'FAILED' | 'UNCERTAIN' | 'CANCELLED';
  reason: string | null;
  providerMessageId: string | null;
  createdAt: string;
}

export interface InstagramInboxThread {
  id: string;
  contact: InstagramInboxContact;
  messages: InstagramInboxMessage[];
  sendsToReview: InstagramInboxSend[];
  windowOpen: boolean;
}

/** A Pinterest board of a connected profile. */
export interface PinterestBoard {
  id: string;
  name: string;
  coverUrl: string | null;
}

export interface PinterestBoards {
  boards: PinterestBoard[];
  /** True when Pinterest's pagination ended early, so the list may be missing boards. */
  truncated: boolean;
}

/** What finishing a Pinterest connection reports: the card it landed on and whether it is new. */
export interface PinterestConnectionResult {
  accountId: string;
  created: boolean;
}

/** The command a Telegram connect issues: post `/connect <code>` in the channel or group, then wait on the nonce. */
export interface TelegramConnectStart {
  code: string;
  nonce: string;
  botUsername: string | null;
  botUrl: string | null;
  expiresAt: string;
}

export type TelegramConnectFailure = 'wrong_chat' | 'busy' | 'forbidden' | 'error';

/** Where a Telegram connect attempt stands for the dialog waiting on its nonce. */
export type TelegramConnectStatus =
  | {status: 'waiting'}
  | {status: 'connected'; accountId: string; created: boolean}
  | {status: 'failed'; reason: TelegramConnectFailure};
