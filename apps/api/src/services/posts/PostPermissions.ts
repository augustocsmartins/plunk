import {ValidationError} from '../../exceptions/index.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';

const LABELS: Record<string, string> = {INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', THREADS: 'Threads', TIKTOK: 'TikTok', YOUTUBE: 'YouTube', PINTEREST: 'Pinterest', TELEGRAM: 'Telegram'};

/**
 * A scheduled post may only change its slot while its channel still has the scopes it needs to publish it (TryPost
 * `ChannelPermissions::ensureScheduledPostCanChange`): the refusal names the network and what to reconnect.
 */
export function ensureScheduledPostCanChange(
  channel: {platform: string; metaLogin?: string | null; scopes?: unknown},
  post: {meta: unknown},
  field = 'social_account_id',
  canManageAccounts = true,
): void {
  const meta = post.meta !== null && typeof post.meta === 'object' ? (post.meta as Record<string, unknown>) : {};
  const uses: Array<'publish' | 'thread_replies'> = ['publish'];
  if (Array.isArray(meta.thread_replies) && meta.thread_replies.length > 0) uses.push('thread_replies');
  const blocked = ChannelPermissions.blockingFeature(channel, uses);
  if (!blocked) return;
  const message = ChannelPermissions.reconnectMessage(LABELS[channel.platform] ?? channel.platform, blocked, canManageAccounts);
  throw new ValidationError([{field, message, code: `reconnect.${blocked}`}], message);
}
