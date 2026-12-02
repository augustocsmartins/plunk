/**
 * The publisher registry (stage 5, task A2): one factory per network, so the publish job, the queues, the worker and the schedulers
 * never branch on the network. Six rows are present from the start, pointing at skeletons the network blocks fill in; a network
 * that is still a skeleton makes the job fail the post as "not available yet" (and `NETWORKS_ENABLED` keeps it off the composer).
 */
import type {SocialNetwork} from '@plunk/shared';

import {FACEBOOK_FACTORY} from './FacebookPublisher.js';
import type {NetworkPublisherFactory} from './NetworkPublisher.js';
import {PINTEREST_FACTORY} from './PinterestPublisher.js';
import {TELEGRAM_FACTORY} from './TelegramPublisher.js';
import {THREADS_FACTORY} from './ThreadsPublisher.js';
import {TIKTOK_FACTORY} from './TikTokPublisher.js';
import {YOUTUBE_FACTORY} from './YouTubePublisher.js';

export {networkOf, PUBLISH_NETWORKS} from './PublishNetworks.js';

export class PublisherRegistry {
  private readonly factories = new Map<SocialNetwork, NetworkPublisherFactory>();

  constructor(factories: Array<NetworkPublisherFactory<never>> = []) {
    for (const factory of factories) this.register(factory);
  }

  register(factory: NetworkPublisherFactory<never>): this {
    this.factories.set(factory.network, factory as unknown as NetworkPublisherFactory);
    return this;
  }

  /** The factory of a network, or null when none is registered (the job then refuses the post as not available). */
  get(network: SocialNetwork): NetworkPublisherFactory | null {
    return this.factories.get(network) ?? null;
  }

  /** Networks that publish for real and have their configuration in this install: the ones that get a queue and a worker. */
  configuredNetworks(): SocialNetwork[] {
    return [...this.factories.values()].filter(factory => factory.implemented && factory.config() !== null).map(factory => factory.network);
  }
}

/** The six stage 5 rows; Instagram's factory is built by the job from its own dependencies (`instagramFactory` in `InstagramFactory.ts`). */
export const defaultPublisherRegistry = (): PublisherRegistry =>
  new PublisherRegistry([FACEBOOK_FACTORY, THREADS_FACTORY, TIKTOK_FACTORY, YOUTUBE_FACTORY, PINTEREST_FACTORY, TELEGRAM_FACTORY] as Array<NetworkPublisherFactory<never>>);
