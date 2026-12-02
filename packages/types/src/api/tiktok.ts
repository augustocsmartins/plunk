/** What TikTok tells about a creator before a post goes out (`POST /post/publish/creator_info/query/`), as the composer and the API read it. */
export interface TikTokCreatorInfo {
  creator_nickname: string | null;
  creator_username: string | null;
  creator_avatar_url: string | null;
  /** The visibility choices this creator has, among the four the Content Posting API knows. Empty when the creator cannot post. */
  privacy_level_options: string[];
  comment_disabled: boolean;
  duet_disabled: boolean;
  stitch_disabled: boolean;
  /** The longest video this creator may post, in seconds. */
  max_video_post_duration_sec: number | null;
}

/** `GET workspaces/:id/social-channels/:accountId/tiktok-creator-info`: the info, and whether the creator can post at all. */
export interface TikTokCreatorInfoResponse extends TikTokCreatorInfo {
  can_post: boolean;
}
