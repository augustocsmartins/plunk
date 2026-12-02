import {afterEach, describe, expect, it, vi} from 'vitest';

import {ChannelPermissions, GATED_FEATURES, type GatedFeature} from '../ChannelPermissions.js';
import {FACEBOOK_DEFAULT_SCOPES} from '../InstagramFacebookOAuth.js';
import {YOUTUBE_SCOPE} from '../YouTubeAdapter.js';

const account = (platform: string, scopes: string[] | null, metaLogin?: string) => ({platform, scopes, metaLogin: metaLogin ?? 'INSTAGRAM'});
const threads = (scopes: string[] | null) => account('THREADS', scopes);

afterEach(() => vi.unstubAllEnvs());

describe('ChannelPermissions configuration', () => {
  it('by default every feature a network gates is on', () => {
    for (const variant of ['instagram', 'instagram-facebook', 'threads', 'tiktok', 'youtube', 'pinterest'] as const) {
      expect(ChannelPermissions.disabledFeatures(variant), variant).not.toContain('publish');
    }
    expect(ChannelPermissions.disabledFeatures('threads')).toEqual([]);
    expect(ChannelPermissions.disabledFeatures('tiktok')).toEqual([]);
    expect(ChannelPermissions.disabledFeatures('telegram')).toEqual([]);
    // As in TryPost, the default Facebook consent asks for read_insights and the reel cover scopes.
    expect(ChannelPermissions.disabledFeatures('facebook')).toEqual([]);
    expect(ChannelPermissions.configuredScopes('facebook')).toBeUndefined();
    expect(FACEBOOK_DEFAULT_SCOPES).toEqual(expect.arrayContaining(['public_profile', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'read_insights', 'business_management', 'pages_read_user_content', 'pages_manage_engagement']));
  });

  it('each network needs exactly these scopes for each feature', () => {
    expect(ChannelPermissions.scopes('threads', 'publish')).toEqual([['threads_content_publish']]);
    expect(ChannelPermissions.scopes('threads', 'thread_replies')).toEqual([['threads_manage_replies']]);
    expect(ChannelPermissions.scopes('threads', 'followers')).toEqual([['threads_basic'], ['threads_manage_insights']]);
    expect(ChannelPermissions.scopes('instagram', 'publish')).toEqual([['instagram_business_content_publish']]);
    expect(ChannelPermissions.scopes('instagram', 'thread_replies')).toEqual([['instagram_business_manage_comments'], ['instagram_business_basic']]);
    expect(ChannelPermissions.scopes('instagram', 'post_insights')).toEqual([['instagram_business_basic'], ['instagram_business_manage_insights']]);
    expect(ChannelPermissions.scopes('instagram-facebook', 'publish')).toEqual([['instagram_content_publish']]);
    expect(ChannelPermissions.scopes('instagram-facebook', 'followers')).toEqual([['instagram_basic'], ['pages_read_engagement']]);
    expect(ChannelPermissions.scopes('facebook', 'publish')).toEqual([['pages_manage_posts']]);
    expect(ChannelPermissions.scopes('facebook', 'post_insights_extended')).toEqual([['read_insights']]);
    expect(ChannelPermissions.scopes('facebook', 'facebook_reel_cover')).toEqual([['pages_read_user_content'], ['pages_manage_engagement']]);
    expect(ChannelPermissions.scopes('tiktok', 'followers')).toEqual([['user.info.stats']]);
    expect(ChannelPermissions.scopes('pinterest', 'post_insights')).toEqual([['pins:read'], ['boards:read']]);
    expect(ChannelPermissions.scopes('youtube', 'publish')).toEqual([[...YOUTUBE_SCOPE.UPLOAD]]);
    expect(ChannelPermissions.scopes('youtube', 'post_insights_extended')).toEqual([[...YOUTUBE_SCOPE.ANALYTICS]]);
    expect(ChannelPermissions.scopes('telegram', 'publish')).toEqual([]);
  });

  it('a network scopes env is read comma or space separated, and a blank one falls back to the default', () => {
    vi.stubEnv('THREADS_SCOPES', 'threads_basic threads_content_publish,threads_manage_insights');
    expect(ChannelPermissions.configuredScopes('threads')).toEqual(['threads_basic', 'threads_content_publish', 'threads_manage_insights']);
    vi.stubEnv('THREADS_SCOPES', '   ');
    expect(ChannelPermissions.configuredScopes('threads')).toBeUndefined();
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list, pages_manage_posts');
    expect(ChannelPermissions.configuredScopes('facebook')).toEqual(['pages_show_list', 'pages_manage_posts']);
    vi.stubEnv('INSTAGRAM_FACEBOOK_SCOPES', 'instagram_basic,instagram_content_publish');
    expect(ChannelPermissions.configuredScopes('instagram-facebook')).toEqual(['instagram_basic', 'instagram_content_publish']);
    expect(ChannelPermissions.configuredScopes('instagram')).toBeUndefined();
    expect(ChannelPermissions.configuredScopes('telegram')).toBeUndefined();
  });

  it('every network in a workspace has its own variant, and unknown ones gate nothing', () => {
    expect(ChannelPermissions.variantOf({platform: 'INSTAGRAM', metaLogin: 'INSTAGRAM'})).toBe('instagram');
    expect(ChannelPermissions.variantOf({platform: 'INSTAGRAM', metaLogin: 'UNIFIED'})).toBe('instagram-facebook');
    expect(ChannelPermissions.variantOf({platform: 'THREADS'})).toBe('threads');
    expect(ChannelPermissions.variantOf({platform: 'SNAPCHAT'})).toBeNull();
    expect(ChannelPermissions.missing({platform: 'SNAPCHAT', scopes: ['x']})).toEqual({});
  });
});

describe('ChannelPermissions grants', () => {
  it('a channel without the scope a feature needs is held back from it and told so', () => {
    const without = threads(['threads_basic', 'threads_content_publish', 'threads_manage_insights']);
    const withScope = threads(['threads_basic', 'threads_content_publish', 'threads_manage_insights', 'threads_manage_replies']);
    expect(ChannelPermissions.blockingFeature(without, ['publish', 'thread_replies'])).toBe('thread_replies');
    expect(ChannelPermissions.missing(without)).toEqual({
      thread_replies: {message: "To publish replies on {network}, reconnect this channel and allow Plunk to post them.", memberMessage: 'To publish replies on {network}, a workspace admin needs to reconnect this channel.'},
    });
    expect(ChannelPermissions.blockingFeature(withScope, ['publish', 'thread_replies'])).toBeNull();
    expect(ChannelPermissions.missing(withScope)).toEqual({});
  });

  it('a feature the operation does not use never holds it back', () => {
    const without = threads(['threads_basic', 'threads_content_publish', 'threads_manage_insights']);
    expect(ChannelPermissions.blockingFeature(without, ['publish'])).toBeNull();
    expect(ChannelPermissions.blockingFeature(without, [])).toBeNull();
    expect(ChannelPermissions.blockingFeature(null, ['publish'])).toBeNull();
  });

  it('a channel lacking the publish scope is refused on the channel, with the network named', () => {
    const channel = threads(['threads_basic']);
    expect(ChannelPermissions.blockingFeature(channel, ['publish', 'thread_replies'])).toBe('publish');
    expect(ChannelPermissions.reconnectMessage('Threads', 'publish'))
      .toBe("Plunk can't publish to Threads on this channel yet. Reconnect it and allow Plunk to publish.");
  });

  it('publishing comes before replies, and the copy names the network', () => {
    expect(ChannelPermissions.blockingFeature(threads(['threads_basic']), ['thread_replies', 'publish'])).toBe('publish');
    expect(ChannelPermissions.reconnectMessage('Threads', 'thread_replies')).toBe('To publish replies on Threads, reconnect this channel and allow Plunk to post them.');
  });

  it('a member who cannot reconnect the channel is told who can', () => {
    expect(ChannelPermissions.reconnectMessage('Threads', 'publish', false))
      .toBe("Plunk can't publish to Threads on this channel yet. A workspace admin needs to reconnect it.");
  });

  it('a requirement of several scopes is lacking when any one is, and an alternative satisfies its requirement', () => {
    expect(ChannelPermissions.missingScope(account('THREADS', ['threads_basic']), 'followers')).toBe('threads_manage_insights');
    const youtube = account('YOUTUBE', [YOUTUBE_SCOPE.UPLOAD[3], YOUTUBE_SCOPE.READ[1]]);
    expect(ChannelPermissions.lacks(youtube, 'followers')).toBe(false);
    expect(ChannelPermissions.lacks(youtube, 'publish')).toBe(false);
    expect(ChannelPermissions.lacks(account('YOUTUBE', [YOUTUBE_SCOPE.READ[0]]), 'publish')).toBe(true);
  });

  it('every analytics feature a channel lacks is listed with the insights copy', () => {
    const channel = account('TIKTOK', ['user.info.basic', 'video.publish']);
    const missing = ChannelPermissions.missing(channel);
    expect(Object.keys(missing)).toEqual(['followers', 'post_insights', 'post_history']);
    expect(missing.followers).toEqual({
      message: "To show this channel's insights, reconnect it and allow Plunk to read insights on {network}.",
      memberMessage: "To show this channel's insights, a workspace admin needs to reconnect it.",
    });
  });

  it('unknown scopes, an unknown channel and a network that gates nothing hold nothing back', () => {
    expect(ChannelPermissions.blockingFeature(threads(null), ['publish', 'thread_replies'])).toBeNull();
    expect(ChannelPermissions.blockingFeature(threads([]), ['publish'])).toBeNull();
    expect(ChannelPermissions.missing(threads(null))).toEqual({});
    expect(ChannelPermissions.missing(account('TELEGRAM', ['anything']))).toEqual({});
    expect(ChannelPermissions.missing(account('TELEGRAM', null))).toEqual({});
  });

  it('a login reporting no scopes lacks every publish scope, while a stored grant that is unknown lacks none', () => {
    expect(ChannelPermissions.missingFrom([], 'threads', 'publish')).toEqual(['threads_content_publish']);
    expect(ChannelPermissions.missingFrom(['threads_content_publish'], 'threads', 'publish')).toEqual([]);
    expect(ChannelPermissions.missingFrom(['https://www.googleapis.com/auth/youtube'], 'youtube', 'followers')).toEqual([]);
    expect(ChannelPermissions.missingFrom([], 'youtube', 'followers')).toEqual([YOUTUBE_SCOPE.READ[0]]);
    expect(ChannelPermissions.missingScope(threads(null), 'publish')).toBeNull();
  });

  it('a channel is never told to reconnect for an optional read or a scope Plunk no longer asks for', () => {
    const facebook = account('FACEBOOK', ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_read_user_content', 'pages_manage_engagement']);
    const tiktok = account('TIKTOK', ['user.info.basic', 'video.publish']);
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts,read_insights,pages_read_user_content,pages_manage_engagement');
    expect(ChannelPermissions.lacks(facebook, 'post_insights_extended')).toBe(true);
    expect(ChannelPermissions.missing(facebook)).toEqual({});
    expect(Object.keys(ChannelPermissions.missing(tiktok))).toEqual(['followers', 'post_insights', 'post_history']);
    vi.stubEnv('TIKTOK_SCOPES', 'user.info.basic video.publish video.upload');
    expect(ChannelPermissions.missing(tiktok)).toEqual({});
  });

  it('a channel missing only analytics scopes is never held back from publishing', () => {
    expect(ChannelPermissions.blockingFeature(threads(['threads_basic', 'threads_content_publish']), ['publish'])).toBeNull();
    expect(ChannelPermissions.permits(threads(['threads_basic', 'threads_content_publish']), 'publish')).toBe(true);
  });

  it('publishing is always asked for, even when the env list leaves its scope out', () => {
    vi.stubEnv('TIKTOK_SCOPES', 'user.info.basic video.upload');
    expect(ChannelPermissions.requestedScopes('tiktok', ChannelPermissions.configuredScopes('tiktok'))).toEqual(['user.info.basic', 'video.upload', 'video.publish']);
    expect(ChannelPermissions.disabledFeatures('tiktok')).not.toContain('publish');
    const channel = account('TIKTOK', ['user.info.basic', 'video.upload']);
    expect(ChannelPermissions.blockingFeature(channel, ['publish'])).toBe('publish');
  });

  it('a publish requirement met by any of its alternatives adds nothing to the request', () => {
    const configured = [YOUTUBE_SCOPE.UPLOAD[1], YOUTUBE_SCOPE.READ[2]];
    expect(ChannelPermissions.requestedScopes('youtube', configured)).toEqual(configured);
  });

  it('a feature whose scopes the connect does not ask for is off: no warning and nothing to reconnect for', () => {
    vi.stubEnv('THREADS_SCOPES', 'threads_basic,threads_content_publish');
    const channel = threads(['threads_basic', 'threads_content_publish']);
    expect(ChannelPermissions.disabledFeatures('threads')).toEqual(['thread_replies', 'followers', 'post_insights']);
    expect(ChannelPermissions.permits(channel, 'post_insights')).toBe(false);
    expect(ChannelPermissions.permits(channel, 'post_history')).toBe(true);
    expect(ChannelPermissions.missing(channel)).toEqual({});
  });

  it('replies are off on a network whose connect does not ask for their scope', () => {
    vi.stubEnv('THREADS_SCOPES', 'threads_basic,threads_content_publish');
    expect(ChannelPermissions.enabled('threads', 'thread_replies')).toBe(false);
    expect(ChannelPermissions.blockingFeature(threads(['threads_basic', 'threads_content_publish']), ['publish', 'thread_replies'])).toBeNull();
    vi.stubEnv('THREADS_SCOPES', 'threads_basic,threads_content_publish,threads_manage_replies');
    expect(ChannelPermissions.enabled('threads', 'thread_replies')).toBe(true);
  });

  it('the facebook reel cover is on by default and off when the connect does not ask for its scopes', () => {
    expect(ChannelPermissions.enabled('facebook', 'facebook_reel_cover')).toBe(true);
    expect(ChannelPermissions.enabled('facebook', 'post_insights_extended')).toBe(true);
    expect(ChannelPermissions.disabledFeatures('facebook')).not.toContain('facebook_reel_cover');
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts');
    expect(ChannelPermissions.enabled('facebook', 'facebook_reel_cover')).toBe(false);
    expect(ChannelPermissions.disabledFeatures('facebook')).toContain('facebook_reel_cover');
  });

  it('a facebook reel with a cover needs the reel cover scopes when they are asked for, and nothing else does', () => {
    vi.stubEnv('FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,pages_manage_posts,pages_read_user_content,pages_manage_engagement');
    const without = account('FACEBOOK', ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts']);
    const withScopes = account('FACEBOOK', ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'pages_read_user_content', 'pages_manage_engagement']);
    expect(ChannelPermissions.blockingFeature(without, ['publish', 'facebook_reel_cover'])).toBe('facebook_reel_cover');
    expect(ChannelPermissions.reconnectMessage('Facebook', 'facebook_reel_cover'))
      .toBe('To add a cover to Reels on Facebook, reconnect this channel and allow Plunk to set it.');
    expect(ChannelPermissions.blockingFeature(without, ['publish'])).toBeNull();
    expect(ChannelPermissions.blockingFeature(withScopes, ['publish', 'facebook_reel_cover'])).toBeNull();
    expect(Object.keys(ChannelPermissions.missing(without))).toContain('facebook_reel_cover');
  });

  it('instagram first comments are on by default and can be turned off on each connection path', () => {
    expect(ChannelPermissions.enabled('instagram', 'thread_replies')).toBe(true);
    expect(ChannelPermissions.enabled('instagram-facebook', 'thread_replies')).toBe(true);
    vi.stubEnv('INSTAGRAM_FACEBOOK_SCOPES', 'pages_show_list,pages_read_engagement,instagram_basic,instagram_content_publish');
    expect(ChannelPermissions.enabled('instagram-facebook', 'thread_replies')).toBe(false);
    expect(ChannelPermissions.enabled('instagram', 'thread_replies')).toBe(true);
    const unified = account('INSTAGRAM', ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish'], 'UNIFIED');
    expect(Object.keys(ChannelPermissions.missing(unified))).not.toContain('thread_replies');
  });

  it('every feature reads one of the shared copies, with the network named in every template', () => {
    for (const feature of GATED_FEATURES as readonly GatedFeature[]) {
      const {message, memberMessage} = ChannelPermissions.messages(feature);
      expect(message.length).toBeGreaterThan(0);
      expect(memberMessage).toContain('workspace admin');
    }
    for (const feature of ['followers', 'post_insights', 'post_insights_extended', 'post_history'] as const) {
      expect(ChannelPermissions.messages(feature)).toEqual(ChannelPermissions.messages('followers'));
    }
    expect(ChannelPermissions.messages('publish').message).toContain('{network}');
    expect(ChannelPermissions.messages('thread_replies').message).toContain('{network}');
    expect(ChannelPermissions.messages('facebook_reel_cover').message).toContain('{network}');
    expect(ChannelPermissions.messages('followers').message).toContain('{network}');
  });
});
