/**
 * How a post names the channel it goes to (TryPost `Post::display_name`, `display_username`, `notificationLabel`): the live
 * account first, then the snapshot the post keeps once the account is deleted, then the network's label.
 */
const NETWORK_LABELS: Record<string, string> = {
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook Page',
  THREADS: 'Threads',
  TIKTOK: 'TikTok',
  YOUTUBE: 'YouTube Shorts',
  PINTEREST: 'Pinterest',
  TELEGRAM: 'Telegram',
};

export interface NamedPost {
  platform: string | null;
  platformName: string | null;
  platformUsername: string | null;
  socialAccount: {displayName: string | null; username: string | null} | null;
}

export const networkLabelOf = (platform: string | null): string => (platform ? (NETWORK_LABELS[platform.toUpperCase()] ?? platform) : '');

/** `SocialAccount::accountDisplayName`: the display name, else the username, else the network's label. */
export const accountDisplayName = (account: {displayName: string | null; username: string | null}, platform: string | null): string =>
  account.displayName || account.username || networkLabelOf(platform);

export function postDisplayName(post: NamedPost): string | null {
  if (post.socialAccount) return accountDisplayName(post.socialAccount, post.platform);
  return post.platformName ?? (post.platform ? networkLabelOf(post.platform) : null);
}

export const postDisplayUsername = (post: NamedPost): string | null => post.socialAccount?.username ?? post.platformUsername;

/** "Facebook Page (@handle)" for e-mails: username first, then the display name; just the network's label when neither is set; empty without a channel. */
export function notificationLabel(post: NamedPost): string {
  if (!post.platform) return '';
  const label = networkLabelOf(post.platform);
  const identifier = postDisplayUsername(post) || post.socialAccount?.displayName || post.platformName;
  return !identifier || identifier === label ? label : `${label} (@${identifier})`;
}
