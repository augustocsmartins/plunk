/**
 * Stage 6 queue payloads (results, RSS, repurpose, webhooks, notifications) and the post event bus.
 */

/** Events the post services emit (TryPost webhook event names, `INV-A 2.1`). */
export const POST_EVENT_TYPES = [
  'post.created',
  'post.scheduled',
  'post.unscheduled',
  'post.published',
  'post.deleted_on_network',
  'post.restored',
  'post.failed',
  'post.deleted',
] as const;
export type PostEventType = (typeof POST_EVENT_TYPES)[number];

export interface PostEventPayload {
  type: PostEventType;
  workspaceId: string;
  postId: string;
  socialAccountId: string | null;
  occurredAt: string;
}

/** Jobs of the `analytics` queue. Per-account jobs carry the account; the scheduled sweeps carry nothing. */
export type AnalyticsJobData =
  | {kind: 'followers-sweep' | 'discovery-sweep' | 'metrics-sweep' | 'day-close' | 'recovery-sweep'}
  | {kind: 'followers' | 'discovery' | 'backfill' | 'metrics'; socialAccountId: string; attempt?: number}
  /** Carries the latest follower count over a day without an observation. `date` is a UTC `YYYY-MM-DD`. */
  | {kind: 'finalize'; socialAccountId: string; date: string}
  /** One post's metrics for one observation day (`date`, UTC); `baseline` reads a post outside the 30-day window once. */
  | {kind: 'publication-metrics'; publicationId: string; date: string; attempt?: number; baseline?: boolean}
  /** A report export too large for the request: built in the worker and stored (D2 of the plan). */
  | {kind: 'insights-export'; exportId: string};

export interface RssJobData {
  kind: 'poll-sweep' | 'fetch-feed' | 'fetch-item-image';
  feedId?: string;
  itemId?: string;
  /** Minutes between fetches of one feed (the sweep carries the configured value). */
  intervalMinutes?: number;
}

export interface RepurposeJobData {
  kind: 'poll-sweep' | 'poll-source' | 'process-item';
  repurposeId?: string;
  /** A source account is polled once for every repurpose that watches it. */
  socialAccountId?: string;
  itemId?: string;
}

export interface WebhookJobData {
  kind: 'deliver' | 'retention-sweep';
  webhookLogId?: string;
  /** A replay delivers even when the webhook is not enabled. */
  force?: boolean;
}

export interface SendNotificationJobData {
  kind: 'send';
  type: string;
  userId: string;
  /** The post, note or channel the notification is about. */
  subjectId: string;
  /** What the type needs besides the subject (the kind of approval notice, the number of posts at risk). */
  data?: Record<string, string | number>;
}

export type NotificationJobData = SendNotificationJobData | {kind: 'retention-sweep'};
