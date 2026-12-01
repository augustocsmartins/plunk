import type {SocialNetwork} from '@plunk/shared';

import {canvasToFile} from './canvasFile';
import {cloudflareImageUrl} from './heic';

/**
 * The image work TryPost does on its server (`MediaOptimizer`, Intervention + Imagick), split by where Plunk does it
 * (plan section 11): sizes and re-encoding by URL at the Cloudflare edge, and the Story fit over a blurred background on
 * a canvas in the browser, with the parameters TryPost uses. The server never decodes an image.
 */

export const IMAGE_NETWORKS: readonly SocialNetwork[] = ['INSTAGRAM', 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM'];

/** `MediaOptimizer::getImageConfig`: widest side and byte ceiling an image may have on each network the channels cover. */
export const NETWORK_IMAGE_CONFIG: Record<SocialNetwork, {maxWidth: number; maxBytes: number}> = {
  INSTAGRAM: {maxWidth: 1440, maxBytes: 8 * 1024 * 1024},
  THREADS: {maxWidth: 1440, maxBytes: 8 * 1024 * 1024},
  FACEBOOK: {maxWidth: 2048, maxBytes: 4 * 1024 * 1024},
  TIKTOK: {maxWidth: 1080, maxBytes: 20 * 1024 * 1024},
  PINTEREST: {maxWidth: 1000, maxBytes: 20 * 1024 * 1024},
  YOUTUBE: {maxWidth: 1920, maxBytes: 2 * 1024 * 1024},
  TELEGRAM: {maxWidth: 2048, maxBytes: 10 * 1024 * 1024},
};

export const maxWidthForNetwork = (network: SocialNetwork): number => NETWORK_IMAGE_CONFIG[network].maxWidth;

export interface Size {
  width: number;
  height: number;
}

/** The size an image gets on a network: the widest side the network takes, keeping the ratio, never enlarged. */
export function optimizedSize(size: Size, network: SocialNetwork): Size {
  const max = maxWidthForNetwork(network);
  if (size.width <= max) return {width: size.width, height: size.height};
  return {width: max, height: Math.max(1, Math.round(size.height * (max / size.width)))};
}

/** The URL Cloudflare Images answers with the image resized and re-encoded as JPEG for a network; null when no transformation origin is configured. */
export function optimizedImageUrl(baseUrl: string | null | undefined, source: string, network: SocialNetwork): string | null {
  return cloudflareImageUrl(baseUrl, `format=jpeg,quality=85,fit=scale-down,width=${maxWidthForNetwork(network)}`, source);
}

/** `MediaOptimizer::MAX_DECODE_MEMORY_BYTES`. */
export const MAX_DECODE_MEMORY_BYTES = 256 * 1024 * 1024;
export const FIT_BLUR_SIGMA = 55;
export const FIT_BLUR_GAMMA = 1.3;
export const FIT_QUALITY = 90;

/** Memory (bytes) a decoded image takes: four channels and the 1.5 allowance TryPost uses. */
export const estimatedDecodeMemory = (width: number, height: number): number => width * height * 4 * 1.5;

/** A source whose pixels would blow the memory budget is refused before it is decoded or drawn. */
export function assertWithinMemoryBudget(size: Size): void {
  if (estimatedDecodeMemory(size.width, size.height) > MAX_DECODE_MEMORY_BYTES) {
    throw new Error(`Image dimensions (${size.width}x${size.height}) exceed the safe processing budget.`);
  }
}

/** An image file decoded by the browser; rejects when the bytes are not a decodable image. */
export function decodeImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const element = new Image();
    element.onload = () => {
      URL.revokeObjectURL(url);
      resolve(element);
    };
    element.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The image could not be decoded.'));
    };
    element.src = url;
  });
}

/** What the plan of fitting an image onto a canvas is: scaled down when the ratio already matches, else over a blurred background. */
export type CanvasPlan = {mode: 'scale'; foreground: Size} | {mode: 'blurred'; foreground: Size; backgroundHeight: number};

/** `fitToCanvas`: within 0.01 of the canvas ratio the image is only scaled down; otherwise it sits centered over its own blurred copy. */
export function canvasPlan(source: Size, canvas: Size): CanvasPlan {
  const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
  if (Math.abs(source.width / source.height - canvas.width / canvas.height) < 0.01) {
    const down = Math.min(1, scale);
    return {mode: 'scale', foreground: {width: Math.max(1, Math.round(source.width * down)), height: Math.max(1, Math.round(source.height * down))}};
  }
  return {
    mode: 'blurred',
    foreground: {width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale))},
    backgroundHeight: Math.max(1, Math.round(source.height * (canvas.width / source.width))),
  };
}

/** Lightens RGBA pixels in place the way ImageMagick's gamma does (`value^(1/gamma)`); alpha is untouched. */
export function applyGamma(pixels: Uint8ClampedArray, gamma: number): void {
  const table = new Uint8ClampedArray(256);
  for (let value = 0; value < 256; value++) table[value] = Math.round(255 * Math.pow(value / 255, 1 / gamma));
  for (let index = 0; index < pixels.length; index += 4) {
    pixels[index] = table[pixels[index]!]!;
    pixels[index + 1] = table[pixels[index + 1]!]!;
    pixels[index + 2] = table[pixels[index + 2]!]!;
  }
}

export type CanvasLike = Pick<HTMLCanvasElement, 'width' | 'height' | 'getContext' | 'toBlob'>;
export type CanvasFactory = (width: number, height: number) => CanvasLike;

export const createDomCanvas: CanvasFactory = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

const context2d = (canvas: CanvasLike): CanvasRenderingContext2D => {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is unavailable');
  return context;
};

/**
 * `fitToCanvas`: the image on a `canvas`-sized JPEG-ready canvas. Off ratio, the background is the image scaled to the
 * canvas width, gaussian-blurred (sigma 55), lightened (gamma 1.3), squeezed to the top half and mirrored onto the bottom
 * half, with the image itself centered on top. A ratio that already matches is only scaled down.
 */
export function renderFitToCanvas(image: HTMLImageElement, canvas: Size, create: CanvasFactory = createDomCanvas): CanvasLike {
  const source = {width: image.naturalWidth, height: image.naturalHeight};
  assertWithinMemoryBudget(source);
  const plan = canvasPlan(source, canvas);

  if (plan.mode === 'scale') {
    const scaled = create(plan.foreground.width, plan.foreground.height);
    context2d(scaled).drawImage(image, 0, 0, plan.foreground.width, plan.foreground.height);
    return scaled;
  }

  const output = create(canvas.width, canvas.height);
  const context = context2d(output);

  const background = create(canvas.width, plan.backgroundHeight);
  const backgroundContext = context2d(background);
  backgroundContext.filter = `blur(${FIT_BLUR_SIGMA}px)`;
  backgroundContext.drawImage(image, 0, 0, canvas.width, plan.backgroundHeight);
  backgroundContext.filter = 'none';
  const pixels = backgroundContext.getImageData(0, 0, canvas.width, plan.backgroundHeight);
  applyGamma(pixels.data, FIT_BLUR_GAMMA);
  backgroundContext.putImageData(pixels, 0, 0);

  const half = Math.floor(canvas.height / 2);
  context.fillStyle = '#000000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(background as CanvasImageSource, 0, 0, canvas.width, half);
  context.save();
  context.translate(0, canvas.height);
  context.scale(1, -1);
  context.drawImage(background as CanvasImageSource, 0, 0, canvas.width, half);
  context.restore();
  context.drawImage(image, 0, Math.round((canvas.height - plan.foreground.height) / 2), plan.foreground.width, plan.foreground.height);
  return output;
}

/** The Story image as the JPEG that is uploaded as the post media (quality 90, like TryPost). */
export async function fitImageFileToCanvas(file: File, canvas: Size, create: CanvasFactory = createDomCanvas): Promise<File> {
  const image = await decodeImage(file);
  const fitted = renderFitToCanvas(image, canvas, create);
  return canvasToFile(fitted, `${file.name.replace(/\.[^./]*$/, '') || 'image'}.jpg`, 'image/jpeg', FIT_QUALITY / 100);
}
