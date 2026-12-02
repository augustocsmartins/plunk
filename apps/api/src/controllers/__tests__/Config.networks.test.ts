import {Server} from '@overnightjs/core';
import request from 'supertest';
import {afterEach, describe, expect, it, vi} from 'vitest';

const {Config} = await import('../Config.js');

class TestServer extends Server {
  constructor() {
    super();
    this.addControllers(new Config());
  }
}

const app = new TestServer().app;
const THREADS_ENV = {THREADS_CLIENT_ID: 'id', THREADS_CLIENT_SECRET: 'secret', SOCIAL_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32), API_URI: 'https://api.example.com', DASHBOARD_URI: 'https://app.example.com'};

describe('GET /config announces the integration of each network', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('says which networks have their integration configured in this install', async () => {
    for (const [key, value] of Object.entries(THREADS_ENV)) vi.stubEnv(key, value);
    const res = await request(app).get('/config');
    expect(res.body.features.socialPublishing.configured).toMatchObject({threads: true, tiktok: false, youtube: false, pinterest: false, telegram: false});
    expect(Object.keys(res.body.features.socialPublishing.configured).sort()).toEqual(['facebook', 'instagram', 'pinterest', 'telegram', 'threads', 'tiktok', 'youtube']);
  });

  it('says a network publishes only when it is configured and turned on, which only Instagram is until the virada', async () => {
    for (const [key, value] of Object.entries(THREADS_ENV)) vi.stubEnv(key, value);
    const res = await request(app).get('/config');
    expect(res.body.features.socialPublishing.publishing).toEqual({instagram: expect.any(Boolean), facebook: false, threads: false, tiktok: false, youtube: false, pinterest: false, telegram: false});
    // Threads is configured, and still does not publish.
    expect(res.body.features.socialPublishing.configured.threads).toBe(true);
  });

  it('says none is configured on an install without them', async () => {
    vi.stubEnv('THREADS_CLIENT_ID', '');
    const res = await request(app).get('/config');
    expect(res.body.features.socialPublishing.configured.threads).toBe(false);
  });
});
