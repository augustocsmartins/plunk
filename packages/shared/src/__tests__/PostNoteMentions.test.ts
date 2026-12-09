import {describe, expect, it} from 'vitest';

import {extractNoteMentions, isSingleEmoji, noteMentionsEveryone, noteParts, noteToPlainText, withoutMentionsOutside} from '../post-note-mentions.js';

const ANA = '0a1b2c3d-0000-4000-8000-00000000000a';
const BIA = '0a1b2c3d-0000-4000-8000-00000000000b';

// Ported from TryPost: tests/Unit/PostNoteMentionsTest.php.
describe('PostNoteMentions', () => {
  const body = `Oi @[user:${ANA}] e @[everyone], ver com @[user:${BIA.toUpperCase()}]: ok`;

  it('splits a note into its text, its people and everyone, in order and with nothing lost', () => {
    const parts = noteParts(body, [{id: ANA, name: 'Ana'}, {id: BIA, name: 'Bia'}]);
    expect(parts.map(part => part.type)).toEqual(['text', 'mention', 'text', 'everyone', 'text', 'mention', 'text']);
    expect(parts.map(part => (part.type === 'text' ? part.text : part.type === 'everyone' ? '@[everyone]' : `@[user:${part.id}]`)).join('')).toBe(body.replace(BIA.toUpperCase(), BIA));
    expect(extractNoteMentions(body)).toEqual([ANA, BIA]);
    expect(noteMentionsEveryone(body)).toBe(true);
    expect(noteMentionsEveryone('plain')).toBe(false);
  });

  it('carries the name of the person a mention names, or null once they are gone', () => {
    expect(noteParts(`@[user:${ANA}]`, [])).toEqual([{type: 'mention', id: ANA, name: null}]);
    expect(noteParts(`@[user:${ANA}]`, [{id: ANA, name: 'Ana'}])).toEqual([{type: 'mention', id: ANA, name: 'Ana'}]);
    expect(noteToPlainText(body, [{id: ANA, name: 'Ana'}], 'all', 'unknown')).toBe('Oi @Ana e @all, ver com @unknown: ok');
  });

  it('drops the mentions of people who do not see the post', () => {
    expect(withoutMentionsOutside(`a @[user:${ANA}] b @[user:${BIA}] c @[everyone]`, [ANA])).toBe(`a @[user:${ANA}] b  c @[everyone]`);
  });

  it('accepts exactly one emoji', () => {
    for (const ok of ['👍', '❤️', '👍🏽', '🇧🇷', '1️⃣', '👨‍👩‍👧', '🎉']) expect(isSingleEmoji(ok), ok).toBe(true);
    for (const bad of ['', 'a', '👍👍', 'ok 👍', '1', 12, null, '👍a']) expect(isSingleEmoji(bad), String(bad)).toBe(false);
  });
});
