import {plainText, YOUTUBE_CATEGORIES, YOUTUBE_CATEGORY_LABELS, YOUTUBE_DEFAULT_CATEGORY, YOUTUBE_DESCRIPTION_MAX_BYTES, youtubeDescription, youtubeDescriptionBytes, youtubeTitle} from '@plunk/shared';

export {YOUTUBE_DESCRIPTION_MAX_BYTES, youtubeDescriptionBytes};

type Meta = Record<string, unknown> | null | undefined;

/** The text of a field, or null when it is blank (TryPost `toNullableText`); the text is kept as typed, spaces included. */
export const toNullableText = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);

/** The categories in the order YouTube's composer lists them, each with the label the interface translates. */
export const CATEGORY_OPTIONS = YOUTUBE_CATEGORIES.map(value => ({value, label: YOUTUBE_CATEGORY_LABELS[value]}));
export const PRIVACY_OPTIONS = [
  {value: 'public', label: 'Public'},
  {value: 'unlisted', label: 'Unlisted'},
  {value: 'private', label: 'Private'},
] as const;
export const LICENSE_OPTIONS = [
  {value: 'youtube', label: 'Standard YouTube License'},
  {value: 'creativeCommon', label: 'Creative Commons - Attribution'},
] as const;

/** What a channel's meta holds, as the panel shows it: the defaults of a video that was never touched. */
export const categoryOf = (meta: Meta): string => (typeof meta?.category_id === 'string' && meta.category_id !== '' ? meta.category_id : YOUTUBE_DEFAULT_CATEGORY);
export const privacyOf = (meta: Meta): string => (typeof meta?.privacy_status === 'string' ? meta.privacy_status : 'public');
export const licenseOf = (meta: Meta): string => (typeof meta?.license === 'string' ? meta.license : 'youtube');
export const flagOf = (meta: Meta, key: string, fallback: boolean): boolean => (typeof meta?.[key] === 'boolean' ? (meta[key] as boolean) : fallback);

/** The title the video goes out with: the explicit one, else the first non-empty line of the caption, the same rule the publisher uses. */
export const titleOf = (meta: Meta, caption: string): string => youtubeTitle(meta ?? null, caption);

/** The description the video goes out with: the one set on the post, else the text of the post (what the publisher sends). */
export const descriptionOf = (meta: Meta, caption: string): string => youtubeDescription(meta ?? null, plainText(caption));
