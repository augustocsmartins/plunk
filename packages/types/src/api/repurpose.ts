/** Repurpose: videos published on a source account are replicated onto other channels (stage 6, block G; TryPost `Repurpose*` resources). */

export type RepurposeStatus = 'draft' | 'active' | 'paused' | 'disabled';
export type RepurposeSourceFormat = 'reel' | 'video' | 'story';
export type RepurposePublishMode = 'publish' | 'draft';
export type RepurposePauseReason = 'source_removed' | 'source_unavailable' | 'no_destinations';
export type RepurposeItemStatus = 'pending' | 'processing' | 'published' | 'drafted' | 'skipped' | 'failed';
export type RepurposeItemReason = 'published_via_plunk' | 'media_url_missing' | 'download_failed' | 'post_creation_failed' | 'no_usable_destinations';

export interface RepurposeDestination {
  social_account_id: string;
  content_type: string;
  meta?: Record<string, unknown> | null;
}

export interface RepurposeDto {
  id: string;
  source_social_account_id: string | null;
  source_format: RepurposeSourceFormat;
  publish_mode: RepurposePublishMode;
  destinations: RepurposeDestination[];
  status: RepurposeStatus;
  paused_reason: RepurposePauseReason | null;
  activated_at: string | null;
  last_polled_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface RepurposeItemDto {
  id: string;
  source_media_id: string;
  source_permalink: string | null;
  source_created_at: string | null;
  status: RepurposeItemStatus;
  reason: RepurposeItemReason | null;
  error: string | null;
  created_at: string;
  /** The status of each post this item replicated. */
  posts: Array<{id: string; status: string; social_account_id: string | null}>;
}

export interface RepurposeSourceFormatDto {
  value: RepurposeSourceFormat;
  platforms: string[];
}
