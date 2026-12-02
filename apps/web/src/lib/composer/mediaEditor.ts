import {type ContentType, type CropPreset, isContentType, mediaRules as sharedMediaRules, USER_TAGS_MAX} from '@plunk/shared';

import {ADJUSTMENTS, blankImageEdit, hasPixelChanges, type ImageEdit, type ImageSize, presetRatio} from '../media/imageCrop';
import {isGif, isImage, isVideo} from '../media/mediaType';
import type {MediaItem} from './types';

export {USER_TAGS_MAX};

/** The media rules of a post type as the editor reads them (TryPost `MediaRules`, camel cased). */
export interface EditorRules {
  cropPresets: CropPreset[];
  supportsImageAltText: boolean;
  supportsVideoAltText: boolean;
  supportsUserTags: boolean;
  supportsVideoCover: boolean;
  supportsCustomVideoCover: boolean;
  coverCropPreset: CropPreset;
  aspectRatioMin: number | null;
  aspectRatioMax: number | null;
}

export type EditorTab = 'edit' | 'alt' | 'tags' | 'thumbnail';
export type CoverSource = 'frame' | 'image';
export type UserTag = {username: string; x: number; y: number};

/** An uploaded cover as the editor holds it: the stored item or a picked file, and how it is framed. */
export interface CoverImage {
  url: string;
  item: MediaItem | null;
  file: File | null;
  crop: ImageEdit;
  natural: ImageSize | null;
}

/** The whole edit of one item: the pixel half (`ImageEdit`) and what is written about it. */
export interface MediaEdit extends ImageEdit {
  altText: string;
  userTags: UserTag[];
  coverOffsetMs: number | null;
  coverImage: CoverImage | null;
  coverSource: CoverSource;
}

/** Instagram Reels, YouTube Shorts and Facebook Reels show a cover at 9:16 and crop anything else to its middle. */
export const COVER_CROP_PRESET: CropPreset = '9:16';
/** How far a stored cover's ratio may be from its preset's and still count as framed (rounding of real image sizes). */
const COVER_RATIO_TOLERANCE = 0.01;

/** Media rules of each known post type, in order; unknown or empty types are skipped. */
export const rulesFor = (contentTypes: string[]): EditorRules[] =>
  contentTypes.flatMap(type => {
    if (!isContentType(type)) return [];
    const rules = sharedMediaRules(type as ContentType);
    return [
      {
        cropPresets: rules.crop_presets,
        supportsImageAltText: rules.supports_alt_text,
        supportsVideoAltText: rules.supports_video_alt_text,
        supportsUserTags: rules.supports_user_tags,
        supportsVideoCover: rules.supports_video_cover,
        supportsCustomVideoCover: rules.supports_custom_video_cover,
        coverCropPreset: rules.cover_crop_preset,
        aspectRatioMin: rules.aspect_ratio_min,
        aspectRatioMax: rules.aspect_ratio_max,
      },
    ];
  });

/** One post type: its rows; several types in step 1 or none: the no-channel row. */
export const presetValuesFor = (rules: EditorRules[], defaults: CropPreset[]): CropPreset[] => (rules.length === 1 ? rules[0]!.cropPresets : defaults);

/** How an uploaded cover is framed (`ContentType::coverCropPreset()`): at its own ratio only when every network taking it keeps it, else 9:16. */
export const coverCropPresetFor = (rules: EditorRules[]): CropPreset => {
  const coverRules = rules.filter(rule => rule.supportsCustomVideoCover);
  if (coverRules.length === 0) return COVER_CROP_PRESET;
  return coverRules.every(rule => rule.coverCropPreset === 'original') ? 'original' : COVER_CROP_PRESET;
};

type OptionalTab = {tab: EditorTab; offeredBy: (rule: EditorRules) => boolean};
const VIDEO_TABS: OptionalTab[] = [
  {tab: 'thumbnail', offeredBy: rule => rule.supportsVideoCover || rule.supportsCustomVideoCover},
  {tab: 'alt', offeredBy: rule => rule.supportsVideoAltText},
];
const IMAGE_TABS: OptionalTab[] = [
  {tab: 'alt', offeredBy: rule => rule.supportsImageAltText},
  {tab: 'tags', offeredBy: rule => rule.supportsUserTags},
];
const offered = (tabs: OptionalTab[], rules: EditorRules[]): EditorTab[] => tabs.filter(({offeredBy}) => rules.some(offeredBy)).map(({tab}) => tab);

/** Tabs the editor offers for an item; an empty list means no pencil. */
export function editorTabsFor(item: MediaItem, rules: EditorRules[]): EditorTab[] {
  if (isVideo(item)) return offered(VIDEO_TABS, rules);
  if (!isImage(item) || isGif(item)) return [];
  return ['edit', ...offered(IMAGE_TABS, rules)];
}

/** An untouched edit: no crop, turn, flip, filter or metadata. */
export const blankMediaEdit = (preset: CropPreset = 'original'): MediaEdit => ({...blankImageEdit(preset), altText: '', userTags: [], coverOffsetMs: null, coverImage: null, coverSource: 'frame'});

const storedSize = (item: MediaItem): ImageSize | null => (typeof item.meta?.width === 'number' && typeof item.meta?.height === 'number' ? {width: item.meta.width, height: item.meta.height} : null);

export const newCoverImage = (url: string, item: MediaItem | null, file: File | null, preset: CropPreset): CoverImage => ({url, item, file, crop: blankMediaEdit(preset), natural: null});

export const storedCoverImage = (item: MediaItem, coverPreset: CropPreset): CoverImage | null => {
  const cover = item.meta?.cover;
  if (!cover) return null;
  return {...newCoverImage(cover.url, cover, null, coverPreset), natural: storedSize(cover)};
};

/** Where the item's cover comes from. A cover sent without its source (the API or MCP) is an uploaded image. */
export const storedCoverSource = (item: Pick<MediaItem, 'meta'>): CoverSource => item.meta?.cover_source ?? (item.meta?.cover ? 'image' : 'frame');

/** The item's edit as the editor opens it; a stored cover is framed at `coverPreset`. */
export const createMediaEdit = (item: MediaItem, coverPreset: CropPreset): MediaEdit => ({
  ...blankMediaEdit(),
  altText: item.meta?.alt_text ?? '',
  userTags: [...(item.meta?.user_tags ?? [])],
  coverOffsetMs: item.meta?.cover_offset_ms ?? null,
  coverImage: storedCoverImage(item, coverPreset),
  coverSource: storedCoverSource(item),
});

/** The source the edit saves: an image picked but never uploaded leaves the source as it was saved. */
export const savedCoverSource = (edit: MediaEdit, item: Pick<MediaItem, 'meta'>): CoverSource => {
  if (edit.coverImage) return edit.coverSource;
  return edit.coverSource === 'image' ? storedCoverSource(item) : 'frame';
};

/** Whether the user reframed the cover: its 9:16 ratio is where it starts, so only a moved frame, a turn, a flip or an adjustment counts. */
export const hasCoverCropChanges = (crop: ImageEdit): boolean => hasPixelChanges({...crop, preset: 'original'});

const fitsCropPreset = (preset: CropPreset, size: ImageSize): boolean => {
  const ratio = presetRatio(preset, size);
  return ratio === null || Math.abs(size.width / size.height - ratio) <= COVER_RATIO_TOLERANCE;
};

/** Whether a cover image needs cropping to save: a new file, a reframed crop, or a stored image whose ratio is not its preset's. */
export const coverNeedsRender = (cover: CoverImage): boolean => {
  if (cover.file) return true;
  if (hasCoverCropChanges(cover.crop)) return true;
  return cover.natural ? !fitsCropPreset(cover.crop.preset, cover.natural) : false;
};

/** Picking a frame drops a saved cover image; picking an image and not uploading one yet leaves the cover as it was saved. */
const dropsCover = (edit: MediaEdit, item: MediaItem): boolean => edit.coverSource !== 'image' && Boolean(item.meta?.cover);

export const hasCoverImageChange = (edit: MediaEdit, item: MediaItem): boolean => {
  if (!edit.coverImage) return dropsCover(edit, item);
  if (coverNeedsRender(edit.coverImage)) return true;
  return edit.coverImage.item?.id !== item.meta?.cover?.id;
};

/** A network that takes a cover image but no frame time (YouTube) needs the picked frame as an image. */
const takesFrameAsImage = (rule: EditorRules): boolean => rule.supportsCustomVideoCover && !rule.supportsVideoCover;

/** Whether applying the edit takes a screenshot of the video as its cover (a network with no frame time, a frame that moved). */
export function needsFrameCapture(item: MediaItem, edit: MediaEdit, rules: EditorRules[]): boolean {
  if (!isVideo(item) || savedCoverSource(edit, item) !== 'frame' || !rules.some(takesFrameAsImage)) return false;
  if (edit.coverOffsetMs === null) return false;
  if (!edit.coverImage && edit.coverSource === 'frame') return true;
  return edit.coverOffsetMs !== item.meta?.cover_offset_ms;
}

export const hasMetaChanges = (edit: MediaEdit, item: MediaItem): boolean =>
  edit.altText.trim() !== (item.meta?.alt_text ?? '').trim() ||
  JSON.stringify(edit.userTags) !== JSON.stringify(item.meta?.user_tags ?? []) ||
  (edit.coverOffsetMs ?? 0) !== (item.meta?.cover_offset_ms ?? 0) ||
  savedCoverSource(edit, item) !== storedCoverSource(item) ||
  hasCoverImageChange(edit, item);

/** Whether applying the edit changes anything of the item. */
export const hasEditChanges = (edit: MediaEdit, item: MediaItem): boolean => hasPixelChanges(edit) || hasMetaChanges(edit, item);

export {ADJUSTMENTS};

/**
 * The item after the edit's written part: alt text (blank removes it), people, frame time and cover. The pixels (crop, filters) are
 * rendered by the caller and replace the file; the cover image is the item the caller uploaded for it.
 */
export function withEditedMeta(item: MediaItem, edit: MediaEdit, cover: MediaItem | null): MediaItem {
  const meta: NonNullable<MediaItem['meta']> = {...item.meta};
  const alt = edit.altText.trim();
  if (alt) meta.alt_text = alt;
  else delete meta.alt_text;
  if (edit.userTags.length > 0) meta.user_tags = edit.userTags.map(tag => ({...tag}));
  else delete meta.user_tags;
  if (isVideo(item)) {
    if (edit.coverOffsetMs === null) delete meta.cover_offset_ms;
    else meta.cover_offset_ms = Math.round(edit.coverOffsetMs);
    const source = savedCoverSource(edit, item);
    if (cover) {
      meta.cover = cover;
      meta.cover_source = source;
    } else if (edit.coverImage?.item) {
      meta.cover = edit.coverImage.item;
      meta.cover_source = source;
    } else if (source === 'frame') {
      delete meta.cover;
      delete meta.cover_source;
      if (edit.coverOffsetMs !== null) meta.cover_source = 'frame';
    }
  }
  return {...item, meta};
}

/** A tag's position clamped to the image: x and y are fractions between 0 and 1. */
export const clampTag = (tag: UserTag): UserTag => ({...tag, x: Math.min(1, Math.max(0, tag.x)), y: Math.min(1, Math.max(0, tag.y))});

/** Usernames Instagram takes for a tag: letters, numbers, periods and underscores, up to 30; the @ is dropped. */
export const normalizeTagUsername = (value: string): string | null => {
  const username = value.trim().replace(/^@+/, '');
  return /^[A-Za-z0-9._]{1,30}$/.test(username) ? username : null;
};

/** Whether another tag fits (the limit is 20 per image). */
export const canTagMore = (tags: UserTag[]): boolean => tags.length < USER_TAGS_MAX;
