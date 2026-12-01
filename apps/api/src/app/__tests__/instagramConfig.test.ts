import type {Request, Response} from 'express';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {Config} from '../../controllers/Config.js';
import {loadInstagramConfig} from '../instagramConfig.js';

vi.mock('../../services/UserService.js', () => ({
  UserService: {signupsAllowed: vi.fn().mockResolvedValue(true)},
}));

const env = {
  INSTAGRAM_ENABLED: 'true',
  INSTAGRAM_APP_ID: '123456789',
  INSTAGRAM_APP_SECRET: 'instagram-secret',
  FACEBOOK_APP_SECRET: 'facebook-secret',
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'verify-token',
  SOCIAL_TOKEN_ENCRYPTION_KEY: 'a1'.repeat(32),
  API_URI: 'https://forge-2.versaware.com.br/api///',
  DASHBOARD_URI: 'https://forge-2.versaware.com.br/',
};

afterEach(() => vi.unstubAllEnvs());

describe('Instagram configuration', () => {
  it('tolerates incomplete or invalid credentials', () => {
    expect(loadInstagramConfig({})).toBeNull();
    expect(loadInstagramConfig({...env, INSTAGRAM_ENABLED: 'false'})).toBeNull();
    expect(loadInstagramConfig({INSTAGRAM_ENABLED: 'true'})).toBeNull();
    expect(loadInstagramConfig({...env, INSTAGRAM_APP_SECRET: ' '})).toBeNull();
    expect(loadInstagramConfig({...env, FACEBOOK_APP_SECRET: ''})).not.toBeNull();
    expect(loadInstagramConfig({...env, SOCIAL_TOKEN_ENCRYPTION_KEY: 'z'.repeat(64)})).toBeNull();
    expect(loadInstagramConfig({...env, INSTAGRAM_GRAPH_API_VERSION: '25'})).toBeNull();
    expect(loadInstagramConfig({...env, API_URI: 'ftp://example.com/api'})).toBeNull();
    expect(loadInstagramConfig({...env, API_URI: 'https://example.com/api?query=1'})).toBeNull();
    expect(loadInstagramConfig({...env, DASHBOARD_URI: 'invalid'})).toBeNull();
  });

  it('keeps the API path prefix and normalizes trailing slashes', () => {
    expect(loadInstagramConfig(env)).toMatchObject({
      graphApiVersion: 'v25.0',
      redirectUri: 'https://forge-2.versaware.com.br/api/instagram/callback',
      webhookUri: 'https://forge-2.versaware.com.br/api/webhooks/incoming/meta',
      dashboardSettingsUrl: 'https://forge-2.versaware.com.br/settings?tab=social',
    });
    expect(loadInstagramConfig({...env, INSTAGRAM_GRAPH_API_VERSION: 'v26.1'})?.graphApiVersion).toBe('v26.1');
  });

  it.each([true, false])('lists Threads independently of the other networks (%s) in /config', async threadsEnabled => {
    vi.stubEnv('THREADS_ENABLED', String(threadsEnabled));
    vi.stubEnv('THREADS_CLIENT_ID', '555');
    vi.stubEnv('THREADS_CLIENT_SECRET', 'threads-secret-value');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', env.SOCIAL_TOKEN_ENCRYPTION_KEY);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    vi.stubEnv('INSTAGRAM_FACEBOOK_ENABLED', 'false');
    vi.stubEnv('FACEBOOK_ENABLED', 'false');
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({json});
    await new Config().getConfig({} as Request, {status} as unknown as Response);
    const body = json.mock.calls[0]?.[0];
    expect(body.features.socialChannels).toMatchObject({enabled: threadsEnabled, threadsEnabled, facebookEnabled: false});
    expect(JSON.stringify(body)).not.toContain('threads-secret-value');
  });

  it.each([true, false])('lists TikTok independently of the other networks (%s) in /config', async tiktokEnabled => {
    vi.stubEnv('TIKTOK_ENABLED', String(tiktokEnabled));
    vi.stubEnv('TIKTOK_CLIENT_ID', 'awclient123');
    vi.stubEnv('TIKTOK_CLIENT_SECRET', 'tiktok-secret-value');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', env.SOCIAL_TOKEN_ENCRYPTION_KEY);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    vi.stubEnv('INSTAGRAM_FACEBOOK_ENABLED', 'false');
    vi.stubEnv('FACEBOOK_ENABLED', 'false');
    vi.stubEnv('THREADS_ENABLED', 'false');
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({json});
    await new Config().getConfig({} as Request, {status} as unknown as Response);
    const body = json.mock.calls[0]?.[0];
    expect(body.features.socialChannels).toMatchObject({enabled: tiktokEnabled, tiktokEnabled, threadsEnabled: false, facebookEnabled: false});
    expect(JSON.stringify(body)).not.toContain('tiktok-secret-value');
  });

  it.each([true, false])('lists YouTube independently of the other networks (%s) in /config', async youtubeEnabled => {
    vi.stubEnv('YOUTUBE_ENABLED', String(youtubeEnabled));
    vi.stubEnv('YOUTUBE_CLIENT_ID', 'google-client');
    vi.stubEnv('YOUTUBE_CLIENT_SECRET', 'youtube-secret-value');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', env.SOCIAL_TOKEN_ENCRYPTION_KEY);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    vi.stubEnv('INSTAGRAM_FACEBOOK_ENABLED', 'false');
    vi.stubEnv('FACEBOOK_ENABLED', 'false');
    vi.stubEnv('THREADS_ENABLED', 'false');
    vi.stubEnv('TIKTOK_ENABLED', 'false');
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({json});
    await new Config().getConfig({} as Request, {status} as unknown as Response);
    const body = json.mock.calls[0]?.[0];
    expect(body.features.socialChannels).toMatchObject({enabled: youtubeEnabled, youtubeEnabled, threadsEnabled: false, tiktokEnabled: false, facebookEnabled: false});
    expect(JSON.stringify(body)).not.toContain('youtube-secret-value');
  });

  it.each([true, false])('lists Pinterest independently of the other networks (%s) in /config', async pinterestEnabled => {
    vi.stubEnv('PINTEREST_ENABLED', String(pinterestEnabled));
    vi.stubEnv('PINTEREST_CLIENT_ID', 'pinterest-app');
    vi.stubEnv('PINTEREST_CLIENT_SECRET', 'pinterest-secret-value');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', env.SOCIAL_TOKEN_ENCRYPTION_KEY);
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('INSTAGRAM_ENABLED', 'false');
    vi.stubEnv('INSTAGRAM_FACEBOOK_ENABLED', 'false');
    vi.stubEnv('FACEBOOK_ENABLED', 'false');
    vi.stubEnv('THREADS_ENABLED', 'false');
    vi.stubEnv('TIKTOK_ENABLED', 'false');
    vi.stubEnv('YOUTUBE_ENABLED', 'false');
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({json});
    await new Config().getConfig({} as Request, {status} as unknown as Response);
    const body = json.mock.calls[0]?.[0];
    expect(body.features.socialChannels).toMatchObject({enabled: pinterestEnabled, pinterestEnabled, youtubeEnabled: false, threadsEnabled: false, tiktokEnabled: false, facebookEnabled: false});
    expect(JSON.stringify(body)).not.toContain('pinterest-secret-value');
  });

  it.each([true, false])('exposes methods independently of readiness (%s) in /config', async enabled => {
    for (const [key, value] of Object.entries(env)) {
      vi.stubEnv(key, value);
    }
    vi.stubEnv('INSTAGRAM_GRAPH_API_VERSION', '');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', enabled ? env.SOCIAL_TOKEN_ENCRYPTION_KEY : 'invalid');

    const json = vi.fn();
    const status = vi.fn().mockReturnValue({json});
    await new Config().getConfig({} as Request, {status} as unknown as Response);

    expect(status).toHaveBeenCalledWith(200);
    const body = json.mock.calls[0]?.[0];
    expect(body.features.socialChannels).toEqual({enabled, facebookEnabled: true, threadsEnabled: true, tiktokEnabled: true, youtubeEnabled: true, pinterestEnabled: true, telegramEnabled: true, instagramMethods: ['INSTAGRAM', 'UNIFIED']});
    for (const secret of [
      env.INSTAGRAM_APP_SECRET,
      env.FACEBOOK_APP_SECRET,
      env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
      env.SOCIAL_TOKEN_ENCRYPTION_KEY,
    ]) {
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });
});
