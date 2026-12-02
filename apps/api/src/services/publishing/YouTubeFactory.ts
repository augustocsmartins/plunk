/**
 * YouTube's row of `PublisherRegistry`: the channel's token publishes (renewed only once expired, `NetworkCredentials.ts`), the publisher is
 * `YouTubePublisher`, and a video published with a cover image gets the jobs that set it as the thumbnail once YouTube has processed the
 * video (`jobs/youtube-cover.ts`).
 */
import {scheduleCoverCheck, youtubeCoverJobs} from '../../jobs/youtube-cover.js';
import {MediaTransforms} from '../media/MediaTransforms.js';
import {YOUTUBE_CREDENTIALS} from './NetworkCredentials.js';
import type {NetworkPublisherFactory} from './NetworkPublisher.js';
import {skeletonFactory} from './SkeletonFactory.js';
import {isAwaitingCover} from './YouTubeCover.js';
import {YouTubePublisher} from './YouTubePublisher.js';

const base = skeletonFactory('YOUTUBE', 'YouTube', YOUTUBE_CREDENTIALS) as unknown as NetworkPublisherFactory;

export const YOUTUBE_FACTORY: NetworkPublisherFactory = {
  ...base,
  implemented: true,
  createPublisher: (credentials, post) =>
    new YouTubePublisher({accessToken: credentials.accessToken, baseUrl: credentials.baseUrl, transforms: new MediaTransforms(), ownedPaths: post.medias.map(media => media.path)}),
  async afterPublish(post, result) {
    // A video with a cover image takes it once YouTube has processed the video: the first check runs a minute later.
    if (isAwaitingCover({origin: post.origin, publishStatus: 'published', platformPostId: result.id, media: post.media})) await scheduleCoverCheck(post.id);
  },
  jobs: youtubeCoverJobs(),
};
