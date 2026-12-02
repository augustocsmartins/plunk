/**
 * TikTok's row of `PublisherRegistry`: the connection token publishes (renewed only once it has ended, `NetworkCredentials.ts`), the
 * publisher is `TikTokPublisher`, a retry that already has a publish id skips the media check (TikTok has the media), and a public post that
 * went out on its publish id gets its video id check a minute later (`jobs/tiktok-video-id.ts`).
 */
import {scheduleTikTokVideoIdCheck, tiktokVideoIdJobs} from '../../jobs/tiktok-video-id.js';
import {MediaTransforms} from '../media/MediaTransforms.js';
import {GraphClient} from './GraphClient.js';
import {TIKTOK_CREDENTIALS} from './NetworkCredentials.js';
import type {NetworkPublisherFactory} from './NetworkPublisher.js';
import {TIKTOK_PUBLISH_ID} from './PublishCheckpoint.js';
import {skeletonFactory} from './SkeletonFactory.js';
import {TikTokPublisher} from './TikTokPublisher.js';

const base = skeletonFactory('TIKTOK', 'TikTok', TIKTOK_CREDENTIALS) as unknown as NetworkPublisherFactory;

export const TIKTOK_FACTORY: NetworkPublisherFactory = {
  ...base,
  implemented: true,
  createPublisher: credentials => new TikTokPublisher({client: new GraphClient(credentials.accessToken), baseUrl: credentials.baseUrl, transforms: new MediaTransforms()}),
  resumeCheckpoints: [TIKTOK_PUBLISH_ID],
  async afterPublish(post, result) {
    const meta = post.meta !== null && typeof post.meta === 'object' && !Array.isArray(post.meta) ? (post.meta as Record<string, unknown>) : {};
    // TikTok reports the video id only for a post public to everyone, and only after moderation: until then the id is the publish id.
    if (meta.privacy_level === 'PUBLIC_TO_EVERYONE' && !/^\d+$/.test(result.id)) await scheduleTikTokVideoIdCheck(post.id);
  },
  jobs: tiktokVideoIdJobs(),
};
