import {describe, expect, it} from 'vitest';

import {image} from '../__fixtures__';
import {
  brandedChange,
  disabledInteractionsPatch,
  discloseChange,
  exceedsMaxDuration,
  hasBrandToggle,
  isSelfOnlyDisabled,
  promotionalTitle,
  tiktokPrivacyOptions,
  videoDurationSec,
} from '../tiktokSettings';

const info = (extra: Record<string, unknown> = {}) => ({creator_nickname: null, creator_username: null, creator_avatar_url: null, privacy_level_options: [], comment_disabled: false, duet_disabled: false, stitch_disabled: false, max_video_post_duration_sec: null, ...extra}) as never;
const clip = (duration?: number) => ({id: 'v1', url: 'https://m.test/v1.mp4', type: 'video' as const, mime_type: 'video/mp4', meta: duration === undefined ? {} : {duration}});

// Ported from TryPost: resources/js/components/posts/editor/TikTokSettings.vue (the rules it computes) and ComposerNetworkSettings.vue (the video length).
describe('the visibility choices', () => {
  it('are the creator\'s own when TikTok gave them, without the ones TikTok does not know', () => {
    expect(tiktokPrivacyOptions(info({privacy_level_options: ['PUBLIC_TO_EVERYONE', 'EVERYONE', 'SELF_ONLY']}))).toEqual(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']);
  });

  it('fall back to all four when TikTok gave none, or could not be asked', () => {
    const all = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];
    expect(tiktokPrivacyOptions(info())).toEqual(all);
    expect(tiktokPrivacyOptions(null)).toEqual(all);
  });

  it('show "Only me" disabled while Branded content is on, and only then', () => {
    expect(isSelfOnlyDisabled('SELF_ONLY', {brand_content_toggle: true})).toBe(true);
    expect(isSelfOnlyDisabled('SELF_ONLY', {brand_organic_toggle: true})).toBe(false);
    expect(isSelfOnlyDisabled('PUBLIC_TO_EVERYONE', {brand_content_toggle: true})).toBe(false);
  });

  it('are cleared, with the reason, when Branded content is turned on over "Only me"', () => {
    expect(brandedChange(true, {privacy_level: 'SELF_ONLY'})).toEqual({patch: {brand_content_toggle: true, privacy_level: null}, cleared: true});
    expect(brandedChange(true, {privacy_level: 'PUBLIC_TO_EVERYONE'})).toEqual({patch: {brand_content_toggle: true}, cleared: false});
    expect(brandedChange(false, {privacy_level: 'SELF_ONLY'})).toEqual({patch: {brand_content_toggle: false}, cleared: false});
  });
});

describe('the interactions', () => {
  it('turned off in TikTok are forced off in the post, and only when they were on', () => {
    expect(disabledInteractionsPatch(info({comment_disabled: true, duet_disabled: true}), {allow_comments: true, allow_duet: true, allow_stitch: true})).toEqual({allow_comments: false, allow_duet: false});
    expect(disabledInteractionsPatch(info({stitch_disabled: true}), {allow_comments: true})).toEqual({});
    expect(disabledInteractionsPatch(null, {allow_comments: true})).toEqual({});
  });
});

describe('the disclosure', () => {
  it('clears its two choices when it is turned off', () => {
    expect(discloseChange(false)).toEqual({disclose: false, brand_organic_toggle: false, brand_content_toggle: false});
    expect(discloseChange(true)).toEqual({disclose: true});
  });

  it('labels the post "Paid partnership" for branded content and "Promotional content" otherwise', () => {
    expect(promotionalTitle({brand_content_toggle: true, brand_organic_toggle: true})).toBe('Your photo/video will be labeled as "Paid partnership".');
    expect(promotionalTitle({brand_organic_toggle: true})).toBe('Your photo/video will be labeled as "Promotional content".');
    expect(hasBrandToggle({})).toBe(false);
    expect(hasBrandToggle({brand_organic_toggle: true})).toBe(true);
  });
});

describe('the length of the video', () => {
  it('is the first video\'s duration rounded up, or none', () => {
    expect(videoDurationSec([image('i1'), clip(10.2)])).toBe(11);
    expect(videoDurationSec([image('i1')])).toBeNull();
    expect(videoDurationSec([clip()])).toBeNull();
    expect(videoDurationSec(undefined)).toBeNull();
  });

  it('is over the limit only when both are known and the video is longer', () => {
    expect(exceedsMaxDuration(61, info({max_video_post_duration_sec: 60}))).toBe(true);
    expect(exceedsMaxDuration(60, info({max_video_post_duration_sec: 60}))).toBe(false);
    expect(exceedsMaxDuration(61, info())).toBe(false);
    expect(exceedsMaxDuration(null, info({max_video_post_duration_sec: 60}))).toBe(false);
  });
});
