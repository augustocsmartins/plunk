import {describe, expect, it} from 'vitest';

import {facebookLinkPreviewUrl} from '../post-helpers.js';

// Ported from TryPost: tests/Unit/Support/FacebookLinkPreviewTest.php (the corpus the publisher and the editor must resolve alike;
// here both read this one function). null means the post goes out as plain text.
const CORPUS: Record<string, string | null> = {
  'no link here': null,
  'Read https://example.com/post today': 'https://example.com/post',
  'See https://example.com/post.': 'https://example.com/post',
  'See https://example.com/post).': 'https://example.com/post',
  'See https://www.facebook.com/page': null,
  'See https://m.facebook.com/page': null,
  'See https://facebook.com/events/1': null,
  'See https://FB.com/page': null,
  'See https://fb.me/abc': null,
  'See https://l.facebook.com/l.php?u=https://example.com': null,
  'See https://www.facebook.com/page and https://example.com/post.': 'https://example.com/post',
  'See https://notfacebook.com/post': 'https://notfacebook.com/post',
  'See https://example.com/a..': 'https://example.com/a.',
};

describe('facebook link preview', () => {
  it('picks the url the page feed will accept', () => {
    for (const [text, expected] of Object.entries(CORPUS)) expect(facebookLinkPreviewUrl(text), text).toBe(expected);
  });
});
