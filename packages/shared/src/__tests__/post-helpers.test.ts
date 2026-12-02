import {describe, expect, it} from 'vitest';

import {
  blank,
  characterCount,
  clamp,
  countHashtags,
  displayLength,
  displayText,
  filled,
  firstUrl,
  isBlankText,
  isNumber,
  isString,
  keepFirstHashtags,
  plainText,
  transform,
} from '../post-helpers.js';

// Ported from TryPost: tests/Unit/Support/{HashtagsTest,UrlDetectorTest}.php and Unit/HelpersParityTest.php.
describe('countHashtags', () => {
  it.each([
    ['none', 'Plain caption', 0],
    ['six', 'Testing preview #reference https://example.com #a #b #c #d #e onlyX', 6],
    ['unicode', '#café #über', 2],
    ['digits only is not a tag', 'Top #1 and #2026', 0],
    ['digits with a letter', '#2026goals', 1],
    ['url fragment is not a tag', 'https://example.com/#section', 0],
    ['html entity is not a tag', 'Fish &#38; chips', 0],
    ['repeated tags all count', '#a #a #a', 3],
    ['start of text', '#first word', 1],
  ])('counts hashtags the way instagram links them: %s', (_name, text, expected) => {
    expect(countHashtags(text)).toBe(expected);
  });
});

describe('keepFirstHashtags', () => {
  it.each([
    ['under the limit', 'Launch #a #b', 5, 'Launch #a #b'],
    ['trailing extras', 'Launch #a #b #c #d #e #f #g', 5, 'Launch #a #b #c #d #e'],
    ['extras mid text', '#a #b day one #c\nmore text', 2, '#a #b day one\nmore text'],
    ['after punctuation', 'Go!#a (#b) #c', 1, 'Go!#a ()'],
    ['url fragments and digits stay', '#a https://example.com/#b #2026 #c', 1, '#a https://example.com/#b #2026'],
  ])('keeps only the first hashtags up to the limit: %s', (_name, text, limit, expected) => {
    expect(keepFirstHashtags(text, limit)).toBe(expected);
  });
});

describe('firstUrl', () => {
  it('finds the first url in text', () => expect(firstUrl('read https://example.com/article now')).toBe('https://example.com/article'));
  it('returns null when there is no url', () => expect(firstUrl('just some #text and @handle')).toBeNull());
  it('trims trailing sentence punctuation', () => expect(firstUrl('see https://example.com.')).toBe('https://example.com'));
  it('drops an unmatched closing paren but keeps a matched one', () => {
    expect(firstUrl('see https://example.com)')).toBe('https://example.com');
    expect(firstUrl('see https://en.wikipedia.org/wiki/Foo_(bar)')).toBe('https://en.wikipedia.org/wiki/Foo_(bar)');
  });
  it('returns the first of several urls', () => expect(firstUrl('https://a.com and https://b.com')).toBe('https://a.com'));
});

describe('characters', () => {
  it('counts one per code point, so an emoji is one', () => {
    expect(characterCount('a🎉b')).toBe(3);
    expect(displayLength('  hi\n\n\n\nthere  ')).toBe(characterCount('hi\n\nthere'));
  });
  it('collapses three or more line breaks and trims the edges', () => {
    expect(displayText('  \n\n\n\nx\n\n\n\ny  ')).toBe('x\n\ny');
  });
  it('treats invisible characters as blank text', () => {
    expect(isBlankText(' ​ ')).toBe(true);
    expect(isBlankText('a')).toBe(false);
  });
});

// Expected answers are Laravel's blank()/filled()/is_string()/is_int()||is_float()/transform() for the TryPost corpus.
describe('helpers agree with laravel on the TryPost corpus', () => {
  const corpus: Array<[unknown, {blank: boolean; string: boolean; number: boolean}]> = [
    [null, {blank: true, string: false, number: false}],
    ['', {blank: true, string: true, number: false}],
    [' ', {blank: true, string: true, number: false}],
    [' \t\n', {blank: true, string: true, number: false}],
    ['a', {blank: false, string: true, number: false}],
    [' a ', {blank: false, string: true, number: false}],
    ['0', {blank: false, string: true, number: false}],
    [0, {blank: false, string: false, number: true}],
    [1, {blank: false, string: false, number: true}],
    [-1, {blank: false, string: false, number: true}],
    [0.5, {blank: false, string: false, number: true}],
    [true, {blank: false, string: false, number: false}],
    [false, {blank: false, string: false, number: false}],
    [[], {blank: true, string: false, number: false}],
    [[null], {blank: false, string: false, number: false}],
    [[0], {blank: false, string: false, number: false}],
    [[''], {blank: false, string: false, number: false}],
    [{}, {blank: true, string: false, number: false}],
    [{a: null}, {blank: false, string: false, number: false}],
    [{a: 1}, {blank: false, string: false, number: false}],
  ];

  it.each(corpus.map((entry, i) => [i, entry[0], entry[1]] as const))('entry %i', (_i, value, expected) => {
    expect(blank(value)).toBe(expected.blank);
    expect(filled(value)).toBe(!expected.blank);
    expect(isString(value)).toBe(expected.string);
    expect(isNumber(value)).toBe(expected.number);
    expect(transform(value, () => 'changed', 'fallback')).toBe(expected.blank ? 'fallback' : 'changed');
  });

  it('clamps like Number::clamp()', () => {
    expect([[5, 1, 10], [-3, 1, 10], [42, 1, 10], [1, 1, 10], [10, 1, 10], [2.5, 0, 1]].map(([v, a, b]) => clamp(v!, a!, b!))).toEqual([
      5, 1, 10, 1, 10, 1,
    ]);
  });
});

// Ported from TryPost: tests/Unit/PlainTextParityTest.php. The corpus is the one in tests/fixtures/plain-text-corpus.json;
// expected values follow `ContentSanitizer::plainText()` (strip_tags + html_entity_decode, ENT_QUOTES | ENT_HTML5).
describe('plainText', () => {
  it.each([
    ['<b>Launch</b> &amp; links', 'Launch & links'],
    ['<p>Launch</p><ul><li>First<br>Second</li><li>Third</li></ul>', 'Launch\n- First\nSecond\n- Third'],
    ['First<br class="legacy">Second', 'FirstSecond'],
    ['<p>a<p>b', 'ab'],
    ['<div>One</div><h2>Two</h2><blockquote>Three</blockquote>', 'One\nTwo\nThree'],
    ['I <3 TryPost and price < 10 > 5', 'I <3 TryPost and price < 10 > 5'],
    ['&amp;lt; &lt;b&gt; &AMP;', '&lt; <b> &'],
    ['A &copy; &copycat; &notit;', 'A © &copycat; &notit;'],
    ['&#x1F389; &#65; &#X41; &#9; &#12; &#13; &#0; &#127; &#128;', '\u{1F389} A A \t \f &#13; &#0; &#127; &#128;'],
    ['&#xD800; &#xFDD0; &#xFFFE; &#x1FFFF; &#x10FFFF; &#x110000;', '&#xD800; &#xFDD0; &#xFFFE; &#x1FFFF; &#x10FFFF; &#x110000;'],
    ['  \n\n\n\nx\n\n\n\ny  ', 'x\n\ny'],
  ])('reads %j the way the server sends it', (input, expected) => {
    expect(plainText(input)).toBe(expected);
  });
});
