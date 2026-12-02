import {booleanViolations} from './shared.js';
import type {NetworkRules, PostMeta, RuleViolation} from './types.js';

/** Facebook has one setting: `link_preview` (default true; false publishes a link as plain text). Reels and Stories have none. */
export const facebookRules: NetworkRules = {
  knownKeys: ['link_preview'],
  validate: (meta: PostMeta): RuleViolation[] => booleanViolations(meta, ['link_preview']),
  required: () => null,
};
