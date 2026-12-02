import {describe, expect, it} from 'vitest';

import {isTikTokPrivacyLevel, TIKTOK_BRANDED_CONTENT_POLICY_URL, TIKTOK_MUSIC_USAGE_URL, TIKTOK_PRIVACY_LEVELS} from '../index.js';

// Ported from TryPost: tests/Unit/Enums/TikTok/PrivacyLevelTest.php.
describe('the TikTok privacy levels', () => {
  it('match the Content Posting API values, in the order the composer lists them', () => {
    expect([...TIKTOK_PRIVACY_LEVELS]).toEqual(['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY']);
  });

  it('are told from anything else', () => {
    for (const level of TIKTOK_PRIVACY_LEVELS) expect(isTikTokPrivacyLevel(level)).toBe(true);
    for (const value of ['EVERYONE', '', null, undefined, 1]) expect(isTikTokPrivacyLevel(value)).toBe(false);
  });

  it('link the two pages TikTok requires the posting screen to show', () => {
    expect(TIKTOK_MUSIC_USAGE_URL).toBe('https://www.tiktok.com/legal/page/global/music-usage-confirmation/en');
    expect(TIKTOK_BRANDED_CONTENT_POLICY_URL).toBe('https://www.tiktok.com/legal/page/global/bc-policy/en');
  });
});
