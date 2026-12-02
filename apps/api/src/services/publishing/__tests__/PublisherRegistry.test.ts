import {describe, expect, it} from 'vitest';

import {postPublishQueueName, POST_CONTROL_QUEUE, POST_PUBLISH_QUEUE} from '../PostPublishQueue.js';
import {defaultPublisherRegistry, networkOf, PUBLISH_NETWORKS, PublisherRegistry} from '../PublisherRegistry.js';
import {skeletonFactory} from '../SkeletonFactory.js';
import {FACEBOOK_CREDENTIALS} from '../NetworkCredentials.js';
import {
  ContentLimitError,
  InstagramPublishError,
  MissingPermissionError,
  NetworkPublishError,
  needsUserAction,
  PlatformUnavailableError,
  SocialPublishError,
  TokenExpiredError,
} from '../PublishErrors.js';

describe('publisher registry', () => {
  it('has a row for each of the six stage 5 networks (the ported ones publish, the rest are still skeletons), and none for Instagram (the job builds that one)', () => {
    const registry = defaultPublisherRegistry();
    // Grows as each stage 5 network block lands.
    const implemented = ['FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'];
    for (const network of PUBLISH_NETWORKS.filter(item => item !== 'INSTAGRAM')) {
      const factory = registry.get(network);
      expect(factory, network).not.toBeNull();
      if (implemented.includes(network)) {
        expect(factory).toMatchObject({network, implemented: true});
        continue;
      }
      expect(factory).toMatchObject({network, implemented: false});
      expect(() => factory!.createPublisher({} as never, {} as never, {} as never)).toThrow('not implemented');
    }
    expect(registry.get('INSTAGRAM')).toBeNull();
    expect(registry.configuredNetworks().filter(network => !implemented.includes(network))).toEqual([]);
  });

  it('lists as configured only a network that publishes for real and has its configuration', () => {
    const real = {...skeletonFactory('THREADS', 'Threads', FACEBOOK_CREDENTIALS), network: 'THREADS' as const, implemented: true, config: () => ({})};
    const unconfigured = {...real, network: 'TIKTOK' as const, config: () => null};
    const skeleton = {...real, network: 'YOUTUBE' as const, implemented: false};
    expect(new PublisherRegistry([real, unconfigured, skeleton] as never).configuredNetworks()).toEqual(['THREADS']);
  });

  it('maps a stored platform to its network whatever its case, and nothing else to null', () => {
    expect(networkOf('tiktok')).toBe('TIKTOK');
    expect(networkOf('INSTAGRAM')).toBe('INSTAGRAM');
    expect(networkOf('MYSPACE')).toBeNull();
  });

  it('names one queue per network and a control queue of its own', () => {
    expect(postPublishQueueName('TIKTOK')).toBe('social-tiktok');
    expect(postPublishQueueName('YOUTUBE')).toBe('social-youtube');
    expect(postPublishQueueName()).toBe('social-instagram');
    expect(POST_PUBLISH_QUEUE).toBe('social-instagram');
    expect(POST_CONTROL_QUEUE).toBe('social-publish-control');
    const names = PUBLISH_NETWORKS.map(network => postPublishQueueName(network));
    expect(new Set([...names, POST_CONTROL_QUEUE]).size).toBe(names.length + 1);
  });
});

// Ported from TryPost: tests/Unit/Exceptions/Social/SocialPublishExceptionTest.php (the network is a value, not a subclass per network).
describe('publish errors', () => {
  it('carry the network in their context, Instagram by default', () => {
    const init = {userMessage: 'No', category: 'server_error' as const, platformErrorCode: '24', rawResponse: '{"token":"abc"}'};
    expect(new NetworkPublishError(init, 'tiktok').context()).toMatchObject({platform: 'tiktok', category: 'server_error', platform_error_code: '24', user_message: 'No'});
    expect(new InstagramPublishError(init).context().platform).toBe('instagram');
    expect(new InstagramPublishError(init)).toBeInstanceOf(NetworkPublishError);
    expect(new InstagramPublishError(init)).toBeInstanceOf(SocialPublishError);
    expect(new MissingPermissionError('Reconnect', 'publish', 'facebook').context()).toMatchObject({platform: 'facebook', category: 'permission', platform_error_code: 'missing_permission'});
    expect(new ContentLimitError('Too long', 'threads').context()).toMatchObject({platform: 'threads', category: 'content_policy', platform_error_code: 'content_too_long'});
  });

  it('keep the message, the limit and the rejection rules', () => {
    const error = new NetworkPublishError({userMessage: 'Slow down', category: 'rate_limit'}, 'pinterest');
    expect(error.message).toBe('Slow down');
    expect(error.isLimit()).toBe(true);
    expect(new NetworkPublishError({userMessage: 'Oops', category: 'server_error'}, 'pinterest').asNetworkRejectionIf(true).isNetworkRejection()).toBe(false); // ours to fix, not the user's
    expect(new NetworkPublishError({userMessage: 'Bad image', category: 'media_format'}, 'pinterest').asNetworkRejectionIf(true).isNetworkRejection()).toBe(true);
    expect(new NetworkPublishError({userMessage: 'Bad image', category: 'media_format'}, 'pinterest').asNetworkRejectionIf(false).isNetworkRejection()).toBe(false);
    expect(['media_format', 'rate_limit', 'permission', 'content_policy'].every(category => needsUserAction(category as never))).toBe(true);
    expect(needsUserAction('server_error')).toBe(false);
  });

  it('redact secrets from the raw response and give the outage and token errors their own context', () => {
    expect(JSON.stringify(new NetworkPublishError({userMessage: 'x', category: 'unknown', rawResponse: 'access_token=abc123secret'}, 'threads').context())).not.toContain('abc123secret');
    const outage = new PlatformUnavailableError('down', {httpStatus: 503, context: {tiktok_publish_id: 'p'}, retryDelaySeconds: 5, maxRetries: 2});
    expect(outage).toMatchObject({httpStatus: 503, context: {tiktok_publish_id: 'p'}, retryDelaySeconds: 5, maxRetries: 2, failure: null});
    expect(new TokenExpiredError('dead', '190')).toMatchObject({platformErrorCode: '190', message: 'dead'});
  });
});
