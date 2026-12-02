/**
 * Which networks publish. `enabled` in `post-content-types.ts` reads this table, so turning a network on (stage 5, task H1) is a one
 * line change here, after its suite is green. One network per line, a blank line between them, so two branches that turn on different
 * networks never touch the same line.
 */
import type {SocialNetwork} from './post-content-types.js';

export const NETWORKS_ENABLED: Record<SocialNetwork, boolean> = {
  INSTAGRAM: true,

  FACEBOOK: false,

  THREADS: false,

  TIKTOK: false,

  YOUTUBE: false,

  PINTEREST: false,

  TELEGRAM: false,
};
