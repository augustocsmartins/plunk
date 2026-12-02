import type {CropPreset} from '@plunk/shared';

import {canvasToFile} from './canvasFile';

/**
 * Crop geometry and export of the media editor, ported from TryPost (`lib/imageCrop.ts` and the geometry half of
 * `lib/mediaEditor.ts`): the working frame after quarter turns, the crop rectangle, the preset ratios, the corner resize,
 * the straighten zoom and the canvas render. Pure functions; the editor stage (D5) and the cover framing use them.
 */

export type SourceRect = {sx: number; sy: number; sw: number; sh: number};
export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export type ImageSize = {width: number; height: number};

export const FILTER_PRESETS = ['original', 'vivid', 'mono', 'sepia'] as const;
export type FilterPreset = (typeof FILTER_PRESETS)[number];
export const ADJUSTMENTS = ['brightness', 'contrast', 'saturation', 'warmth'] as const;
export type Adjustment = (typeof ADJUSTMENTS)[number];

/** The geometry and look of one image edit (the pixel half of TryPost's `MediaEdit`). */
export interface ImageEdit {
  preset: CropPreset;
  selection: SourceRect | null;
  quarterTurns: number;
  flipX: boolean;
  flipY: boolean;
  straighten: number;
  filter: FilterPreset;
  /** How strongly the filter applies, 0 to 100. */
  filterIntensity: number;
  adjustments: Record<Adjustment, number>;
}

export type CropPresetOption = {value: CropPreset; ratio: number | null; shape: 'freeform' | 'portrait' | 'square' | 'landscape'};

/** The presets without a fixed ratio, which lead the editor's list and never crop on their own. */
export const UNFIXED_CROP_PRESETS: ReadonlySet<CropPreset> = new Set<CropPreset>(['freeform', 'original']);

type FixedPreset = Exclude<CropPreset, 'freeform' | 'original'>;

const FIXED_PRESETS: Record<FixedPreset, CropPresetOption & {ratio: number}> = {
  '9:16': {value: '9:16', ratio: 9 / 16, shape: 'portrait'},
  '2:3': {value: '2:3', ratio: 2 / 3, shape: 'portrait'},
  '3:4': {value: '3:4', ratio: 3 / 4, shape: 'portrait'},
  '4:5': {value: '4:5', ratio: 4 / 5, shape: 'portrait'},
  '1:1': {value: '1:1', ratio: 1, shape: 'square'},
  '4:3': {value: '4:3', ratio: 4 / 3, shape: 'landscape'},
  '1.91:1': {value: '1.91:1', ratio: 1.91, shape: 'landscape'},
  '16:9': {value: '16:9', ratio: 16 / 9, shape: 'landscape'},
  '2:1': {value: '2:1', ratio: 2, shape: 'landscape'},
};

const RATIO_TOLERANCE = 0.0001;
const MAX_OUTPUT_SIDE = 4096;
const MIN_SELECTION_RATIO = 0.1;

/** Freeform and Original always lead; then the given values in the given order, filtered by the bounds when given. */
export const cropPresetsFor = (values: CropPreset[], bounds: {min?: number; max?: number} = {}): CropPresetOption[] => [
  {value: 'freeform', ratio: null, shape: 'freeform'},
  {value: 'original', ratio: null, shape: 'landscape'},
  ...values
    .map(value => FIXED_PRESETS[value as FixedPreset])
    .filter(preset => preset !== undefined)
    .filter(preset => (bounds.min === undefined || preset.ratio >= bounds.min - RATIO_TOLERANCE) && (bounds.max === undefined || preset.ratio <= bounds.max + RATIO_TOLERANCE)),
];

export const presetRatio = (preset: CropPreset, size: ImageSize): number | null => {
  if (preset === 'freeform') return null;
  if (preset === 'original') return size.width / size.height;
  return FIXED_PRESETS[preset].ratio;
};

const ENCODABLE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const EXTENSIONS: Record<string, string> = {'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp'};

export const resolveOutputMime = (mimeType: string): string => (ENCODABLE_MIMES.includes(mimeType) ? mimeType : 'image/png');

export const resolveOutputFileName = (fileName: string, mime: string): string => `${fileName.replace(/\.[^./]*$/, '') || 'image'}.${EXTENSIONS[mime] ?? 'png'}`;

export const containScale = (naturalWidth: number, naturalHeight: number, viewport: number, viewportHeight = viewport): number => {
  if (naturalWidth <= 0 || naturalHeight <= 0) return 1;
  return Math.min(viewport / naturalWidth, viewportHeight / naturalHeight);
};

export const fullSelection = (naturalWidth: number, naturalHeight: number, aspectRatio: number | null): SourceRect => {
  if (aspectRatio === null) return {sx: 0, sy: 0, sw: naturalWidth, sh: naturalHeight};
  const width = Math.min(naturalWidth, naturalHeight * aspectRatio);
  const height = width / aspectRatio;
  return {sx: (naturalWidth - width) / 2, sy: (naturalHeight - height) / 2, sw: width, sh: height};
};

export const clampSelection = (selection: SourceRect, naturalWidth: number, naturalHeight: number, minSize: number, aspectRatio: number | null = 1): SourceRect => {
  if (aspectRatio === null) {
    const width = Math.min(Math.max(selection.sw, minSize), naturalWidth);
    const height = Math.min(Math.max(selection.sh, minSize), naturalHeight);
    return {sx: Math.min(Math.max(selection.sx, 0), naturalWidth - width), sy: Math.min(Math.max(selection.sy, 0), naturalHeight - height), sw: width, sh: height};
  }
  const maxWidth = Math.min(naturalWidth, naturalHeight * aspectRatio);
  const width = Math.min(Math.max(selection.sw, minSize), maxWidth);
  const height = width / aspectRatio;
  const sx = Math.min(Math.max(selection.sx, 0), naturalWidth - width);
  const sy = Math.min(Math.max(selection.sy, 0), naturalHeight - height);
  return {sx, sy, sw: width, sh: height};
};

export const resizeSelection = (selection: SourceRect, corner: Corner, px: number, py: number, naturalWidth: number, naturalHeight: number, minSize: number, aspectRatio: number | null = 1): SourceRect => {
  const right = selection.sx + selection.sw;
  const bottom = selection.sy + selection.sh;
  const anchorX = corner === 'nw' || corner === 'sw' ? right : selection.sx;
  const anchorY = corner === 'nw' || corner === 'ne' ? bottom : selection.sy;
  const horizontal = corner === 'ne' || corner === 'se' ? 1 : -1;
  const vertical = corner === 'sw' || corner === 'se' ? 1 : -1;

  const width = aspectRatio === null ? Math.max(horizontal * (px - anchorX), minSize) : Math.max(horizontal * (px - anchorX), vertical * (py - anchorY) * aspectRatio, minSize);
  const height = aspectRatio === null ? Math.max(vertical * (py - anchorY), minSize) : width / aspectRatio;
  const boundedWidth = Math.min(width, horizontal === 1 ? naturalWidth - anchorX : anchorX);
  const boundedHeight = Math.min(height, vertical === 1 ? naturalHeight - anchorY : anchorY);
  const finalWidth = aspectRatio === null ? boundedWidth : Math.min(boundedWidth, boundedHeight * aspectRatio);
  const finalHeight = aspectRatio === null ? boundedHeight : finalWidth / aspectRatio;
  const sx = horizontal === 1 ? anchorX : anchorX - finalWidth;
  const sy = vertical === 1 ? anchorY : anchorY - finalHeight;

  return clampSelection({sx, sy, sw: finalWidth, sh: finalHeight}, naturalWidth, naturalHeight, minSize, aspectRatio);
};

/** An untouched edit: no crop, turn, flip, filter or adjustment. */
export const blankImageEdit = (preset: CropPreset = 'original'): ImageEdit => ({
  preset,
  selection: null,
  quarterTurns: 0,
  flipX: false,
  flipY: false,
  straighten: 0,
  filter: 'original',
  filterIntensity: 100,
  adjustments: {brightness: 0, contrast: 0, saturation: 0, warmth: 0},
});

/** Size of the image once quarter turns are applied; crop coordinates live in this space. */
export const workingSize = (natural: ImageSize, edit: Pick<ImageEdit, 'quarterTurns'>): ImageSize => (edit.quarterTurns % 2 === 0 ? {width: natural.width, height: natural.height} : {width: natural.height, height: natural.width});

/** Straightening rotates the picture inside its own frame; this zoom keeps the corners covered so the output never shows empty wedges. */
export const straightenCoverScale = (width: number, height: number, degrees: number): number => {
  const radians = (Math.abs(degrees) * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return Math.max(cos + (height / width) * sin, cos + (width / height) * sin);
};

export const cropSelection = (natural: ImageSize, edit: ImageEdit): SourceRect => {
  const size = workingSize(natural, edit);
  return edit.selection ?? fullSelection(size.width, size.height, presetRatio(edit.preset, size));
};

/** The smallest side a crop may shrink to, a tenth of the working frame's shortest side. */
export const minSelectionSize = (size: ImageSize): number => Math.min(size.width, size.height) * MIN_SELECTION_RATIO;

const hasFilter = (edit: ImageEdit): boolean => edit.filter !== 'original' && edit.filterIntensity > 0;

/** Whether the edit changes any pixel; a preset with a fixed ratio counts as a crop. */
export const hasPixelChanges = (edit: ImageEdit): boolean => {
  if (edit.selection !== null) return true;
  if (!UNFIXED_CROP_PRESETS.has(edit.preset)) return true;
  if (edit.quarterTurns % 4 !== 0) return true;
  if (edit.flipX || edit.flipY) return true;
  if (edit.straighten !== 0) return true;
  if (hasFilter(edit)) return true;
  return ADJUSTMENTS.some(key => edit.adjustments[key] !== 0);
};

/** Each filter at an intensity from 0 (no effect) to 1 (full effect). */
const FILTER_CSS: Record<FilterPreset, (intensity: number) => string> = {
  original: () => '',
  vivid: intensity => `saturate(${1 + 0.3 * intensity}) contrast(${1 + 0.08 * intensity})`,
  mono: intensity => `grayscale(${intensity})`,
  sepia: intensity => `sepia(${intensity})`,
};

export const cssFilter = (edit: ImageEdit): string =>
  [FILTER_CSS[edit.filter](edit.filterIntensity / 100), `brightness(${1 + edit.adjustments.brightness / 100})`, `contrast(${1 + edit.adjustments.contrast / 100})`, `saturate(${1 + edit.adjustments.saturation / 100})`].filter(Boolean).join(' ');

export const warmthOverlay = (edit: ImageEdit): string | null => {
  const warmth = edit.adjustments.warmth;
  if (warmth === 0) return null;
  const rgb = warmth > 0 ? '245, 158, 11' : '59, 130, 246';
  return `rgba(${rgb}, ${Math.abs(warmth) / 500})`;
};

/** The transform that maps the source image, centred on the origin, onto the working frame; the stage applies it as CSS and the export to a canvas, so both agree. */
export const imageTransform = (natural: ImageSize, edit: ImageEdit): {rotation: number; scaleX: number; scaleY: number} => {
  const size = workingSize(natural, edit);
  const cover = straightenCoverScale(size.width, size.height, edit.straighten);
  return {rotation: ((edit.quarterTurns * 90 + edit.straighten) * Math.PI) / 180, scaleX: cover * (edit.flipX ? -1 : 1), scaleY: cover * (edit.flipY ? -1 : 1)};
};

export type RenderedImage = {file: File; width: number; height: number};

/**
 * Draws the edited image onto a canvas and encodes it. The longest side is capped at 4096px, or scaled to exactly
 * `outputSide` when one is given.
 */
export const renderImageEdit = (
  image: HTMLImageElement,
  edit: ImageEdit,
  output: {fileName: string; mimeType: string; outputSide?: number},
  createCanvas: (width: number, height: number) => HTMLCanvasElement = (width, height) => Object.assign(document.createElement('canvas'), {width, height}),
): Promise<RenderedImage> => {
  const natural = {width: image.naturalWidth, height: image.naturalHeight};
  const size = workingSize(natural, edit);
  const crop = cropSelection(natural, edit);
  const longestSide = Math.max(crop.sw, crop.sh);
  const scale = output.outputSide !== undefined ? output.outputSide / longestSide : Math.min(1, MAX_OUTPUT_SIDE / longestSide);
  const width = Math.max(1, Math.round(crop.sw * scale));
  const height = Math.max(1, Math.round(crop.sh * scale));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('Canvas is unavailable'));

  const transform = imageTransform(natural, edit);
  context.filter = cssFilter(edit) || 'none';
  context.scale(scale, scale);
  context.translate(size.width / 2 - crop.sx, size.height / 2 - crop.sy);
  context.rotate(transform.rotation);
  context.scale(transform.scaleX, transform.scaleY);
  context.drawImage(image, -natural.width / 2, -natural.height / 2);
  context.setTransform(1, 0, 0, 1, 0, 0);

  const overlay = warmthOverlay(edit);
  if (overlay) {
    context.filter = 'none';
    context.fillStyle = overlay;
    context.fillRect(0, 0, width, height);
  }

  const mime = resolveOutputMime(output.mimeType);
  return canvasToFile(canvas, resolveOutputFileName(output.fileName, mime), mime, 0.92).then(file => ({file, width, height}));
};

/**
 * Which crop preset a content type frames its cover at (`ContentType::coverCropPreset()`): at its own ratio only when
 * every network that takes a custom cover keeps that ratio (a Facebook feed video), else at 9:16.
 */
export const coverCropPresetFor = (rules: Array<{supportsCustomVideoCover: boolean; coverCropPreset: CropPreset}>): CropPreset => {
  const withCover = rules.filter(rule => rule.supportsCustomVideoCover);
  if (withCover.length > 0 && withCover.every(rule => rule.coverCropPreset === 'original')) return 'original';
  return '9:16';
};
