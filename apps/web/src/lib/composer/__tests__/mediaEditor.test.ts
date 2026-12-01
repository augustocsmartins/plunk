import {describe, expect, it} from 'vitest';

import {
  blankMediaEdit,
  canTagMore,
  clampTag,
  coverCropPresetFor,
  coverNeedsRender,
  createMediaEdit,
  editorTabsFor,
  hasEditChanges,
  hasMetaChanges,
  needsFrameCapture,
  newCoverImage,
  normalizeTagUsername,
  presetValuesFor,
  rulesFor,
  savedCoverSource,
  storedCoverSource,
  USER_TAGS_MAX,
  withEditedMeta,
} from '../mediaEditor';
import type {MediaItem} from '../types';

const image = (extra: Partial<MediaItem> = {}): MediaItem => ({id: 'i1', url: 'https://m.test/i1.jpg', type: 'image', mime_type: 'image/jpeg', original_filename: 'i1.jpg', ...extra});
const video = (extra: Partial<MediaItem> = {}): MediaItem => ({id: 'v1', url: 'https://m.test/v1.mp4', type: 'video', mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {duration: 12, ...extra.meta}, ...extra});

// Adapted from TryPost: MediaEditorTest.php (the rules the editor applies; pointer and canvas steps go to the manual script).
describe('which tabs an item offers', () => {
  it('an Instagram feed post offers Edit, Alt Text and Tag People on an image', () => {
    expect(editorTabsFor(image(), rulesFor(['instagram_feed']))).toEqual(['edit', 'alt', 'tags']);
  });

  it('a Story image offers Edit and alt text, not people tags beyond what its type allows', () => {
    const tabs = editorTabsFor(image(), rulesFor(['instagram_story']));
    expect(tabs[0]).toBe('edit');
  });

  it('a reel video gets a Thumbnail tab and, where its network accepts it, alt text written by hand', () => {
    const tabs = editorTabsFor(video(), rulesFor(['instagram_reel']));
    expect(tabs).toContain('thumbnail');
    expect(tabs).not.toContain('tags');
    expect(tabs).not.toContain('edit');
  });

  it('a GIF, a PDF and an item of no network offer no editor', () => {
    expect(editorTabsFor(image({mime_type: 'image/gif', original_filename: 'a.gif'}), rulesFor(['instagram_feed']))).toEqual([]);
    expect(editorTabsFor({id: 'd', url: 'x.pdf', type: 'document', mime_type: 'application/pdf'}, rulesFor(['instagram_feed']))).toEqual([]);
    expect(editorTabsFor(image(), rulesFor([]))).toEqual(['edit']);
  });

  it('unknown post types are skipped', () => {
    expect(rulesFor(['', 'nope', 'instagram_feed'])).toHaveLength(1);
  });
});

describe('crop presets and the cover frame', () => {
  it('one post type shows its own presets; several (or none) show the defaults', () => {
    const feed = rulesFor(['instagram_feed']);
    expect(presetValuesFor(feed, ['1:1'])).toEqual(feed[0]!.cropPresets);
    expect(presetValuesFor(rulesFor(['instagram_feed', 'instagram_reel']), ['1:1'])).toEqual(['1:1']);
    expect(presetValuesFor([], ['1:1'])).toEqual(['1:1']);
  });

  it('a Reel cover is framed at 9:16', () => {
    expect(coverCropPresetFor(rulesFor(['instagram_reel']))).toBe('9:16');
    expect(coverCropPresetFor([])).toBe('9:16');
  });
});

describe('what an edit saves', () => {
  it('alt text is trimmed and a blank one is removed', () => {
    const edit = {...createMediaEdit(image({meta: {alt_text: 'old'}}), '9:16'), altText: '  A red door  '};
    expect(withEditedMeta(image({meta: {alt_text: 'old'}}), edit, null).meta?.alt_text).toBe('A red door');
    expect(withEditedMeta(image({meta: {alt_text: 'old'}}), {...edit, altText: '   '}, null).meta).not.toHaveProperty('alt_text');
  });

  it('people tagged on an Instagram image are saved with their position, and removing one keeps the others', () => {
    const tags = [{username: 'ana', x: 0.2, y: 0.3}, {username: 'bia', x: 0.7, y: 0.4}];
    const edit = {...blankMediaEdit(), userTags: tags};
    expect(withEditedMeta(image(), edit, null).meta?.user_tags).toEqual(tags);
    expect(withEditedMeta(image(), {...edit, userTags: tags.slice(1)}, null).meta?.user_tags).toEqual([tags[1]]);
    expect(withEditedMeta(image({meta: {user_tags: tags}}), {...edit, userTags: []}, null).meta).not.toHaveProperty('user_tags');
  });

  it('a tag can be moved to a new position and stays inside the image', () => {
    expect(clampTag({username: 'ana', x: 1.4, y: -0.2})).toEqual({username: 'ana', x: 1, y: 0});
  });

  it('accepts at most 20 tags and checks the username like Instagram', () => {
    expect(USER_TAGS_MAX).toBe(20);
    expect(canTagMore(Array.from({length: 19}, (_, i) => ({username: `u${i}`, x: 0, y: 0})))).toBe(true);
    expect(canTagMore(Array.from({length: 20}, (_, i) => ({username: `u${i}`, x: 0, y: 0})))).toBe(false);
    expect(normalizeTagUsername(' @ana.b_c ')).toBe('ana.b_c');
    expect(normalizeTagUsername('not valid!')).toBeNull();
    expect(normalizeTagUsername('')).toBeNull();
  });

  it('a video saves its frame time rounded, as a frame cover', () => {
    const edit = {...createMediaEdit(video(), '9:16'), coverOffsetMs: 3456.7};
    const saved = withEditedMeta(video(), edit, null);
    expect(saved.meta).toMatchObject({cover_offset_ms: 3457});
    expect(saved.meta?.cover).toBeUndefined();
  });

  it('a video takes an uploaded image as its cover', () => {
    const cover = image({id: 'c1'});
    const edit = {...createMediaEdit(video(), '9:16'), coverSource: 'image' as const, coverImage: newCoverImage(cover.url, cover, null, '9:16')};
    expect(withEditedMeta(video(), edit, cover).meta).toMatchObject({cover, cover_source: 'image'});
  });

  it('switching a reel back to a video frame saves the frame time and drops the image', () => {
    const item = video({meta: {duration: 12, cover: image({id: 'c1'}), cover_source: 'image', cover_offset_ms: 1000}});
    const edit = {...createMediaEdit(item, '9:16'), coverImage: null, coverSource: 'frame' as const, coverOffsetMs: 2500};
    const saved = withEditedMeta(item, edit, null);
    expect(saved.meta).toMatchObject({cover_offset_ms: 2500, cover_source: 'frame'});
    expect(saved.meta?.cover).toBeUndefined();
  });

  it('picking image over a frame cover without uploading one keeps the saved cover and source', () => {
    const item = video({meta: {duration: 12, cover: image({id: 'c1'}), cover_source: 'image'}});
    const edit = {...createMediaEdit(item, '9:16'), coverImage: null, coverSource: 'image' as const};
    expect(savedCoverSource(edit, item)).toBe('image');
    expect(hasMetaChanges(edit, item)).toBe(false);
  });

  it('a cover sent without its source is an uploaded image', () => {
    expect(storedCoverSource(video({meta: {cover: image({id: 'c'})}}))).toBe('image');
    expect(storedCoverSource(video())).toBe('frame');
  });

  it('a stored cover of another ratio needs a new crop; a new file always does', () => {
    const wide = {...newCoverImage('u', image({id: 'c'}), null, '9:16'), natural: {width: 1600, height: 900}};
    const tall = {...newCoverImage('u', image({id: 'c'}), null, '9:16'), natural: {width: 900, height: 1600}};
    expect(coverNeedsRender(wide)).toBe(true);
    expect(coverNeedsRender(tall)).toBe(false);
    expect(coverNeedsRender(newCoverImage('u', null, new File(['x'], 'c.png'), '9:16'))).toBe(true);
  });

  it('a network with no frame time (YouTube) gets the picked frame as a screenshot; one that takes the time alone does not', () => {
    const edit = {...createMediaEdit(video(), '9:16'), coverOffsetMs: 4000};
    expect(needsFrameCapture(video(), edit, rulesFor(['instagram_reel']))).toBe(false);
    expect(needsFrameCapture(image(), edit, [])).toBe(false);
  });

  it('knows when nothing changed', () => {
    const item = image({meta: {alt_text: 'x'}});
    expect(hasEditChanges(createMediaEdit(item, '9:16'), item)).toBe(false);
    expect(hasEditChanges({...createMediaEdit(item, '9:16'), altText: 'y'}, item)).toBe(true);
    expect(hasEditChanges({...createMediaEdit(item, '9:16'), quarterTurns: 1}, item)).toBe(true);
  });
});
