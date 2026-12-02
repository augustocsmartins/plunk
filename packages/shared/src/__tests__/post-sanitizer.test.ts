import {describe, expect, it} from 'vitest';

import {displayTextFor, sanitizeContent} from '../post-sanitizer.js';

// Ported from TryPost: tests/Feature/Services/Social/ContentSanitizerTest.php (the plain-text networks and Telegram; X, LinkedIn,
// Mastodon, Discord and Google Business have no channel in Plunk).
describe('plain text networks', () => {
  it('strips the markup, turns paragraphs, breaks and list items into lines', () => {
    expect(sanitizeContent('<p>Hello <strong>world</strong></p>', 'INSTAGRAM')).toBe('Hello world');
    expect(sanitizeContent('<p>First paragraph</p><p>Second paragraph</p>', 'THREADS')).toBe('First paragraph\nSecond paragraph');
    expect(sanitizeContent('Line one<br>Line two', 'FACEBOOK')).toBe('Line one\nLine two');
    expect(sanitizeContent('<ul><li>Item one</li><li>Item two</li></ul>', 'PINTEREST')).toContain('- Item one');
    expect(sanitizeContent('Just plain text', 'YOUTUBE')).toBe('Just plain text');
  });

  it('decodes entities once, and a less-than typed as text survives', () => {
    expect(sanitizeContent('Tom &amp; Jerry &lt;3', 'THREADS')).toBe('Tom & Jerry <3');
    expect(sanitizeContent('Tom &amp;amp; Jerry', 'THREADS')).toBe('Tom &amp; Jerry');
    expect(displayTextFor('I <3 TryPost\nprice < 10 and > 5', 'TELEGRAM')).toBe('I <3 TryPost\nprice < 10 and > 5');
    expect(displayTextFor('I <3 TryPost\nprice < 10 and > 5', 'THREADS')).toBe('I <3 TryPost\nprice < 10 and > 5');
  });

  it('returns an empty string for empty content on every network', () => {
    for (const network of ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'] as const) expect(sanitizeContent('', network)).toBe('');
  });
});

describe('telegram html', () => {
  it('keeps the allowed tags and renames strong and em', () => {
    expect(sanitizeContent('<p>Hello <strong>world</strong> and <em>you</em></p>', 'TELEGRAM')).toBe('Hello <b>world</b> and <i>you</i>');
  });

  it('strips the other tags but keeps links', () => {
    expect(sanitizeContent('<div>see <a href="https://example.com">link</a></div><script>x</script>', 'TELEGRAM')).toBe('see <a href="https://example.com">link</a>\nx');
  });

  it('escapes bare ampersands and a typed less-than for its parser', () => {
    expect(sanitizeContent('Tom &amp; Jerry & friends', 'TELEGRAM')).toBe('Tom &amp; Jerry &amp; friends');
    expect(sanitizeContent('I <3 TryPost & co', 'TELEGRAM')).toBe('I &lt;3 TryPost &amp; co');
  });

  it('drops anchors without an href', () => {
    expect(sanitizeContent('<p>see <a>bare</a> and <a href="https://x.com">link</a></p>', 'TELEGRAM')).toBe('see bare and <a href="https://x.com">link</a>');
  });

  it('preserves @mentions as plain text', () => {
    expect(sanitizeContent('<p>Hey @durov and @PlunkBot</p>', 'TELEGRAM')).toBe('Hey @durov and @PlunkBot');
  });

  it('measures a limit against the rendered text, not the markup', () => {
    const content = Array.from({length: 900}, () => 'a').join(' & ');
    expect(displayTextFor(content, 'TELEGRAM')).toBe(content);
    expect(sanitizeContent('Tom & Jerry', 'TELEGRAM')).toContain('&amp;');
    expect(displayTextFor('Tom & Jerry', 'TELEGRAM')).toBe('Tom & Jerry');
  });
});
