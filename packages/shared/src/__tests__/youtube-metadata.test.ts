import {describe, expect, it} from 'vitest';

import {
  YOUTUBE_CATEGORIES,
  YOUTUBE_CATEGORY_LABELS,
  YOUTUBE_DEFAULT_CATEGORY,
  YOUTUBE_LICENSES,
  YOUTUBE_PRIVACY_STATUSES,
  youtubeDescription,
  youtubeDescriptionBytes,
  youtubeDescriptionViolation,
  youtubeTitle,
} from '../post-network-rules/youtube.js';

const MAX = 'posts.form.youtube.description_max';
const INVALID = 'posts.form.youtube.description_invalid';
const codeOf = (value: unknown): string | null => youtubeDescriptionViolation(value)?.code ?? null;

// Ported from TryPost: tests/Unit/Support/YouTubeDescriptionTest.php.
describe('the YouTube description', () => {
  it.each([
    ['absent', null, null],
    ['empty', '', null],
    ['ascii boundary', 'a'.repeat(5000), null],
    ['ascii overflow', 'a'.repeat(5001), MAX],
    ['accent boundary', 'é'.repeat(2500), null],
    ['accent overflow', `${'é'.repeat(2500)}a`, MAX],
    ['emoji boundary', '😀'.repeat(1250), null],
    ['emoji overflow', `${'😀'.repeat(1250)}a`, MAX],
    ['multiline url', 'Line one\n\nhttps://example.com\n#video', null],
    ['opening bracket', 'a < b', null],
    ['closing bracket', 'a > b', null],
    ['literal markup', '<p>Text about HTML</p>', null],
    ['invalid text (a lone surrogate)', 'a\uD800b', INVALID],
    ['non string', ['text'], INVALID],
  ])('validates text and byte limits: %s', (_name, text, expected) => {
    expect(codeOf(text)).toBe(expected);
  });

  it.each([
    ['null description', null, 'Title'],
    ['empty description', '', 'Title'],
    ['blank description', ' \n ', 'Title'],
    ['non-breaking spaces', '  ', 'Title'],
    ['invalid metadata type', ['invalid'], 'Title'],
    ['custom description', 'Custom', 'Custom'],
    ['surrounding whitespace', '  Custom\ntext  ', '  Custom\ntext  '],
  ])('resolves legacy and cleared metadata: %s', (_name, description, expected) => {
    expect(youtubeDescription({description}, 'Title')).toBe(expected);
  });

  it('resolves absent metadata and content', () => {
    expect(youtubeDescription(null, 'Title')).toBe('Title');
    expect(youtubeDescription({}, null)).toBe('');
    expect(youtubeDescription(undefined, undefined)).toBe('');
  });

  it('counts the UTF-8 bytes the way YouTube does', () => {
    expect(youtubeDescriptionBytes('aé😀')).toBe(1 + 2 + 4);
  });
});

// Ported from TryPost: tests/Unit/Enums/YouTube/CategoryTest.php.
describe('the YouTube categories, privacy and license', () => {
  it('lists the fixed category ids in display order, People & Blogs by default', () => {
    expect([...YOUTUBE_CATEGORIES]).toEqual(['2', '23', '27', '24', '20', '26', '1', '10', '25', '29', '22', '15', '28', '17', '19']);
    expect(YOUTUBE_DEFAULT_CATEGORY).toBe('22');
    expect(YOUTUBE_CATEGORY_LABELS['22']).toBe('People & Blogs');
  });

  it('has a label for every category', () => {
    for (const id of YOUTUBE_CATEGORIES) expect(YOUTUBE_CATEGORY_LABELS[id], id).toMatch(/\S/);
    expect(YOUTUBE_CATEGORY_LABELS['26']).toBe('Howto & Style');
  });

  it('matches the videos API values for privacy status and license', () => {
    expect([...YOUTUBE_PRIVACY_STATUSES]).toEqual(['public', 'unlisted', 'private']);
    expect([...YOUTUBE_LICENSES]).toEqual(['youtube', 'creativeCommon']);
  });
});

// Ported from TryPost: tests/Feature/Services/Social/YouTubePublisherTest.php (the title cases, which call YouTubeMetadata::title).
describe('the title a video goes out with', () => {
  it.each([
    ['single line', 'My awesome short video', 'My awesome short video'],
    ['keeps every sentence of the line', 'First sentence. Second part.\nSecond line', 'First sentence. Second part.'],
    ['first non-empty line', '\n\n  Title line  \nMore content here', 'Title line'],
    // A typed < or > is stored encoded (the text is HTML), so that is how a caption reaches the title.
    ['strips angle brackets', 'Video &lt;tips&gt; &amp; more', 'Video tips & more'],
    ['cuts at 100 characters', 'A'.repeat(200), 'A'.repeat(100)],
  ])('derives it from the first non-empty line: %s', (_name, content, expected) => {
    expect(youtubeTitle(null, content)).toBe(expected);
  });

  it('counts an accented title in characters, not bytes', () => {
    for (const pad of Array.from({length: 12}, (_, index) => index)) {
      const title = youtubeTitle(null, 'a'.repeat(pad) + 'ação '.repeat(30));
      expect(Array.from(title).length).toBeLessThanOrEqual(100);
      expect(title).not.toContain('\uFFFD');
    }
    const accented = 'ção'.repeat(40);
    expect(Buffer.byteLength(accented)).toBeGreaterThan(100);
    expect(youtubeTitle(null, accented)).toBe(Array.from(accented).slice(0, 100).join(''));
  });
});
