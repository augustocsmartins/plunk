import {afterEach, describe, expect, it} from 'vitest';

import {clearCollectors, collectorFor, isEligibleForResults, registerCollector} from '../CollectorRegistry.js';

const account = (platform: string) => ({id: 'a', workspaceId: 'w', platform, platformUserId: 'u', scopes: ['insights']});

describe('CollectorRegistry', () => {
  afterEach(() => clearCollectors());

  it('is eligible only with the insights scope, and never for Telegram', () => {
    const adapter = {platform: 'INSTAGRAM', capabilityScopes: {insights: 'instagram_manage_insights'}} as never;
    expect(isEligibleForResults(adapter, ['instagram_manage_insights'])).toBe(true);
    expect(isEligibleForResults(adapter, ['instagram_basic'])).toBe(false);
    expect(isEligibleForResults({platform: 'TELEGRAM', capabilityScopes: {insights: 'x'}} as never, ['x'])).toBe(false);
    expect(isEligibleForResults({platform: 'THREADS'} as never, ['x'])).toBe(false);
  });

  it('builds the collector of a role for the network, case-insensitively', () => {
    registerCollector('followers', 'INSTAGRAM', a => ({kind: 'ig', id: a.id}));
    expect(collectorFor('followers', account('instagram'))).toEqual({kind: 'ig', id: 'a'});
    expect(collectorFor('metrics', account('instagram'))).toBeNull();
    registerCollector('followers', 'telegram', () => ({}));
    expect(collectorFor('followers', account('telegram'))).toBeNull();
  });
});
