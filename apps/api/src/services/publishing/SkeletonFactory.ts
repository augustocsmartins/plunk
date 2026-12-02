import type {SocialNetwork} from '@plunk/shared';

import type {CredentialRules} from './NetworkCredentials.js';
import type {NetworkPublisherFactory} from './NetworkPublisher.js';

/**
 * A network whose publisher is not written yet. Its credential rules are real (so the maintenance and the job's token step work the
 * same for every network), but it is not `implemented`: no worker starts and the job refuses its posts as "not available yet".
 */
export function skeletonFactory<Config>(network: SocialNetwork, label: string, credentials: CredentialRules<Config>): NetworkPublisherFactory<Config> {
  return {
    network,
    label,
    implemented: false,
    config: credentials.config,
    resolveCredentials: (account, config) => credentials.resolve(account, config),
    verifyCredentials: (account, config) => credentials.verify(account, config),
    createPublisher: () => {
      throw new Error(`${label} publishing is not implemented`);
    },
    resumeCheckpoints: [],
    discardOnLimitWait: [],
  };
}
