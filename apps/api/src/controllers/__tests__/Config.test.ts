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

// Adapted from TryPost: HeicUploadTest "the shared upload limits tell the frontend whether heic is accepted".
describe('GET /config storage features', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('announces HEIC while Cloudflare Images can convert it', async () => {
    vi.stubEnv('MEDIA_TRANSFORM_BASE_URL', 'https://midia.example.com');
    const res = await request(app).get('/config');
    expect(res.body.features.storage).toMatchObject({heic: true, mediaTransformBaseUrl: 'https://midia.example.com'});
  });

  it('does not announce HEIC without the transformation', async () => {
    vi.stubEnv('MEDIA_TRANSFORM_BASE_URL', '');
    const res = await request(app).get('/config');
    expect(res.body.features.storage).toMatchObject({heic: false, mediaTransformBaseUrl: null});
  });
});
