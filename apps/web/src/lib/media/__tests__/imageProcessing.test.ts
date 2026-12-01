import {describe, expect, it} from 'vitest';

import {
  applyGamma,
  assertWithinMemoryBudget,
  canvasPlan,
  decodeImage,
  estimatedDecodeMemory,
  FIT_BLUR_GAMMA,
  FIT_BLUR_SIGMA,
  FIT_QUALITY,
  IMAGE_NETWORKS,
  maxWidthForNetwork,
  optimizedImageUrl,
  optimizedSize,
  renderFitToCanvas,
  type CanvasLike,
} from '../imageProcessing';

const BASE = 'https://midia.example.com';
const SOURCE = `${BASE}/ws/uploads/a.png`;

/** A canvas that records what was drawn instead of drawing it (jsdom has no 2D context). */
function fakeCanvasFactory(pixels?: (width: number, height: number) => Uint8ClampedArray) {
  const calls: Array<{canvas: number; op: string; args: unknown[]}> = [];
  const made: Array<{width: number; height: number; fillStyle?: unknown; filter?: string}> = [];
  const create = (width: number, height: number): CanvasLike => {
    const index = made.length;
    const state: {width: number; height: number; fillStyle?: unknown; filter?: string} = {width, height};
    made.push(state);
    const record = (op: string) => (...args: unknown[]) => void calls.push({canvas: index, op, args});
    const context = {
      set filter(value: string) {
        state.filter = value;
        calls.push({canvas: index, op: 'filter', args: [value]});
      },
      get filter() {
        return state.filter ?? 'none';
      },
      set fillStyle(value: unknown) {
        state.fillStyle = value;
      },
      drawImage: record('drawImage'),
      fillRect: record('fillRect'),
      save: record('save'),
      restore: record('restore'),
      translate: record('translate'),
      scale: record('scale'),
      putImageData: record('putImageData'),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({data: pixels?.(w, h) ?? new Uint8ClampedArray(w * h * 4), width: w, height: h}),
    };
    return {width, height, getContext: () => context, toBlob: (cb: (blob: Blob | null) => void, type?: string) => cb(new Blob([new Uint8Array(10)], {type}))} as unknown as CanvasLike;
  };
  return {create, calls, made};
}

const image = (width: number, height: number) => ({naturalWidth: width, naturalHeight: height}) as HTMLImageElement;

// Ported from TryPost: tests/Unit/Services/Media/MediaOptimizerTest.php. The Intervention/Imagick work happens in the
// browser (crop, blurred Story background) or at the Cloudflare edge (resize and re-encode by URL), so the cases check the
// pure parts: the target size, the transformation URL and the canvas drawing plan.
describe('imageProcessing', () => {
  it('resizes wide image for instagram', () => {
    expect(optimizedSize({width: 3000, height: 2000}, 'INSTAGRAM')).toEqual({width: 1440, height: 960});
    const url = optimizedImageUrl(BASE, SOURCE, 'INSTAGRAM')!;
    expect(url).toContain('width=1440');
    expect(url).toContain('format=jpeg');
  });

  it('resizes to the width each network takes', () => {
    expect(optimizedSize({width: 2000, height: 2000}, 'TIKTOK').width).toBeLessThanOrEqual(1080);
    expect(optimizedSize({width: 2000, height: 3000}, 'PINTEREST').width).toBeLessThanOrEqual(1000);
  });

  it('does not upscale small images', () => {
    expect(optimizedSize({width: 500, height: 500}, 'INSTAGRAM')).toEqual({width: 500, height: 500});
    // `scale-down` is what keeps the edge from enlarging a small source.
    expect(optimizedImageUrl(BASE, SOURCE, 'INSTAGRAM')).toContain('fit=scale-down');
  });

  it('converts png to jpeg for instagram', () => {
    expect(optimizedImageUrl(BASE, SOURCE, 'INSTAGRAM')).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=85,fit=scale-down,width=1440/ws/uploads/a.png`);
  });

  it('exposes the configured max width per platform', () => {
    expect(maxWidthForNetwork('TIKTOK')).toBe(1080);
    expect(maxWidthForNetwork('INSTAGRAM')).toBe(1440);
    expect(maxWidthForNetwork('PINTEREST')).toBe(1000);
  });

  it('reports a max width for every platform', () => {
    for (const network of IMAGE_NETWORKS) expect(maxWidthForNetwork(network)).toBeGreaterThan(0);
  });

  it('handles all platforms without error', () => {
    for (const network of IMAGE_NETWORKS) {
      const size = optimizedSize({width: 1000, height: 800}, network);
      expect(size.width).toBeGreaterThan(0);
      expect(size.height).toBeGreaterThan(0);
      expect(optimizedImageUrl(BASE, SOURCE, network)).toContain('/cdn-cgi/image/');
    }
  });

  it('returns valid temp file path', () => {
    // No temp file exists in the browser: the result is a URL on the media domain, or null when no transformation is configured.
    const url = optimizedImageUrl(BASE, SOURCE, 'FACEBOOK')!;
    expect(() => new URL(url)).not.toThrow();
    expect(url.endsWith('/ws/uploads/a.png')).toBe(true);
    expect(optimizedImageUrl(null, SOURCE, 'FACEBOOK')).toBeNull();
  });

  it('fits an off-ratio image over a lightened, image-derived blurred background', () => {
    const plan = canvasPlan({width: 1200, height: 400}, {width: 1080, height: 1920});
    expect(plan).toMatchObject({mode: 'blurred', foreground: {width: 1080, height: 360}, backgroundHeight: 360});
    expect(FIT_BLUR_SIGMA).toBe(55);
    expect(FIT_BLUR_GAMMA).toBe(1.3);
    expect(FIT_QUALITY).toBe(90);

    // Gamma lightens: a blue of 0xcc comes out above 0xcc, and stays the dominant channel over a 0x33 red.
    const pixels = new Uint8ClampedArray([0x33, 0x66, 0xcc, 255]);
    applyGamma(pixels, FIT_BLUR_GAMMA);
    expect(pixels[2]).toBeGreaterThan(0xcc);
    expect(pixels[2]).toBeGreaterThan(pixels[0]!);
    expect(pixels[3]).toBe(255);

    const fake = fakeCanvasFactory();
    const out = renderFitToCanvas(image(1200, 400), {width: 1080, height: 1920}, fake.create);
    expect(out).toMatchObject({width: 1080, height: 1920});
    // The background is blurred with the sigma TryPost uses, and the image itself is drawn centered on top of it.
    expect(fake.calls.some(call => call.op === 'filter' && call.args[0] === 'blur(55px)')).toBe(true);
    const last = fake.calls.filter(call => call.op === 'drawImage').at(-1)!;
    expect(last.args.slice(1)).toEqual([0, 780, 1080, 360]);
  });

  it('mirrors the blurred background so the bottom reads like the top', () => {
    const fake = fakeCanvasFactory();
    renderFitToCanvas(image(1200, 400), {width: 1080, height: 1920}, fake.create);
    const main = fake.calls.filter(call => call.canvas === 0);
    const flipAt = main.findIndex(call => call.op === 'scale' && call.args[0] === 1 && call.args[1] === -1);
    expect(flipAt).toBeGreaterThan(-1);
    // The canvas is moved to its bottom edge, flipped, and the top half is drawn again: the bottom reads like the top.
    expect(main[flipAt - 1]).toMatchObject({op: 'translate', args: [0, 1920]});
    expect(main[flipAt + 1]).toMatchObject({op: 'drawImage'});
    expect(main[flipAt + 1]!.args.slice(1)).toEqual([0, 0, 1080, 960]);
  });

  it('scales an already-9:16 image down to the canvas with no letterbox band', () => {
    const plan = canvasPlan({width: 2160, height: 3840}, {width: 1080, height: 1920});
    expect(plan).toEqual({mode: 'scale', foreground: {width: 1080, height: 1920}});
    const fake = fakeCanvasFactory();
    const out = renderFitToCanvas(image(2160, 3840), {width: 1080, height: 1920}, fake.create);
    expect(out).toMatchObject({width: 1080, height: 1920});
    expect(fake.calls.some(call => call.op === 'filter')).toBe(false);
    expect(fake.calls.filter(call => call.op === 'drawImage')).toHaveLength(1);
  });

  it('throws when the source bytes are not a decodable image', async () => {
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    const originalImage = globalThis.Image;
    const originalUrl = globalThis.URL.createObjectURL;
    globalThis.Image = BrokenImage as unknown as typeof Image;
    globalThis.URL.createObjectURL = () => 'blob:broken';
    globalThis.URL.revokeObjectURL = () => undefined;
    try {
      await expect(decodeImage(new File(['<html>404 not found</html>'], 'bad.jpg', {type: 'image/jpeg'}))).rejects.toThrow('could not be decoded');
    } finally {
      globalThis.Image = originalImage;
      globalThis.URL.createObjectURL = originalUrl;
    }
  });

  it('refuses to fit an image whose dimensions exceed the memory budget', () => {
    expect(estimatedDecodeMemory(20000, 20000)).toBeGreaterThan(256 * 1024 * 1024);
    expect(() => assertWithinMemoryBudget({width: 20000, height: 20000})).toThrow('exceed the safe processing budget');
    expect(() => assertWithinMemoryBudget({width: 4000, height: 3000})).not.toThrow();
    expect(() => renderFitToCanvas(image(20000, 20000), {width: 1080, height: 1920}, fakeCanvasFactory().create)).toThrow('exceed the safe processing budget');
  });
});
