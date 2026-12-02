import type {SocialNetwork} from '@plunk/shared';

/** A media item as the composer keeps it (TryPost `types/media.ts`); `original` is composer-only and never sent. */
export interface MediaItem {
  id: string;
  url: string;
  path?: string;
  type?: 'image' | 'video' | 'document';
  mime_type?: string;
  original_filename?: string;
  size?: number;
  upload_token?: string | null;
  created_at?: string;
  source?: string;
  source_meta?: Record<string, unknown>;
  original?: MediaItem;
  meta?: {
    width?: number;
    height?: number;
    duration?: number;
    alt_text?: string;
    user_tags?: Array<{username: string; x: number; y: number}>;
    cover_offset_ms?: number;
    cover?: MediaItem;
    cover_source?: 'frame' | 'image';
    [key: string]: unknown;
  };
}

/** A connected channel as the composer lists it (`ComposerAccount`). */
export interface ComposerAccount {
  id: string;
  platform: SocialNetwork;
  display_name: string;
  username: string;
  display_label: string;
  handle_label: string;
  avatar_url: string | null;
  has_posting_schedule: boolean;
  timezone: string;
  posting_schedule?: unknown;
  /** Whether the network publishes (`ComposerChannelData.live`, from `NETWORKS_ENABLED`). */
  live: boolean;
  /** TikTok and Pinterest settings read the channel's own account data, which the composer waits for (`ComposerChannelData.waitsForLiveData`). */
  waits_for_live_data?: boolean;
  meta_login?: 'INSTAGRAM' | 'FACEBOOK' | null;
  max_content_length: number;
  max_hashtags: number | null;
  content_types: string[];
  missing_permissions: Record<string, {message: string; memberMessage: string}>;
}

export interface DestinationDraft {
  social_account_id: string;
  content_type: string;
  meta: Record<string, unknown>;
  content?: string;
  media?: MediaItem[];
}

export type QueuePosition = 'next' | 'top';
export type CompositionStatus = 'draft' | 'scheduled' | 'publishing';

/** What the composer submits (`PostComposition`): the body of `POST workspaces/:id/posts`. */
export interface PostComposition {
  content: string;
  media: MediaItem[];
  scheduled_at: string | null;
  queue?: QueuePosition | null;
  queue_slot?: string;
  status: CompositionStatus;
  label_ids: string[];
  destinations: DestinationDraft[];
}

export interface ComposerInitialPost {
  id?: string;
  content: string;
  media: MediaItem[];
  scheduled_at: string | null;
  status: string;
  schedule_mode?: 'queue' | 'custom' | null;
  queue_position?: QueuePosition | null;
  social_account_id: string;
  content_type?: string;
  meta: Record<string, unknown>;
  label_ids: string[];
}

export interface ComposerInitialDraft {
  content: string;
  media: MediaItem[];
  scheduled_at: string | null;
  label_ids: string[];
}

/** What one network keeps of its own once the text is customized; `media_edits` holds the shared media as the editor changed it. */
export type DestinationOverride = Partial<Pick<DestinationDraft, 'content' | 'media' | 'content_type' | 'meta'> & {media_edits: MediaItem[]}>;

export interface NetworkGroup {
  key: string;
  platform: SocialNetwork;
  accounts: ComposerAccount[];
  anchor: ComposerAccount;
}

export type ComposerScheduleMode = QueuePosition | 'now' | 'custom';
