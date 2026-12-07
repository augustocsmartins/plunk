/** Plain-text AI suggestions back into e-mail HTML: links are restored without ever nesting one anchor inside another. */
import {describe, expect, it} from 'vitest';

import {textToHtml} from '../emailAiText';

const LINKS = ['https://shop.example.com/faq', 'https://shop.example.com/d'];

describe('textToHtml', () => {
  it('turns a labelled placeholder and a bare placeholder into links', () => {
    expect(textToHtml('See [the FAQ]([[L1]]) or [[L2]]', LINKS)).toBe('<p>See <a href="https://shop.example.com/faq">the FAQ</a> or <a href="https://shop.example.com/d">https://shop.example.com/d</a></p>');
  });

  it('never nests a link: a bare placeholder inside a label becomes its destination as plain text', () => {
    const html = textToHtml('Read [see [[L2]] here]([[L1]]) now', LINKS);
    expect(html).toBe('<p>Read <a href="https://shop.example.com/faq">see https://shop.example.com/d here</a> now</p>');
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it('drops a bare placeholder inside a label when it has no destination', () => {
    expect(textToHtml('[see [[L9]] here]([[L1]])', LINKS)).toBe('<p><a href="https://shop.example.com/faq">see  here</a></p>');
  });

  it('escapes the destination written inside a label', () => {
    expect(textToHtml('[go [[L1]]]([[L2]])', ['https://x.example/?a=1&b=<2>', 'https://y.example'])).toBe('<p><a href="https://y.example">go https://x.example/?a=1&amp;b=&lt;2&gt;</a></p>');
  });
});
