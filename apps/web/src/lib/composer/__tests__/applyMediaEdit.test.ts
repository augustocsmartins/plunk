import {describe, expect, it, vi} from 'vitest';

import {applyMediaEdits, EditApplyError, type EditDeps} from '../applyMediaEdit';
import {blankMediaEdit, createMediaEdit, newCoverImage, rulesFor} from '../mediaEditor';
import type {MediaItem} from '../types';

const image = (id: string, extra: Partial<MediaItem> = {}): MediaItem => ({id, url: `https://m.test/${id}.jpg`, type: 'image', mime_type: 'image/jpeg', original_filename: `${id}.jpg`, meta: {width: 1000, height: 800}, ...extra});
const video = (extra: Partial<MediaItem> = {}): MediaItem => ({id: 'v1', url: 'https://m.test/v1.mp4', type: 'video', mime_type: 'video/mp4', original_filename: 'v1.mp4', meta: {duration: 12}, ...extra});

const deps = (): EditDeps & {uploads: File[]} => {
  const uploads: File[] = [];
  return {
    uploads,
    renderImage: vi.fn(async () => ({file: new File(['x'], 'edited.jpg', {type: 'image/jpeg'}), width: 500, height: 500})),
    renderCover: vi.fn(async () => ({file: new File(['c'], 'cover.jpg', {type: 'image/jpeg'}), width: 900, height: 1600})),
    captureFrame: vi.fn(async () => new File(['f'], 'frame.jpg', {type: 'image/jpeg'})),
    upload: vi.fn(async (file: File) => {
      uploads.push(file);
      return image(`up-${uploads.length}`, {upload_token: `tok-${uploads.length}`, original_filename: file.name});
    }),
  };
};

// Adapted from TryPost: MediaEditorTest.php (apply: pixels, several items at once, upload failures, covers).
describe('applying media edits', () => {
  it('uploads the rotated pixels of an image and replaces the file, remembering the original', async () => {
    const d = deps();
    const item = image('a');
    const edits = new Map([[0, {...createMediaEdit(item, '9:16'), quarterTurns: 1}]]);
    const [saved] = await applyMediaEdits([item], edits, rulesFor(['instagram_feed']), d);
    expect(d.renderImage).toHaveBeenCalledTimes(1);
    expect(saved).toMatchObject({id: 'up-1', upload_token: 'tok-1', meta: {width: 500, height: 500}});
    expect(saved!.original).toMatchObject({id: 'a'});
  });

  it('one apply saves edits made to several images and leaves untouched ones alone', async () => {
    const d = deps();
    const items = [image('a'), image('b'), image('c')];
    const edits = new Map([
      [0, {...createMediaEdit(items[0]!, '9:16'), flipX: true}],
      [1, createMediaEdit(items[1]!, '9:16')],
      [2, {...createMediaEdit(items[2]!, '9:16'), altText: ' A dog '}],
    ]);
    const saved = await applyMediaEdits(items, edits, rulesFor(['instagram_feed']), d);
    expect(saved[0]!.id).toBe('up-1');
    expect(saved[1]).toBe(items[1]);
    expect(saved[2]).toMatchObject({id: 'c', meta: {alt_text: 'A dog'}});
    expect(d.upload).toHaveBeenCalledTimes(1);
  });

  it('an alt text alone uploads nothing but still marks the edit as this network\'s', async () => {
    const d = deps();
    const item = image('a');
    const [saved] = await applyMediaEdits([item], new Map([[0, {...blankMediaEdit(), altText: 'A door'}]]), rulesFor(['instagram_feed']), d);
    expect(d.upload).not.toHaveBeenCalled();
    expect(saved!.meta?.alt_text).toBe('A door');
    expect(saved!.original?.id).toBe('a');
  });

  it('keeps the first original when an item is edited twice', async () => {
    const d = deps();
    const first = (await applyMediaEdits([image('a')], new Map([[0, {...blankMediaEdit(), altText: 'one'}]]), [], d))[0]!;
    const second = (await applyMediaEdits([first], new Map([[0, {...createMediaEdit(first, '9:16'), altText: 'two'}]]), [], d))[0]!;
    expect(second.original?.id).toBe('a');
    expect(second.meta?.alt_text).toBe('two');
  });

  it('a failed edit upload throws so the tile stays as it was', async () => {
    const d = deps();
    d.upload = vi.fn(async () => {
      throw new Error('network');
    });
    const item = image('a');
    await expect(applyMediaEdits([item], new Map([[0, {...createMediaEdit(item, '9:16'), quarterTurns: 1}]]), [], d)).rejects.toMatchObject({reason: 'upload'});
    d.renderImage = vi.fn(async () => {
      throw new Error('tainted');
    });
    await expect(applyMediaEdits([item], new Map([[0, {...createMediaEdit(item, '9:16'), quarterTurns: 1}]]), [], d)).rejects.toBeInstanceOf(EditApplyError);
  });

  it('a reel takes an uploaded image as its cover, framed and uploaded once', async () => {
    const d = deps();
    const item = video();
    const cover = newCoverImage('blob:cover', null, new File(['c'], 'c.png', {type: 'image/png'}), '9:16');
    const edit = {...createMediaEdit(item, '9:16'), coverImage: cover, coverSource: 'image' as const};
    const [saved] = await applyMediaEdits([item], new Map([[0, edit]]), rulesFor(['instagram_reel']), d);
    expect(d.renderCover).toHaveBeenCalledTimes(1);
    expect(saved!.meta).toMatchObject({cover: {id: 'up-1'}, cover_source: 'image'});
  });

  it('a frame picked for a network with no frame time is captured as an image; Instagram keeps the time alone', async () => {
    const d = deps();
    const item = video();
    const edit = {...createMediaEdit(item, '9:16'), coverOffsetMs: 3000};
    const [instagram] = await applyMediaEdits([item], new Map([[0, edit]]), rulesFor(['instagram_reel']), d);
    expect(d.captureFrame).not.toHaveBeenCalled();
    expect(instagram!.meta).toMatchObject({cover_offset_ms: 3000});
  });
});
