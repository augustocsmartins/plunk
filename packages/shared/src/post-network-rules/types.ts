import type {ContentType} from '../post-content-types.js';

export interface RuleViolation {
  field: string;
  code: string;
  params?: Record<string, string | number>;
}

export type PostMeta = Record<string, unknown>;

/** What a network's settings module gives `validateMeta`: the keys it owns and its two levels of rules. */
export interface NetworkRules {
  /** Meta keys with a rule on this network; any other key sent with a post is dropped. */
  knownKeys: readonly string[];
  /** Shape rules: they hold for drafts too. */
  validate(meta: PostMeta, type: ContentType): RuleViolation[];
  /** What must be set before the post is scheduled or published; null when nothing is missing. */
  required(meta: PostMeta, type: ContentType): RuleViolation | null;
}

export const NO_RULES: NetworkRules = {knownKeys: [], validate: () => [], required: () => null};
