import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {
  YOUTUBE_DEFAULT_SCOPES,
  YOUTUBE_FEATURE_SCOPES,
  YOUTUBE_SCOPE,
  YouTubeAdapter,
  youtubeMissingFeatures,
  youtubeRequestedScopes,
} from '../YouTubeAdapter.js';
import {youtubeConfig} from '../YouTubeConnection.js';

const {UPLOAD, READ, ANALYTICS} = YOUTUBE_SCOPE;

describe('YouTube configuration', () => {
  beforeEach(() => {
    vi.stubEnv('YOUTUBE_ENABLED', '');
    vi.stubEnv('YOUTUBE_CLIENT_ID', 'google-client.apps.googleusercontent.com');
    vi.stubEnv('YOUTUBE_CLIENT_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com/api');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('YOUTUBE_SCOPES', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is enabled by default and derives the callback and dashboard URLs', () => {
    expect(youtubeConfig()).toMatchObject({
      clientId: 'google-client.apps.googleusercontent.com', clientSecret: 'secret', redirectUri: 'https://api.example.com/youtube/callback',
      dashboardUrl: 'https://app.example.com/settings?tab=social', scopes: [],
    });
  });

  it.each([
    ['YOUTUBE_ENABLED', 'false'], ['YOUTUBE_CLIENT_ID', ''], ['YOUTUBE_CLIENT_ID', '  '], ['YOUTUBE_CLIENT_SECRET', ''],
    ['SOCIAL_TOKEN_ENCRYPTION_KEY', 'short'], ['API_URI', 'not a url'], ['DASHBOARD_URI', 'ftp://app.example.com'],
  ])('is off with %s=%j', (name, value) => {
    vi.stubEnv(name, value);
    expect(youtubeConfig()).toBeNull();
  });

  it('a network scopes env is read comma or space separated, and a blank one falls back to the default', () => {
    vi.stubEnv('YOUTUBE_SCOPES', `${UPLOAD[0]} ${READ[0]},${ANALYTICS[0]}`);
    expect(youtubeConfig()?.scopes).toEqual([UPLOAD[0], READ[0], ANALYTICS[0]]);
    vi.stubEnv('YOUTUBE_SCOPES', '  ');
    expect(youtubeRequestedScopes(youtubeConfig()?.scopes)).toEqual([...YOUTUBE_DEFAULT_SCOPES]);
  });

  it('keeps the install scopes and always adds the identity and publish scopes', () => {
    expect(youtubeRequestedScopes()).toEqual([...YOUTUBE_DEFAULT_SCOPES]);
    expect(youtubeRequestedScopes(['x'])).toEqual(['x', UPLOAD[0], READ[0]]);
    expect(new YouTubeAdapter({clientId: '1', clientSecret: 's', redirectUri: 'https://x/cb', scopes: ['only']}).requestedScopes())
      .toEqual(['only', UPLOAD[0], READ[0]]);
  });

  it('a requirement any configured alternative meets adds nothing', () => {
    expect(youtubeRequestedScopes([UPLOAD[2]!, READ[2]!])).toEqual([UPLOAD[2]]);
    expect(youtubeRequestedScopes([UPLOAD[1]!])).toEqual([UPLOAD[1]]);
  });

  it('by default every feature is on: the default scopes cover each feature', () => {
    for (const alternatives of Object.values(YOUTUBE_FEATURE_SCOPES)) {
      expect(alternatives.some(scope => (YOUTUBE_DEFAULT_SCOPES as readonly string[]).includes(scope))).toBe(true);
    }
    expect(youtubeMissingFeatures([...YOUTUBE_DEFAULT_SCOPES])).toEqual([]);
  });

  it('each network needs exactly these scopes for each feature', () => {
    expect(YOUTUBE_FEATURE_SCOPES).toEqual({
      publish: [
        'https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube',
        'https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/youtubepartner',
      ],
      followers: [
        'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube',
        'https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/youtubepartner',
      ],
      post_insights: [
        'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube',
        'https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/youtubepartner',
      ],
      post_insights_extended: [
        'https://www.googleapis.com/auth/yt-analytics.readonly', 'https://www.googleapis.com/auth/yt-analytics-monetary.readonly',
      ],
      post_history: [
        'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/youtube',
        'https://www.googleapis.com/auth/youtube.force-ssl', 'https://www.googleapis.com/auth/youtubepartner',
      ],
    });
  });

  it('a channel is never told to reconnect for a scope the install no longer asks for', () => {
    const granted = [UPLOAD[0]!, READ[0]!];
    expect(youtubeMissingFeatures(granted)).toEqual(['post_insights_extended']);
    expect(youtubeMissingFeatures(granted, [UPLOAD[0]!, READ[0]!])).toEqual([]);
    expect(youtubeMissingFeatures(null)).toEqual([]);
  });

  it('an alternative scope satisfies a feature the same as the default one', () => {
    for (const scope of [UPLOAD[1]!, UPLOAD[2]!, UPLOAD[3]!]) {
      expect(youtubeMissingFeatures([scope, ANALYTICS[0]!])).not.toContain('publish');
    }
    expect(youtubeMissingFeatures([READ[1]!, UPLOAD[1]!, ANALYTICS[1]!])).toEqual([]);
    expect(youtubeMissingFeatures([READ[0]!, ANALYTICS[0]!])).toEqual(['publish']);
  });

  it('publishing stays required when the install list leaves its scope out', () => {
    const granted = [READ[0]!];
    expect(youtubeRequestedScopes(granted)).toEqual([READ[0], UPLOAD[0]]);
    expect(youtubeMissingFeatures(granted, granted)).toEqual(['publish']);
  });
});
