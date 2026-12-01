import {describe, expect, it} from 'vitest';

import {clampCoverOffset, COVER_MAX_BYTES, encodeCoverJpeg, formatCoverOffset, hasPickedCover, videoFrameUrl, withCoversFor} from '../videoCover';

const fakeCanvas = (width: number, height: number, bytesPerPixel: number) =>
  ({width, height, getContext: () => ({}), toBlob: (cb: (blob: Blob | null) => void, type: string) => cb(new Blob([new Uint8Array(Math.round(width * height * bytesPerPixel))], {type}))}) as unknown as HTMLCanvasElement;

// Ported from TryPost: resources/js/lib/videoFrame.ts and videoDuration.ts, plus the 8 MB JPEG a Reel cover must be (InstagramPublisher::coverUrl).
describe('videoCover', () => {
  it('paints the chosen cover frame as the poster of a video url', () => {
    expect(videoFrameUrl({url: 'https://m.test/v.mp4', meta: {cover_offset_ms: 2500}})).toBe('https://m.test/v.mp4#t=2.5');
    expect(videoFrameUrl({url: 'https://m.test/v.mp4'})).toBe('https://m.test/v.mp4#t=0.1');
  });

  it('knows whether a cover was picked: an image or a frame', () => {
    expect(hasPickedCover({meta: {cover: {url: 'x'}}})).toBe(true);
    expect(hasPickedCover({meta: {cover_offset_ms: 0}})).toBe(true);
    expect(hasPickedCover({meta: {cover_offset_ms: null}})).toBe(false);
    expect(hasPickedCover({})).toBe(false);
  });

  it('drops the uploaded cover for a network that takes no cover image', () => {
    const item = {id: 'a', meta: {cover: {url: 'x'}, cover_source: 'image' as const, cover_offset_ms: 1000, alt_text: 'kept'}};
    expect(withCoversFor([item], true)).toEqual([item]);
    expect(withCoversFor([item], false)).toEqual([{id: 'a', meta: {cover_offset_ms: 1000, alt_text: 'kept'}}]);
    const plain = {id: 'b', meta: {cover_offset_ms: 5}};
    expect(withCoversFor([plain], false)[0]).toBe(plain);
  });

  it('formats an offset as m:ss.s and keeps a picked frame inside the video', () => {
    expect(formatCoverOffset(0)).toBe('0:00.0');
    expect(formatCoverOffset(65_400)).toBe('1:05.4');
    expect(clampCoverOffset(-5, 10)).toBe(0);
    expect(clampCoverOffset(12_345.6, 10)).toBe(10_000);
    expect(clampCoverOffset(2500.4, 10)).toBe(2500);
  });

  it('keeps a cover that fits 8 MB as it is', async () => {
    const sizes: number[][] = [];
    const file = await encodeCoverJpeg({width: 1080, height: 1920, draw: (_canvas, width, height) => void sizes.push([width, height])}, COVER_MAX_BYTES, (w, h) => fakeCanvas(w, h, 1));
    expect(sizes).toEqual([[1080, 1920]]);
    expect(file.type).toBe('image/jpeg');
    expect(file.name).toBe('cover.jpg');
    expect(file.size).toBeLessThanOrEqual(COVER_MAX_BYTES);
  });

  it('shrinks a cover 10% in each side per step until it is within 8 MB', async () => {
    const sizes: number[][] = [];
    const file = await encodeCoverJpeg({width: 4000, height: 3000, draw: (_c, width, height) => void sizes.push([width, height])}, COVER_MAX_BYTES, (w, h) => fakeCanvas(w, h, 1));
    expect(sizes.slice(0, 3)).toEqual([[4000, 3000], [3600, 2700], [3240, 2430]]);
    const [lastWidth, lastHeight] = sizes.at(-1)!;
    expect(lastWidth! * lastHeight!).toBeLessThanOrEqual(COVER_MAX_BYTES);
    expect(file.size).toBeLessThanOrEqual(COVER_MAX_BYTES);
  });

  it('gives up below 100 px when the cover still does not fit', async () => {
    await expect(encodeCoverJpeg({width: 400, height: 400, draw: () => undefined}, 0, (w, h) => fakeCanvas(w, h, 1))).rejects.toThrow('Converted image is too large');
  });
});
