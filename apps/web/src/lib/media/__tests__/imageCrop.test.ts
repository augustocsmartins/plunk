import {cropPresets, type ContentType} from '@plunk/shared';
import {describe, expect, it} from 'vitest';

import {
  blankImageEdit,
  clampSelection,
  coverCropPresetFor,
  cropPresetsFor,
  cropSelection,
  cssFilter,
  fullSelection,
  hasPixelChanges,
  imageTransform,
  presetRatio,
  renderImageEdit,
  resizeSelection,
  resolveOutputFileName,
  resolveOutputMime,
  straightenCoverScale,
  warmthOverlay,
  workingSize,
} from '../imageCrop';

const natural = {width: 4000, height: 3000};

// Ported from TryPost: resources/js/lib/imageCrop.ts and the geometry of lib/mediaEditor.ts (the crop by preset the media editor does).
describe('imageCrop', () => {
  it('leads the crop list with freeform and original, then the content type presets in order', () => {
    const values = cropPresets('instagram_feed' as ContentType);
    expect(values).toEqual(['3:4', '4:5', '1:1', '1.91:1']);
    expect(cropPresetsFor(values).map(option => option.value)).toEqual(['freeform', 'original', '3:4', '4:5', '1:1', '1.91:1']);
    expect(cropPresetsFor(values, {min: 0.75, max: 1.0}).map(option => option.value)).toEqual(['freeform', 'original', '3:4', '4:5', '1:1']);
  });

  it('gives each preset its ratio and the image its own for original', () => {
    expect(presetRatio('9:16', natural)).toBeCloseTo(0.5625);
    expect(presetRatio('1.91:1', natural)).toBe(1.91);
    expect(presetRatio('original', natural)).toBeCloseTo(4 / 3);
    expect(presetRatio('freeform', natural)).toBeNull();
  });

  it('centers the largest crop of the preset ratio', () => {
    const edit = {...blankImageEdit('1:1')};
    expect(cropSelection(natural, edit)).toEqual({sx: 500, sy: 0, sw: 3000, sh: 3000});
    expect(fullSelection(4000, 3000, null)).toEqual({sx: 0, sy: 0, sw: 4000, sh: 3000});
    const reel = cropSelection(natural, blankImageEdit('9:16'));
    expect(reel.sw / reel.sh).toBeCloseTo(9 / 16);
    expect(reel.sh).toBe(3000);
  });

  it('turns the working frame with quarter turns', () => {
    expect(workingSize(natural, {quarterTurns: 1})).toEqual({width: 3000, height: 4000});
    expect(workingSize(natural, {quarterTurns: 2})).toEqual(natural);
    const edit = {...blankImageEdit('1:1'), quarterTurns: 1};
    expect(cropSelection(natural, edit)).toEqual({sx: 0, sy: 500, sw: 3000, sh: 3000});
  });

  it('keeps a selection inside the image and above the minimum size', () => {
    expect(clampSelection({sx: -50, sy: 3500, sw: 100, sh: 100}, 4000, 3000, 300, null)).toEqual({sx: 0, sy: 2700, sw: 300, sh: 300});
    const locked = clampSelection({sx: 3900, sy: 0, sw: 2000, sh: 2000}, 4000, 3000, 300, 1);
    expect(locked.sw).toBe(2000);
    expect(locked.sx).toBe(2000);
  });

  it('resizes from a corner while the opposite corner stays put and the ratio holds', () => {
    const start = {sx: 1000, sy: 1000, sw: 1000, sh: 1000};
    const next = resizeSelection(start, 'se', 2500, 2400, 4000, 3000, 300, 1);
    expect(next.sx).toBe(1000);
    expect(next.sy).toBe(1000);
    expect(next.sw / next.sh).toBe(1);
    const free = resizeSelection(start, 'nw', 500, 800, 4000, 3000, 300, null);
    expect(free).toEqual({sx: 500, sy: 800, sw: 1500, sh: 1200});
  });

  it('knows when an edit changes pixels: only a fixed-ratio crop, a turn, a flip, a filter or an adjustment does', () => {
    expect(hasPixelChanges(blankImageEdit())).toBe(false);
    expect(hasPixelChanges(blankImageEdit('freeform'))).toBe(false);
    expect(hasPixelChanges(blankImageEdit('9:16'))).toBe(true);
    expect(hasPixelChanges({...blankImageEdit(), quarterTurns: 4})).toBe(false);
    expect(hasPixelChanges({...blankImageEdit(), quarterTurns: 1})).toBe(true);
    expect(hasPixelChanges({...blankImageEdit(), flipX: true})).toBe(true);
    expect(hasPixelChanges({...blankImageEdit(), filter: 'sepia', filterIntensity: 0})).toBe(false);
    expect(hasPixelChanges({...blankImageEdit(), filter: 'sepia'})).toBe(true);
    expect(hasPixelChanges({...blankImageEdit(), adjustments: {brightness: 0, contrast: 0, saturation: 0, warmth: 10}})).toBe(true);
  });

  it('keeps the corners covered when straightening', () => {
    expect(straightenCoverScale(4000, 3000, 0)).toBeCloseTo(1);
    expect(straightenCoverScale(4000, 3000, 10)).toBeGreaterThan(1);
    const transform = imageTransform(natural, {...blankImageEdit(), flipX: true, quarterTurns: 1});
    expect(transform.scaleX).toBeLessThan(0);
    expect(transform.rotation).toBeCloseTo(Math.PI / 2);
  });

  it('builds the CSS filter and the warmth overlay the stage and the export share', () => {
    expect(cssFilter(blankImageEdit())).toBe('brightness(1) contrast(1) saturate(1)');
    expect(cssFilter({...blankImageEdit(), filter: 'mono', filterIntensity: 50})).toContain('grayscale(0.5)');
    expect(warmthOverlay(blankImageEdit())).toBeNull();
    expect(warmthOverlay({...blankImageEdit(), adjustments: {brightness: 0, contrast: 0, saturation: 0, warmth: 50}})).toBe('rgba(245, 158, 11, 0.1)');
    expect(warmthOverlay({...blankImageEdit(), adjustments: {brightness: 0, contrast: 0, saturation: 0, warmth: -50}})).toBe('rgba(59, 130, 246, 0.1)');
  });

  it('names and types the output like the source, falling back to PNG for formats a canvas cannot encode', () => {
    expect(resolveOutputMime('image/gif')).toBe('image/png');
    expect(resolveOutputMime('image/webp')).toBe('image/webp');
    expect(resolveOutputFileName('photo.heic', 'image/jpeg')).toBe('photo.jpg');
    expect(resolveOutputFileName('', 'image/png')).toBe('image.png');
  });

  it('frames a cover at 9:16 unless every network taking one keeps the video ratio', () => {
    expect(coverCropPresetFor([])).toBe('9:16');
    expect(coverCropPresetFor([{supportsCustomVideoCover: true, coverCropPreset: 'original'}])).toBe('original');
    expect(coverCropPresetFor([{supportsCustomVideoCover: true, coverCropPreset: 'original'}, {supportsCustomVideoCover: true, coverCropPreset: '9:16'}])).toBe('9:16');
    expect(coverCropPresetFor([{supportsCustomVideoCover: false, coverCropPreset: 'original'}])).toBe('9:16');
  });

  it('renders the cropped, turned image onto a canvas capped at 4096px and encodes it', async () => {
    const calls: Array<[string, unknown[]]> = [];
    const context = new Proxy({} as Record<string, unknown>, {
      get: (target, key: string) => (key in target ? target[key] : (...args: unknown[]) => void calls.push([key, args])),
      set: (target, key: string, value) => {
        target[key] = value;
        return true;
      },
    });
    const sizes: number[][] = [];
    const createCanvas = (width: number, height: number) => {
      sizes.push([width, height]);
      return {width, height, getContext: () => context, toBlob: (cb: (blob: Blob) => void, type: string) => cb(new Blob(['x'], {type}))} as unknown as HTMLCanvasElement;
    };
    const image = {naturalWidth: 8000, naturalHeight: 6000} as HTMLImageElement;
    const rendered = await renderImageEdit(image, blankImageEdit('1:1'), {fileName: 'big.png', mimeType: 'image/png'}, createCanvas);
    expect(sizes).toEqual([[4096, 4096]]);
    expect(rendered).toMatchObject({width: 4096, height: 4096});
    expect(rendered.file.name).toBe('big.png');
    expect(rendered.file.type).toBe('image/png');
    expect(calls.find(([name]) => name === 'drawImage')![1]).toEqual([image, -4000, -3000]);
  });
});
