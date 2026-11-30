import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  TIKTOK_DEFAULT_SCOPES,
  TIKTOK_FEATURE_SCOPES,
  TikTokAdapter,
  tiktokMissingFeatures,
  tiktokRequestedScopes,
} from '../TikTokAdapter.js';
import {tiktokConfig} from '../TikTokConnection.js';

describe('TikTok configuration', () => {
  beforeEach(() => {
    vi.stubEnv('TIKTOK_ENABLED', '');
    vi.stubEnv('TIKTOK_CLIENT_ID', 'awclient123');
    vi.stubEnv('TIKTOK_CLIENT_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com/api');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('TIKTOK_SCOPES', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is enabled by default and derives the callback and dashboard URLs', () => {
    expect(tiktokConfig()).toMatchObject({
      clientId: 'awclient123', clientSecret: 'secret', redirectUri: 'https://api.example.com/tiktok/callback',
      dashboardUrl: 'https://app.example.com/settings?tab=social', scopes: [],
    });
  });

  it.each([
    ['TIKTOK_ENABLED', 'false'], ['TIKTOK_CLIENT_ID', ''], ['TIKTOK_CLIENT_ID', '  '], ['TIKTOK_CLIENT_SECRET', ''],
    ['SOCIAL_TOKEN_ENCRYPTION_KEY', 'short'], ['API_URI', 'not a url'], ['DASHBOARD_URI', 'ftp://app.example.com'],
  ])('is off with %s=%j', (name, value) => {
    vi.stubEnv(name, value);
    expect(tiktokConfig()).toBeNull();
  });

  it('a network scopes env is read comma or space separated, and a blank one falls back to the default', () => {
    vi.stubEnv('TIKTOK_SCOPES', 'user.info.basic video.publish,video.list');
    expect(tiktokConfig()?.scopes).toEqual(['user.info.basic', 'video.publish', 'video.list']);
    vi.stubEnv('TIKTOK_SCOPES', '  ');
    expect(tiktokRequestedScopes(tiktokConfig()?.scopes)).toEqual([...TIKTOK_DEFAULT_SCOPES]);
  });

  it('keeps the install scopes and always adds the identity and publish scopes', () => {
    expect(tiktokRequestedScopes()).toEqual([...TIKTOK_DEFAULT_SCOPES]);
    expect(tiktokRequestedScopes(['x', 'user.info.basic'])).toEqual(['x', 'user.info.basic', 'video.publish']);
    expect(new TikTokAdapter({clientId: '1', clientSecret: 's', redirectUri: 'https://x/cb', scopes: ['only']}).requestedScopes())
      .toEqual(['only', 'user.info.basic', 'video.publish']);
  });

  it('by default every feature is on: the default scopes cover each feature', () => {
    for (const scopes of Object.values(TIKTOK_FEATURE_SCOPES)) {
      for (const scope of scopes) expect(TIKTOK_DEFAULT_SCOPES).toContain(scope);
    }
  });

  it('each network needs exactly these scopes for each feature', () => {
    expect(TIKTOK_FEATURE_SCOPES).toEqual({
      publish: ['video.publish'],
      followers: ['user.info.stats'],
      post_insights: ['video.list'],
      post_history: ['video.list'],
    });
  });

  it('a channel is never told to reconnect for an optional read or a scope the install no longer asks for', () => {
    const granted = ['user.info.basic', 'video.publish'];
    expect(tiktokMissingFeatures(granted)).toEqual(['followers', 'post_insights', 'post_history']);
    expect(tiktokMissingFeatures(granted, ['user.info.basic', 'video.publish', 'video.upload'])).toEqual([]);
    expect(tiktokMissingFeatures(null)).toEqual([]);
    expect(tiktokMissingFeatures([...TIKTOK_DEFAULT_SCOPES])).toEqual([]);
  });

  it('publishing stays required when the install list leaves its scope out', () => {
    const granted = ['user.info.basic', 'video.upload'];
    expect(tiktokRequestedScopes(granted)).toEqual(['user.info.basic', 'video.upload', 'video.publish']);
    expect(tiktokMissingFeatures(granted, granted)).toEqual(['publish']);
  });
});
