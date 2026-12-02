/**
 * Facebook's row of `PublisherRegistry`: the Page token publishes (no renewal, `NetworkCredentials.ts`), the publisher is
 * `FacebookPublisher`, a feed video that went out without its cover keeps the reason next to the publication, and a Reel published with
 * a cover gets its cover job once it is up (`jobs/facebook-reel-cover.ts`).
 */
import {facebookCoverJobs, scheduleReelCoverCheck} from '../../jobs/facebook-reel-cover.js';
import {prisma} from '../../database/prisma.js';
import {MediaTransforms} from '../media/MediaTransforms.js';
import {FACEBOOK_COVER_FAILURE, FACEBOOK_COVER_WARNING, isAwaitingCover, withCoverWarning, type CoverFailureRecord} from './FacebookCover.js';
import {FacebookPublisher} from './FacebookPublisher.js';
import {GraphClient} from './GraphClient.js';
import {FACEBOOK_CREDENTIALS} from './NetworkCredentials.js';
import type {NetworkPublisherFactory} from './NetworkPublisher.js';
import {writePublication} from './PublicationState.js';
import {contextOf} from './PublishCheckpoint.js';
import {skeletonFactory} from './SkeletonFactory.js';

const base = skeletonFactory('FACEBOOK', 'Facebook', FACEBOOK_CREDENTIALS) as unknown as NetworkPublisherFactory;

export const FACEBOOK_FACTORY: NetworkPublisherFactory = {
  ...base,
  implemented: true,
  createPublisher: (credentials, post) =>
    new FacebookPublisher({client: new GraphClient(credentials.accessToken), baseUrl: credentials.baseUrl, transforms: new MediaTransforms(), ownedPaths: post.medias.map(media => media.path)}),
  async afterPublish(post, result) {
    // A feed video that went out with Facebook's own cover keeps the reason next to the publication (the post stays published).
    if (result[FACEBOOK_COVER_WARNING] === true) {
      const stored = await prisma.post.findUnique({where: {id: post.id}, select: {errorContext: true}});
      await writePublication(post.id, {errorContext: withCoverWarning(contextOf(stored?.errorContext), (result[FACEBOOK_COVER_FAILURE] ?? {}) as CoverFailureRecord)});
    }
    // A Reel with a cover image takes it once Facebook has processed the Reel: the first check runs a minute later.
    if (isAwaitingCover({publishStatus: 'published', platformPostId: result.id, contentType: post.contentType, media: post.media})) await scheduleReelCoverCheck(post.id);
  },
  jobs: facebookCoverJobs(),
};
