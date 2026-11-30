export type SocialPlatform = 'INSTAGRAM';

export type SocialChannelStatus = 'CONNECTED' | 'TOKEN_EXPIRED' | 'DISCONNECTED';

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
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  status: SocialChannelStatus;
  connectedAt: string | null;
  tokenExpiresAt: string | null;
  lastVerifiedAt: string | null;
  webhookSubscribed: boolean;
  capabilities: SocialChannelCapabilities;
}

/** `data` of POST /workspaces/:workspaceId/social-channels/instagram/connect (body `{}` or `{accountId}`). */
export interface SocialChannelConnectResponse {
  url: string;
}

/** Value of the `socialResult` query parameter on the dashboard redirect after the Instagram callback. */
export type SocialChannelResult = 'connected' | 'cancelled' | 'error';
