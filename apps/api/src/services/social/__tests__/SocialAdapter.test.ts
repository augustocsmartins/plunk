import {describe, expect, it, vi} from 'vitest';

import type {SocialAdapter} from '../SocialAdapter.js';
import {getSocialCapabilities, toSocialChannelDto} from '../SocialAdapter.js';

const adapter: SocialAdapter = {
  platform: 'INSTAGRAM',
  getAuthorizationUrl: vi.fn(),
  completeConnection: vi.fn(),
  verifyConnection: vi.fn(),
  capabilityScopes: {publish: 'publish_scope', insights: 'insights_scope'},
};

describe('social channel contract', () => {
  it('derives renewal and webhook capabilities independently and uses granted scopes', () => {
    expect(getSocialCapabilities(adapter, [])).toEqual({
      refresh: false,
      webhooks: false,
      publish: false,
      insights: false,
    });
    expect(getSocialCapabilities({...adapter, refreshToken: vi.fn()}, ['publish_scope'])).toEqual({
      refresh: true,
      webhooks: false,
      publish: true,
      insights: false,
    });
    expect(getSocialCapabilities({...adapter, subscribeWebhooks: vi.fn()}, ['insights_scope'])).toEqual({
      refresh: false,
      webhooks: true,
      publish: false,
      insights: true,
    });
  });

  it('selects public fields and keeps external IDs as strings', () => {
    const connectedAt = new Date('2026-11-28T15:00:00Z');
    const account = {
      id: 'account-id',
      workspaceId: 'workspace-id',
      platform: 'INSTAGRAM',
      platformUserId: '17841400000001234',
      username: 'example',
      displayName: 'Example',
      avatarUrl: null,
      status: 'CONNECTED',
      connectedAt,
      tokenExpiresAt: null,
      lastVerifiedAt: null,
      webhookSubscribed: false,
      scopes: ['publish_scope'],
      accessToken: 'private-access-token',
      refreshToken: 'private-refresh-token',
      meta: {appScopedId: 'private-app-id'},
      errorMessage: 'internal-provider-error',
    } as const;

    expect(toSocialChannelDto(account, adapter)).toEqual({
      id: account.id,
      platform: 'INSTAGRAM',
      platformUserId: account.platformUserId,
      username: 'example',
      displayName: 'Example',
      avatarUrl: null,
      status: 'CONNECTED',
      connectedAt: connectedAt.toISOString(),
      tokenExpiresAt: null,
      lastVerifiedAt: null,
      webhookSubscribed: false,
      capabilities: {refresh: false, webhooks: false, publish: true, insights: false},
    });
  });
});
