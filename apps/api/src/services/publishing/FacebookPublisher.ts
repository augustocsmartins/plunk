/**
 * Facebook publisher: a skeleton until its block (stage 5) writes it. The factory below is the one row of `PublisherRegistry`; the block
 * sets `implemented: true`, adds `createPublisher` (and `resumeCheckpoints`/`discardOnLimitWait` if it has any), and keeps every other
 * file as it is. Credentials come from `NetworkCredentials.ts`; the contract, including the D5 checkpoint rules, is `NetworkPublisher.ts`.
 */
import {FACEBOOK_CREDENTIALS} from './NetworkCredentials.js';
import {skeletonFactory} from './SkeletonFactory.js';

export const FACEBOOK_FACTORY = skeletonFactory('FACEBOOK', 'Facebook', FACEBOOK_CREDENTIALS);
