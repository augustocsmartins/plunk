import {INSTAGRAM_AUTHORIZATION_SCOPES, INSTAGRAM_REQUIRED_SCOPES} from './InstagramAdapter.js';
import {FACEBOOK_DEFAULT_SCOPES, INSTAGRAM_FACEBOOK_DEFAULT_SCOPES} from './InstagramFacebookOAuth.js';
import {PINTEREST_DEFAULT_SCOPES, PINTEREST_FEATURE_SCOPES, PINTEREST_REQUIRED_SCOPES} from './PinterestAdapter.js';
import {THREADS_DEFAULT_SCOPES} from './ThreadsAdapter.js';
import {TIKTOK_DEFAULT_SCOPES, TIKTOK_FEATURE_SCOPES} from './TikTokAdapter.js';
import {YOUTUBE_DEFAULT_SCOPES, YOUTUBE_FEATURE_SCOPES, YOUTUBE_SCOPE} from './YouTubeAdapter.js';

/** What Plunk does on a channel that needs the account to have granted a scope. */
export type GatedFeature =
  | 'publish'
  | 'thread_replies'
  | 'followers'
  | 'post_insights'
  | 'post_insights_extended'
  | 'post_history'
  | 'facebook_reel_cover';

export const GATED_FEATURES: readonly GatedFeature[] = [
  'publish', 'thread_replies', 'followers', 'post_insights', 'post_insights_extended', 'post_history', 'facebook_reel_cover',
];

/** A read Plunk skips quietly without its scope: the data is only thinner, so the channel is never told to reconnect for it. */
const OPTIONAL_READS: ReadonlySet<GatedFeature> = new Set(['post_insights_extended']);

export type ChannelVariant = 'instagram' | 'instagram-facebook' | 'facebook' | 'threads' | 'tiktok' | 'youtube' | 'pinterest' | 'telegram';

/** Each requirement is a list of alternatives: any one of them meets it. */
type Requirement = readonly string[];
type Permissions = Partial<Record<GatedFeature, readonly Requirement[]>>;

interface VariantConfig {
  permissions: Permissions;
  /** What connecting needs besides the publish scopes. */
  required: readonly Requirement[];
  /** What the connect asks for when the install lists none. */
  defaults: readonly string[];
}

const single = (scopes: readonly string[]): Requirement[] => scopes.map(scope => [scope]);

const VARIANTS: Record<ChannelVariant, VariantConfig> = {
  instagram: {
    permissions: {
      publish: [['instagram_business_content_publish']],
      thread_replies: [['instagram_business_manage_comments'], ['instagram_business_basic']],
      followers: [['instagram_business_basic']],
      post_insights: [['instagram_business_basic'], ['instagram_business_manage_insights']],
      post_history: [['instagram_business_basic']],
    },
    required: single(INSTAGRAM_REQUIRED_SCOPES),
    defaults: INSTAGRAM_AUTHORIZATION_SCOPES,
  },
  'instagram-facebook': {
    permissions: {
      publish: [['instagram_content_publish']],
      thread_replies: [['instagram_manage_comments'], ['instagram_basic'], ['pages_read_engagement']],
      followers: [['instagram_basic'], ['pages_read_engagement']],
      post_insights: [['instagram_basic'], ['instagram_manage_insights'], ['pages_read_engagement']],
      post_history: [['instagram_basic']],
    },
    required: single(['pages_show_list', 'pages_read_engagement', 'instagram_basic']),
    defaults: INSTAGRAM_FACEBOOK_DEFAULT_SCOPES,
  },
  facebook: {
    permissions: {
      publish: [['pages_manage_posts']],
      followers: [['pages_read_engagement']],
      post_insights: [['pages_read_engagement']],
      post_insights_extended: [['read_insights']],
      post_history: [['pages_read_engagement']],
      facebook_reel_cover: [['pages_read_user_content'], ['pages_manage_engagement']],
    },
    required: single(['pages_show_list', 'pages_read_engagement']),
    defaults: FACEBOOK_DEFAULT_SCOPES,
  },
  threads: {
    permissions: {
      publish: [['threads_content_publish']],
      thread_replies: [['threads_manage_replies']],
      followers: [['threads_basic'], ['threads_manage_insights']],
      post_insights: [['threads_basic'], ['threads_manage_insights']],
      post_history: [['threads_basic']],
    },
    required: single(['threads_basic']),
    defaults: THREADS_DEFAULT_SCOPES,
  },
  tiktok: {
    permissions: {
      publish: single(TIKTOK_FEATURE_SCOPES.publish),
      followers: single(TIKTOK_FEATURE_SCOPES.followers),
      post_insights: single(TIKTOK_FEATURE_SCOPES.post_insights),
      post_history: single(TIKTOK_FEATURE_SCOPES.post_history),
    },
    required: single(['user.info.basic']),
    defaults: TIKTOK_DEFAULT_SCOPES,
  },
  youtube: {
    permissions: {
      publish: [YOUTUBE_FEATURE_SCOPES.publish],
      followers: [YOUTUBE_FEATURE_SCOPES.followers],
      post_insights: [YOUTUBE_FEATURE_SCOPES.post_insights],
      post_insights_extended: [YOUTUBE_FEATURE_SCOPES.post_insights_extended],
      post_history: [YOUTUBE_FEATURE_SCOPES.post_history],
    },
    required: [YOUTUBE_SCOPE.UPLOAD, YOUTUBE_SCOPE.READ],
    defaults: YOUTUBE_DEFAULT_SCOPES,
  },
  pinterest: {
    permissions: {
      publish: single(PINTEREST_FEATURE_SCOPES.publish),
      followers: single(PINTEREST_FEATURE_SCOPES.followers),
      post_insights: single(PINTEREST_FEATURE_SCOPES.post_insights),
      post_history: single(PINTEREST_FEATURE_SCOPES.post_history),
    },
    required: single(PINTEREST_REQUIRED_SCOPES),
    defaults: PINTEREST_DEFAULT_SCOPES,
  },
  // The bot is administrator of the chat: there is no scope to lack.
  telegram: {permissions: {}, required: [], defaults: []},
};

const ENV_SCOPES: Partial<Record<ChannelVariant, {name: string; separator: RegExp}>> = {
  facebook: {name: 'FACEBOOK_SCOPES', separator: /,/},
  'instagram-facebook': {name: 'INSTAGRAM_FACEBOOK_SCOPES', separator: /,/},
  threads: {name: 'THREADS_SCOPES', separator: /[\s,]+/},
  tiktok: {name: 'TIKTOK_SCOPES', separator: /[\s,]+/},
  youtube: {name: 'YOUTUBE_SCOPES', separator: /[\s,]+/},
  pinterest: {name: 'PINTEREST_SCOPES', separator: /[\s,]+/},
};

/** The copy of a feature a channel lacking it is shown: templates the dashboard translates and fills with the network. */
const MESSAGES = {
  publish: {
    message: "Plunk can't publish to {network} on this channel yet. Reconnect it and allow Plunk to publish.",
    memberMessage: "Plunk can't publish to {network} on this channel yet. A workspace admin needs to reconnect it.",
  },
  insights: {
    message: "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.",
    memberMessage: "To show this channel's insights, a workspace admin needs to reconnect it.",
  },
  thread_replies: {
    message: 'To publish replies on {network}, reconnect this channel and allow Plunk to post them.',
    memberMessage: 'To publish replies on {network}, a workspace admin needs to reconnect this channel.',
  },
  facebook_reel_cover: {
    message: 'To add a cover to Reels on {network}, reconnect this channel and allow Plunk to set it.',
    memberMessage: 'To add a cover to Reels on {network}, a workspace admin needs to reconnect this channel.',
  },
} as const;

export interface PermissionMessage {
  message: string;
  memberMessage: string;
}

export type MissingPermissions = Partial<Record<GatedFeature, PermissionMessage>>;

export interface PermissionSubject {
  platform: string;
  metaLogin?: string | null;
  scopes?: unknown;
}

function grantOf(subject: PermissionSubject): string[] | null {
  const scopes = subject.scopes;
  if (!Array.isArray(scopes) || scopes.length === 0) return null;
  return scopes.filter((scope): scope is string => typeof scope === 'string');
}

const unmet = (granted: readonly string[], requirements: readonly Requirement[]): string[] =>
  requirements.filter(alternatives => !alternatives.some(scope => granted.includes(scope))).map(alternatives => alternatives[0]!);

/**
 * The one map of what each network needs the account to have granted before Plunk can do something on a channel.
 * Connect, publishing, analytics and the UI all read it; unknown scopes are never read as missing.
 */
export class ChannelPermissions {
  static variantOf(subject: PermissionSubject): ChannelVariant | null {
    switch (subject.platform) {
      case 'INSTAGRAM': return subject.metaLogin === 'UNIFIED' ? 'instagram-facebook' : 'instagram';
      case 'FACEBOOK': return 'facebook';
      case 'THREADS': return 'threads';
      case 'TIKTOK': return 'tiktok';
      case 'YOUTUBE': return 'youtube';
      case 'PINTEREST': return 'pinterest';
      case 'TELEGRAM': return 'telegram';
      default: return null;
    }
  }

  /** The feature's requirements as the map holds them. */
  static scopes(variant: ChannelVariant, feature: GatedFeature): Requirement[] {
    return [...(VARIANTS[variant].permissions[feature] ?? [])];
  }

  /** The install's scope list for the network (comma or space separated), undefined when unset or blank. */
  static configuredScopes(variant: ChannelVariant): string[] | undefined {
    const source = ENV_SCOPES[variant];
    const list = source ? process.env[source.name]?.split(source.separator).map(scope => scope.trim()).filter(Boolean) : undefined;
    return list?.length ? [...new Set(list)] : undefined;
  }

  /**
   * The scopes the network's connect asks for: the install's list (or the default), always with what connecting and
   * publishing need, so a list that leaves one out turns an optional feature off and never breaks a connect or a
   * publish. A requirement any listed alternative meets adds nothing; else its first alternative is asked for.
   */
  static requestedScopes(variant: ChannelVariant, configured: readonly string[] | undefined = this.configuredScopes(variant)): string[] {
    const config = VARIANTS[variant];
    const list = configured?.length ? configured : config.defaults;
    return [...new Set([...list, ...unmet(list, [...(config.permissions.publish ?? []), ...config.required])])];
  }

  /** Whether the feature is on for the network: every scope it needs is one the connect asks for. */
  static enabled(variant: ChannelVariant, feature: GatedFeature, configured?: readonly string[]): boolean {
    return this.missingFrom(this.requestedScopes(variant, configured), variant, feature).length === 0;
  }

  /** The features that are off for the network, for the composer to hide. */
  static disabledFeatures(variant: ChannelVariant, configured?: readonly string[]): GatedFeature[] {
    return GATED_FEATURES.filter(feature => !this.enabled(variant, feature, configured));
  }

  /**
   * The feature's scopes a grant lacks, each requirement named by its first alternative. An empty grant lacks them all:
   * the connect refusal reads the grant a login reported, the publish job reads the stored grant the same strict way.
   */
  static missingFrom(granted: readonly string[], variant: ChannelVariant, feature: GatedFeature): string[] {
    return unmet(granted, this.scopes(variant, feature));
  }

  /** The first scope of the feature the account's stored grant lacks, else null (an unknown grant lacks none). */
  static missingScope(subject: PermissionSubject, feature: GatedFeature): string | null {
    const variant = this.variantOf(subject);
    const granted = grantOf(subject);
    if (!variant || !granted) return null;
    return this.missingFrom(granted, variant, feature)[0] ?? null;
  }

  /** Whether the account's stored grant lacks a scope of the feature. */
  static lacks(subject: PermissionSubject, feature: GatedFeature): boolean {
    return this.missingScope(subject, feature) !== null;
  }

  /** Whether Plunk may use the feature on the channel: it is on and the grant holds its scopes. */
  static permits(subject: PermissionSubject, feature: GatedFeature): boolean {
    const variant = this.variantOf(subject);
    return variant !== null && this.enabled(variant, feature) && !this.lacks(subject, feature);
  }

  /** Whether the account lacks a scope of a feature that is on: a feature that is off asks nobody to reconnect. */
  private static requiresReconnect(subject: PermissionSubject, feature: GatedFeature): boolean {
    const variant = this.variantOf(subject);
    return variant !== null && this.enabled(variant, feature) && this.lacks(subject, feature);
  }

  /** The first of the features an operation uses that the channel lacks a scope for. */
  static blockingFeature(subject: PermissionSubject | null, uses: readonly GatedFeature[]): GatedFeature | null {
    if (!subject) return null;
    return GATED_FEATURES.find(feature => uses.includes(feature) && this.requiresReconnect(subject, feature)) ?? null;
  }

  /**
   * Every feature that is on and the account lacks a scope for, keyed by feature, with the copy it is shown.
   * Optional reads are left out: without them the data is only thinner.
   */
  static missing(subject: PermissionSubject): MissingPermissions {
    const result: MissingPermissions = {};
    for (const feature of GATED_FEATURES) {
      if (!OPTIONAL_READS.has(feature) && this.requiresReconnect(subject, feature)) result[feature] = this.messages(feature);
    }
    return result;
  }

  static messages(feature: GatedFeature): PermissionMessage {
    const key = feature === 'publish' || feature === 'thread_replies' || feature === 'facebook_reel_cover' ? feature : 'insights';
    return {...MESSAGES[key]};
  }

  /** The message shown when a feature requires reconnecting the channel. */
  static reconnectMessage(network: string, feature: GatedFeature, canManageAccounts = true): string {
    const messages = this.messages(feature);
    return (canManageAccounts ? messages.message : messages.memberMessage).replaceAll('{network}', network);
  }
}
