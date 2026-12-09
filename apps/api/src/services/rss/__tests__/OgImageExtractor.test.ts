/** TryPost `OgImageExtractorTest`. */
import {describe, expect, it} from 'vitest';

import {extractOgImage} from '../OgImageExtractor.js';

const page = (...metas: string[]) => `<html><head>${metas.join('')}</head><body></body></html>`;

describe('extractOgImage', () => {
  it('reads og:image before twitter:image and decodes entities', () => {
    expect(extractOgImage(page('<meta name="twitter:image" content="https://t.example.com/t.jpg">', '<meta property="og:image" content="https://cdn.example.com/a.jpg?x=1&amp;y=2">'), 'https://example.com/p')).toBe('https://cdn.example.com/a.jpg?x=1&y=2');
  });
  it('falls back to twitter:image', () => {
    expect(extractOgImage(page('<meta name="twitter:image" content="https://t.example.com/t.jpg">'), 'https://example.com/p')).toBe('https://t.example.com/t.jpg');
  });
  it('resolves a relative image against the page url', () => {
    expect(extractOgImage(page('<meta property="og:image" content="/img/cover.png">'), 'https://example.com/blog/post')).toBe('https://example.com/img/cover.png');
  });
  it('drops insecure and unusable images', () => {
    expect(extractOgImage(page('<meta property="og:image" content="http://example.com/a.jpg">', '<meta property="og:image" content="data:image/png;base64,AAAA">', '<meta property="og:image" content="  ">'), 'https://example.com/p')).toBeNull();
  });
  it('falls back to twitter:image when og:image is unusable', () => {
    expect(extractOgImage(page('<meta property="og:image" content="http://example.com/a.jpg">', '<meta name="twitter:image:src" content="https://t.example.com/t.jpg">'), 'https://example.com/p')).toBe('https://t.example.com/t.jpg');
  });
  it('returns null for pages without og tags and for broken html', () => {
    expect(extractOgImage(page('<meta name="description" content="x">'), 'https://example.com/')).toBeNull();
    expect(extractOgImage('<<<not html', 'https://example.com/')).toBeNull();
    expect(extractOgImage('   ', 'https://example.com/')).toBeNull();
  });
});
