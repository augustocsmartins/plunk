import {describe, expect, it} from 'vitest';

import {buildServer} from '../server.js';
import {registerSocialChannelsTools} from '../tools/social-channels.js';
import {registerSocialPostsTools} from '../tools/social-posts.js';
import {registerSocialRepurposeTools} from '../tools/social-repurpose.js';
import {registerSocialResultsTools} from '../tools/social-results.js';
import {registerSocialWebhooksTools} from '../tools/social-webhooks.js';

describe('social MCP domains (skeleton)', () => {
  it('exposes one registrar per domain and still builds the server', () => {
    for (const register of [registerSocialPostsTools, registerSocialChannelsTools, registerSocialResultsTools, registerSocialRepurposeTools, registerSocialWebhooksTools]) {
      expect(typeof register).toBe('function');
    }
    expect(buildServer({apiKey: 'sk_test', apiUrl: 'https://api.example.com', readOnly: false})).toBeDefined();
  });
});
