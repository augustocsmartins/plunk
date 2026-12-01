/**
 * Workflow entry throttle: `throttle` on a workflow, the same option as `delivery.throttle`
 * on POST /v1/send, applied to entering the workflow.
 */

/** A workflow's throttle as the API returns and accepts it */
export interface WorkflowThrottle {
  /** At most one entry per window, e.g. "24h"; null means once per key value */
  window: string | null;
  /** Field the window is counted separately for, e.g. "event.orgId"; null counts per contact */
  key: string | null;
}

/** Why a contact did not enter a workflow */
export type WorkflowEntryRefusal =
  | {reason: 'already-entered'}
  | {reason: 'in-progress'}
  | {reason: 'throttled'; nextAllowedAt: Date | null};

/** A workflow's throttle after the request is parsed */
export interface WorkflowThrottleOptions {
  /** Window length in seconds; null holds each key value forever */
  windowSeconds: number | null;
  /** Field path counted separately; null counts per contact */
  key: string | null;
}

export const INSTAGRAM_WORKFLOW_TRIGGER_TYPE = 'INSTAGRAM';
export const INSTAGRAM_TRIGGER_SOURCES = ['COMMENT', 'DM', 'STORY_REPLY'] as const;
export const INSTAGRAM_WORKFLOW_STEP_TYPES = [
  'INSTAGRAM_DM',
  'INSTAGRAM_PUBLIC_REPLY',
  'INSTAGRAM_FOLLOW_GATE',
] as const;
export const INSTAGRAM_WORKFLOW_WAIT_EVENTS = ['instagram.postback', 'instagram.seen'] as const;

export type InstagramTriggerSource = (typeof INSTAGRAM_TRIGGER_SOURCES)[number];
export type InstagramWorkflowStepType = (typeof INSTAGRAM_WORKFLOW_STEP_TYPES)[number];

export type InstagramCommentScope = {type: 'POST'; mediaId: string} | {type: 'ANY'} | {type: 'NEXT_REEL'};
export type InstagramKeywordMatch =
  {mode: 'WHOLE_WORD'; keywords: string[]} | {mode: 'PARTIAL'; keywords: string[]} | {mode: 'ANY_TEXT'};

export interface InstagramWorkflowTriggerConfig {
  socialAccountId: string;
  sources: InstagramTriggerSource[];
  commentScope?: InstagramCommentScope;
  match: InstagramKeywordMatch;
}

export interface InstagramWorkflowTrigger {
  triggerType: typeof INSTAGRAM_WORKFLOW_TRIGGER_TYPE;
  triggerConfig: InstagramWorkflowTriggerConfig;
}

/** The message metadata shared by the DM and Story reply webhook paths. */
export interface InstagramMessageTriggerMetadata {
  mid: string;
  reply_to?: {mid?: string; story?: {id?: string; url?: string}};
}

export interface InstagramMessageTrigger {
  source: 'DM' | 'STORY_REPLY';
  sourceEventKey: string;
}

export interface InstagramWorkflowLink {
  label: string;
  url: string;
}

export interface InstagramWorkflowButton {
  label: string;
}

export interface InstagramDmStepConfig {
  text: string;
  button?: InstagramWorkflowButton;
  links?: InstagramWorkflowLink[];
}

export interface InstagramPublicReplyStepConfig {
  variations: string[];
}

export interface InstagramFollowGateStepConfig {
  text: string;
  button: InstagramWorkflowButton;
}

export type InstagramWorkflowStep =
  | {type: 'INSTAGRAM_DM'; config: InstagramDmStepConfig}
  | {type: 'INSTAGRAM_PUBLIC_REPLY'; config: InstagramPublicReplyStepConfig}
  | {type: 'INSTAGRAM_FOLLOW_GATE'; config: InstagramFollowGateStepConfig};

export interface InstagramWaitForEventStepConfig {
  scope: 'instagram';
  eventName: (typeof INSTAGRAM_WORKFLOW_WAIT_EVENTS)[number];
  /** Seconds. Zero or omitted waits with no time limit. */
  timeout?: number;
}

export interface InstagramFollowUpDelayStepConfig {
  mode: 'duration';
  amount: number;
  unit: 'minutes';
}
