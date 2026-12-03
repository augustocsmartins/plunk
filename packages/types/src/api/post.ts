export type PostStatusValue = 'draft' | 'pending_approval' | 'scheduled' | 'publishing' | 'published' | 'failed';
export type PostPublishStatusValue = 'pending' | 'publishing' | 'retrying' | 'pending_review' | 'published' | 'failed' | 'rejected' | 'deleted';
export type PostScheduleModeValue = 'queue' | 'custom';
export type PostQueuePosition = 'next' | 'top';
export type PostScheduleActionValue = 'draft' | 'publish_now' | 'queue_next' | 'queue_top' | 'reschedule';
/** What a write did to the post: `finalized` means it can no longer be edited and nothing was changed. */
export type PostWriteAction = 'publishing' | 'scheduled' | 'pending_approval' | 'finalized' | null;

/** A media item as `posts.media` stores it (the keys the composer keeps). */
export interface PostMediaItem {
  id: string;
  path: string;
  url: string;
  type: 'image' | 'video' | 'document';
  mime_type: string;
  original_filename: string;
  size: number;
  meta?: Record<string, unknown>;
  source?: string;
  source_meta?: Record<string, unknown>;
}

export interface PostDto {
  id: string;
  workspaceId: string;
  postGroupId: string | null;
  userId: string | null;
  content: string | null;
  media: PostMediaItem[];
  status: PostStatusValue;
  scheduleMode: PostScheduleModeValue | null;
  createdVia: 'web' | 'mcp' | 'api' | 'repurpose' | null;
  origin: 'plunk' | 'network';
  scheduledAt: string | null;
  publishedAt: string | null;
  socialAccountId: string | null;
  publishStatus: PostPublishStatusValue;
  platform: string | null;
  contentType: string | null;
  platformName: string | null;
  platformUsername: string | null;
  platformAvatar: string | null;
  meta: Record<string, unknown>;
  platformPostId: string | null;
  platformUrl: string | null;
  errorMessage: string | null;
  labelIds: string[];
  /** Approval (stage 6): who asked, when, who approved and, for a queue request, where it goes in the queue. */
  approvalRequestedAt: string | null;
  approvalRequestedBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  approvalQueuePosition: 'next' | 'top' | null;
  /** The rule of a recurring post (stage 6), or null. */
  recurrence: PostRecurrenceDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface PostRecurrenceDto {
  interval: number;
  frequency: 'day' | 'week' | 'month' | 'year';
  /** Occurrences still to be scheduled after this post. */
  remaining: number;
  /** The series' first occurrence in the channel zone; null on the first post of a series. */
  originAt: string | null;
  /** The occurrence a publish-now consumed. */
  anchorAt: string | null;
}

export interface QueueTimelineItem {
  type: 'post' | 'slot';
  at: string;
  channelId: string;
  postId: string | null;
}

export interface QueueTimelineDay {
  date: string;
  items: QueueTimelineItem[];
}
