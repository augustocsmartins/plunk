import type {SocialChannelCapabilities, SocialChannelDto, SocialPlatform} from '@plunk/types';

export interface SocialIdentity {
  platformUserId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  meta: Record<string, string>;
}

export interface SocialTokens {
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date | null;
}

export type SocialConnection = SocialIdentity & SocialTokens & {scopes: string[]};

export interface SocialAdapter {
  readonly platform: SocialPlatform;
  readonly supportsTokenRefresh?: boolean;
  readonly capabilityScopes?: {
    publish?: string;
    insights?: string;
  };
  getAuthorizationUrl(state: string): string;
  completeConnection(code: string): Promise<SocialConnection>;
  refreshToken?(accessToken: string, refreshToken?: string | null): Promise<SocialTokens>;
  verifyConnection(accessToken: string): Promise<SocialIdentity>;
  subscribeWebhooks?(platformUserId: string, accessToken: string): Promise<void>;
}

export function getSocialCapabilities(adapter: SocialAdapter, scopes: readonly string[]): SocialChannelCapabilities {
  const {publish, insights} = adapter.capabilityScopes ?? {};
  return {
    refresh: adapter.supportsTokenRefresh !== false && typeof adapter.refreshToken === 'function',
    webhooks: typeof adapter.subscribeWebhooks === 'function',
    publish: publish !== undefined && scopes.includes(publish),
    insights: insights !== undefined && scopes.includes(insights),
  };
}

type SocialChannelIdentityDto = Omit<SocialChannelDto, 'automation' | 'timezone' | 'postingGoal' | 'postingSchedule' | 'position' | 'missingPermissions'>;

type SocialChannelRecord = Omit<
  SocialChannelIdentityDto,
  'capabilities' | 'connectedAt' | 'tokenExpiresAt' | 'lastVerifiedAt'
> & {
  connectedAt: Date | null;
  tokenExpiresAt: Date | null;
  lastVerifiedAt: Date | null;
  scopes: readonly string[];
};

export function toSocialChannelDto(account: SocialChannelRecord, adapter: SocialAdapter): SocialChannelIdentityDto {
  return {
    id: account.id,
    platform: account.platform,
    platformUserId: account.platformUserId,
    username: account.username,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    status: account.status,
    connectedAt: account.connectedAt?.toISOString() ?? null,
    tokenExpiresAt: account.tokenExpiresAt?.toISOString() ?? null,
    lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
    webhookSubscribed: account.webhookSubscribed,
    capabilities: getSocialCapabilities(adapter, account.scopes),
  };
}
