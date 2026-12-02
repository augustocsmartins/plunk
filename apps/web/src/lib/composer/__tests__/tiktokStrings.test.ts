import {describe, expect, it} from 'vitest';

import ptBR from '../../i18n/locales/pt-BR.json';
import {TIKTOK_PRIVACY_LABELS, TIKTOK_STRINGS} from '../tiktokSettings';

// Ported from TryPost: tests/Feature/TikTokI18nStringsTest.php. TikTok's app review reads these words, so they are held to the wording it expects.
describe('the English wording of the TikTok posting screen', () => {
  it('matches what the app reviewer expects', () => {
    expect(TIKTOK_STRINGS.privacy_placeholder).toBe('Select who can view this post');
    expect(TIKTOK_STRINGS.interaction_disabled_by_creator).toBe('Turned off in your TikTok account settings');
    expect(TIKTOK_STRINGS.processing_hint).toBe('After publishing, it may take a few minutes for the content to process and appear on your TikTok profile.');
    expect(TIKTOK_STRINGS.compliance_incomplete).toBe('You need to indicate if your content promotes yourself, a third party, or both.');
    expect(TIKTOK_STRINGS.private_disabled_branded).toBe('Branded content visibility cannot be set to private.');
    expect(TIKTOK_STRINGS.promotional_organic_title).toBe('Your photo/video will be labeled as "Promotional content".');
    expect(TIKTOK_STRINGS.promotional_paid_title).toBe('Your photo/video will be labeled as "Paid partnership".');
    expect(TIKTOK_STRINGS.compliance_agree).toBe("By posting, you agree to TikTok's");
    expect(TIKTOK_STRINGS.compliance_music_usage).toBe('Music Usage Confirmation');
    expect(TIKTOK_STRINGS.compliance_branded_policy).toBe('Branded Content Policy');
  });

  it('has a Portuguese translation for every text of the panel, keeping its placeholders', () => {
    const english = [...Object.values(TIKTOK_STRINGS), ...Object.values(TIKTOK_PRIVACY_LABELS), 'Following', 'For You', 'Photo', 'original sound - {name}'];
    const dictionary = ptBR as Record<string, string>;
    expect(english.filter(text => dictionary[text] === undefined)).toEqual([]);
    for (const text of english) {
      const params = [...text.matchAll(/\{(\w+)\}/g)].map(match => match[0]).sort();
      expect([...dictionary[text]!.matchAll(/\{(\w+)\}/g)].map(match => match[0]).sort(), text).toEqual(params);
    }
  });
});
