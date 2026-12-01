import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {threadsConfig} from '../ThreadsConnection.js';
import {THREADS_DEFAULT_SCOPES, ThreadsAdapter, threadsRequestedScopes} from '../ThreadsAdapter.js';

describe('Threads configuration', () => {
  beforeEach(() => {
    vi.stubEnv('THREADS_ENABLED', '');
    vi.stubEnv('THREADS_CLIENT_ID', '555');
    vi.stubEnv('THREADS_CLIENT_SECRET', 'secret');
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com/api');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
    vi.stubEnv('THREADS_SCOPES', '');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('is enabled by default and derives the callback and dashboard URLs', () => {
    expect(threadsConfig()).toMatchObject({
      clientId: '555', clientSecret: 'secret', redirectUri: 'https://api.example.com/threads/callback',
      dashboardUrl: 'https://app.example.com/settings?tab=social', scopes: [],
    });
  });

  it.each([
    ['THREADS_ENABLED', 'false'], ['THREADS_CLIENT_ID', ''], ['THREADS_CLIENT_ID', '  '], ['THREADS_CLIENT_SECRET', ''],
    ['SOCIAL_TOKEN_ENCRYPTION_KEY', 'short'], ['API_URI', 'not a url'], ['DASHBOARD_URI', 'ftp://app.example.com'],
  ])('is off with %s=%j', (name, value) => {
    vi.stubEnv(name, value);
    expect(threadsConfig()).toBeNull();
  });

  it('keeps the install scopes and always adds the identity and publish scopes', () => {
    expect(threadsRequestedScopes()).toEqual([...THREADS_DEFAULT_SCOPES]);
    expect(threadsRequestedScopes(['x', 'threads_basic'])).toEqual(['x', 'threads_basic', 'threads_content_publish']);
    expect(new ThreadsAdapter({clientId: '1', clientSecret: 's', redirectUri: 'https://x/cb', scopes: ['only']}).requestedScopes())
      .toEqual(['only', 'threads_basic', 'threads_content_publish']);
  });
});
