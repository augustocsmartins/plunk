import {readFileSync} from 'node:fs';
import path from 'node:path';

import {describe, expect, it} from 'vitest';

import * as constants from '../constants.js';

const root = path.resolve(__dirname, '../../../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

const VARIABLES: Record<string, number> = {
  PUBLICATION_DISCOVERY_INTERVAL_HOURS: 3,
  PUBLICATION_DISCOVERY_OVERLAP_HOURS: 6,
  ANALYTICS_REPORT_CACHE_SECONDS: 60,
  REPURPOSE_POLL_INTERVAL_MINUTES: 15,
  REPURPOSE_BACKOFF_MINUTES: 60,
  RSS_FEEDS_POLL_INTERVAL_MINUTES: 480,
  RSS_FEEDS_MAX_BACKOFF_MINUTES: 1440,
  RSS_FEEDS_REFRESH_COOLDOWN_MINUTES: 5,
  RSS_FEEDS_MAX_ITEMS_PER_FEED: 100,
  RSS_FEEDS_MAX_PER_WORKSPACE: 50,
  RSS_FEEDS_MAX_RESPONSE_BYTES: 5242880,
  RSS_FEEDS_OG_IMAGE_MAX_ITEMS: 20,
  RSS_FEEDS_OG_IMAGE_MAX_AGE_DAYS: 14,
  RSS_FEEDS_OG_IMAGE_MAX_PAGE_BYTES: 262144,
  RSS_FEEDS_FETCH_BUDGET_SECONDS: 10,
  EXTERNAL_POSTS_IMPORT_LIMIT: 50,
  EXTERNAL_POSTS_MATCH_WINDOW_MINUTES: 120,
  POST_HISTORY_RETENTION_DAYS: 730,
  PUBLIC_API_REQUESTS_PER_MINUTE: 60,
  MCP_REQUESTS_PER_MINUTE: 240,
  MCP_REQUESTS_PER_HOUR: 2400,
  WEBHOOK_LOG_RETENTION_DAYS: 7,
};

describe('stage 6 environment variables', () => {
  it.each(Object.entries(VARIABLES))('%s defaults to %s', (name, value) => {
    expect((constants as Record<string, unknown>)[name]).toBe(value);
  });

  it.each(Object.keys(VARIABLES))('%s is documented in the three files with the same default', name => {
    const value = String(VARIABLES[name]);
    expect(read('apps/api/.env.example')).toContain(`# ${name}=${value}`);
    expect(read('.env.self-host.example')).toContain(`# ${name}=${value}`);
    expect(read('apps/wiki/content/docs/self-hosting/environment-variables.mdx')).toMatch(new RegExp(`\\| \`${name}\` \\|.*\\| \`${value}\` \\|`));
  });
});
