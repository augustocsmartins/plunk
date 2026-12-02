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
  | {kind: 'followers' | 'discovery' | 'backfill' | 'metrics'; socialAccountId: string};

export interface RssJobData {
  kind: 'poll-sweep' | 'fetch-feed';
  feedId?: string;
}

export interface RepurposeJobData {
  kind: 'poll-sweep' | 'poll-source' | 'process-item';
  repurposeId?: string;
  itemId?: string;
}

export interface WebhookJobData {
  kind: 'deliver' | 'retention-sweep';
  webhookLogId?: string;
}

export interface NotificationJobData {
  kind: 'send';
  type: string;
  userId: string;
  subjectId: string;
}
