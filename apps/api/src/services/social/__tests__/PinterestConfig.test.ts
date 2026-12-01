import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  PINTEREST_DEFAULT_SCOPES,
  PINTEREST_FEATURE_SCOPES,
  PINTEREST_REQUIRED_SCOPES,
  PinterestAdapter,
  pinterestMissingFeatures,
  pinterestRequestedScopes,
} from '../PinterestAdapter.js';
import {pinterestConfig} from '../PinterestConnection.js';

describe('Pinterest configuration', () => {
  beforeEach(() => {
    vi.stubEnv('PINTEREST_ENABLED', '');
    vi.stubEnv('PINTEREST_CLIENT_ID', 'pinclient123');
    vi.stubEnv('PINTEREST_CLIENT_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com/api');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('PINTEREST_SCOPES', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is enabled by default and derives the callback and dashboard URLs', () => {
    expect(pinterestConfig()).toMatchObject({
      clientId: 'pinclient123', clientSecret: 'secret', redirectUri: 'https://api.example.com/pinterest/callback',
      dashboardUrl: 'https://app.example.com/settings?tab=social', scopes: [],
    });
  });

  it.each([
    ['PINTEREST_ENABLED', 'false'], ['PINTEREST_CLIENT_ID', ''], ['PINTEREST_CLIENT_ID', '  '], ['PINTEREST_CLIENT_SECRET', ''],
    ['SOCIAL_TOKEN_ENCRYPTION_KEY', 'short'], ['API_URI', 'not a url'], ['DASHBOARD_URI', 'ftp://app.example.com'],
  ])('is off with %s=%j', (name, value) => {
    vi.stubEnv(name, value);
    expect(pinterestConfig()).toBeNull();
  });

  it('a network scopes env is read comma or space separated, and a blank one falls back to the default', () => {
    vi.stubEnv('PINTEREST_SCOPES', 'boards:read pins:write,pins:read');
    expect(pinterestConfig()?.scopes).toEqual(['boards:read', 'pins:write', 'pins:read']);
    vi.stubEnv('PINTEREST_SCOPES', '  ');
    expect(pinterestRequestedScopes(pinterestConfig()?.scopes)).toEqual([...PINTEREST_DEFAULT_SCOPES]);
  });

  it('keeps the install scopes and always adds the identity, boards and publish scopes', () => {
    expect(pinterestRequestedScopes()).toEqual([...PINTEREST_DEFAULT_SCOPES]);
    expect(pinterestRequestedScopes(['x', 'boards:read'])).toEqual(['x', 'boards:read', 'boards:write', 'user_accounts:read', 'pins:write']);
    expect(new PinterestAdapter({clientId: '1', clientSecret: 's', redirectUri: 'https://x/cb', scopes: ['only']}).requestedScopes())
      .toEqual(['only', 'boards:read', 'boards:write', 'user_accounts:read', 'pins:write']);
  });

  it('by default every feature is on: the default scopes cover each feature', () => {
    for (const scopes of Object.values(PINTEREST_FEATURE_SCOPES)) {
      for (const scope of scopes) expect(PINTEREST_DEFAULT_SCOPES).toContain(scope);
    }
  });

  it('each network needs exactly these scopes for each feature', () => {
    expect(PINTEREST_FEATURE_SCOPES).toEqual({
      publish: ['pins:write'],
      followers: ['user_accounts:read'],
      post_insights: ['pins:read', 'boards:read'],
      post_history: ['pins:read', 'boards:read'],
    });
  });

  it('the scopes a connect always asks for are the ones the reference marks as required, plus publishing', () => {
    expect([...PINTEREST_REQUIRED_SCOPES].sort()).toEqual(['boards:read', 'boards:write', 'pins:write', 'user_accounts:read']);
  });

  it('a channel is never told to reconnect for a scope the install no longer asks for', () => {
    const granted = ['boards:read', 'boards:write', 'user_accounts:read', 'pins:write'];
    expect(pinterestMissingFeatures(granted)).toEqual(['post_insights', 'post_history']);
    expect(pinterestMissingFeatures(granted, granted)).toEqual([]);
    expect(pinterestMissingFeatures(null)).toEqual([]);
    expect(pinterestMissingFeatures([...PINTEREST_DEFAULT_SCOPES])).toEqual([]);
  });

  it('a requirement of several scopes is lacking when any one is', () => {
    const base = ['boards:read', 'boards:write', 'user_accounts:read', 'pins:write'];
    expect(pinterestMissingFeatures([...base, 'pins:read'])).toEqual([]);
    expect(pinterestMissingFeatures(base)).toEqual(['post_insights', 'post_history']);
    expect(pinterestMissingFeatures(['pins:read', 'boards:write', 'user_accounts:read', 'pins:write'])).toEqual(['post_insights', 'post_history']);
  });

  it('publishing stays required when the install list leaves its scope out', () => {
    const granted = ['boards:read', 'boards:write', 'user_accounts:read'];
    expect(pinterestRequestedScopes(granted)).toEqual([...granted, 'pins:write']);
    expect(pinterestMissingFeatures(granted, granted)).toEqual(['publish']);
  });
});
