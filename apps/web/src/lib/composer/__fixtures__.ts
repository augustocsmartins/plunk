import type {ComposerAccount, MediaItem} from './types';

export const account = (id: string, platform: ComposerAccount['platform'], overrides: Partial<ComposerAccount> = {}): ComposerAccount => ({
  id,
  platform,
  display_name: `${platform} ${id}`,
  username: id,
  display_label: `${platform} ${id}`,
  handle_label: `@${id}`,
  avatar_url: null,
  has_posting_schedule: true,
  timezone: 'America/Sao_Paulo',
  posting_schedule: null,
  live: platform === 'INSTAGRAM',
  meta_login: platform === 'INSTAGRAM' ? 'INSTAGRAM' : null,
  max_content_length: platform === 'INSTAGRAM' ? 2200 : 500,
  max_hashtags: platform === 'INSTAGRAM' ? 5 : null,
  content_types: platform === 'INSTAGRAM' ? ['instagram_feed', 'instagram_reel', 'instagram_story'] : [`${platform.toLowerCase()}_post`],
  missing_permissions: {},
  ...overrides,
});

export const image = (id: string, extra: Partial<MediaItem> = {}): MediaItem => ({id, url: `https://m.test/${id}.jpg`, type: 'image', mime_type: 'image/jpeg', original_filename: `${id}.jpg`, ...extra});
