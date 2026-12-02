import {isString, plainText, transform} from '../post-helpers.js';

import {booleanViolations, isNull} from './shared.js';
import type {NetworkRules, PostMeta, RuleViolation} from './types.js';

export const YOUTUBE_TITLE_MAX = 100;
export const YOUTUBE_DESCRIPTION_MAX_BYTES = 5000;

/** The 15 categories YouTube takes (TryPost `Enums\YouTube\Category`); People & Blogs is the default. */
export const YOUTUBE_CATEGORIES = ['2', '23', '27', '24', '20', '26', '1', '10', '25', '29', '22', '15', '28', '17', '19'] as const;
export const YOUTUBE_DEFAULT_CATEGORY = '22';
export const YOUTUBE_PRIVACY_STATUSES = ['public', 'unlisted', 'private'] as const;
export const YOUTUBE_LICENSES = ['youtube', 'creativeCommon'] as const;

/** The English label of each category, in the order the composer lists them (TryPost `Category::labelKey`; the web translates them). */
export const YOUTUBE_CATEGORY_LABELS: Record<(typeof YOUTUBE_CATEGORIES)[number], string> = {
  '2': 'Autos & Vehicles',
  '23': 'Comedy',
  '27': 'Education',
  '24': 'Entertainment',
  '20': 'Gaming',
  '26': 'Howto & Style',
  '1': 'Film & Animation',
  '10': 'Music',
  '25': 'News & Politics',
  '29': 'Nonprofits & Activism',
  '22': 'People & Blogs',
  '15': 'Pets & Animals',
  '28': 'Science & Technology',
  '17': 'Sports',
  '19': 'Travel & Events',
};

const FLAGS = ['notify_subscribers', 'embeddable', 'made_for_kids', 'is_ai_generated'] as const;

/** `YouTubeDescription::violation`: valid UTF-8 text of at most 5000 bytes; null means none set. */
export function youtubeDescriptionViolation(description: unknown): RuleViolation | null {
  if (description === null || description === undefined) return null;
  if (!isString(description) || /�/.test(description) || hasLoneSurrogate(description)) return {field: 'description', code: 'posts.form.youtube.description_invalid'};
  return youtubeDescriptionBytes(description) > YOUTUBE_DESCRIPTION_MAX_BYTES ? {field: 'description', code: 'posts.form.youtube.description_max'} : null;
}

/** What YouTube counts against the 5000: the UTF-8 bytes. */
export const youtubeDescriptionBytes = (description: string): number => new TextEncoder().encode(description).length;

/** `YouTubeDescription::resolve`: the description set on the post, or the post text when it is absent, blank or not text. */
export const youtubeDescription = (meta: PostMeta | null | undefined, content: string | null | undefined): string => {
  const description = meta?.description;
  return isString(description) && description.trim() !== '' ? description : (content ?? '');
};

const hasLoneSurrogate = (text: string): boolean => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);

/** The title the video goes out with (`YouTubeMetadata::title`): `meta.title`, else the first non-empty line of the text without < and >, cut to 100. */
export function youtubeTitle(meta: PostMeta | null | undefined, content: string): string {
  const title = meta?.title;
  if (isString(title) && title.trim() !== '') return title.trim();
  const lines = plainText(content).split('\n');
  const first = lines.map(line => line.replace(/[<>]/g, '').trim()).find(line => line !== '') ?? '';
  return Array.from(first).slice(0, YOUTUBE_TITLE_MAX).join('');
}

/** The category sent to YouTube: the stored id when it is one of the fifteen, else People & Blogs. */
export const youtubeCategoryId = (meta: PostMeta | null | undefined): string => {
  const id = String(meta?.category_id ?? '');
  return (YOUTUBE_CATEGORIES as readonly string[]).includes(id) ? id : YOUTUBE_DEFAULT_CATEGORY;
};

/** `YouTubeMetadata::violation`: a title with < or > is refused whatever the status. */
export function youtubeTitleViolation(meta: PostMeta | null | undefined): RuleViolation | null {
  const title = meta?.title;
  return isString(title) && /[<>]/.test(title) ? {field: 'title', code: 'posts.form.youtube.title_invalid'} : null;
}

/** `YouTubeMetadata::missingTitleViolation`: no title of its own and no text to take one from. */
export const youtubeMissingTitleViolation = (meta: PostMeta | null | undefined, content: string): RuleViolation | null =>
  youtubeTitle(meta, content) === '' ? {field: 'title', code: 'posts.form.youtube.title_required'} : null;

/** YouTube's settings (Shorts and videos): title, description, category, privacy, licence and the audience flags. */
export const youtubeRules: NetworkRules = {
  knownKeys: ['title', 'description', 'category_id', 'privacy_status', 'license', ...FLAGS],
  validate(meta: PostMeta): RuleViolation[] {
    const errors: RuleViolation[] = [];
    if (!isNull(meta.title) && !isString(meta.title)) errors.push({field: 'title', code: 'validation.string'});
    else if (isString(meta.title) && Array.from(meta.title).length > YOUTUBE_TITLE_MAX) errors.push({field: 'title', code: 'validation.max.string', params: {max: YOUTUBE_TITLE_MAX}});
    else errors.push(...transform(youtubeTitleViolation(meta), violation => [violation], []));
    errors.push(...transform(youtubeDescriptionViolation(meta.description), violation => [violation], []));
    if (!isNull(meta.category_id) && !(YOUTUBE_CATEGORIES as readonly unknown[]).includes(String(meta.category_id))) errors.push({field: 'category_id', code: 'validation.in'});
    if (!isNull(meta.privacy_status) && !(YOUTUBE_PRIVACY_STATUSES as readonly unknown[]).includes(meta.privacy_status)) errors.push({field: 'privacy_status', code: 'validation.in'});
    if (!isNull(meta.license) && !(YOUTUBE_LICENSES as readonly unknown[]).includes(meta.license)) errors.push({field: 'license', code: 'validation.in'});
    return [...errors, ...booleanViolations(meta, FLAGS)];
  },
  required(meta: PostMeta): RuleViolation | null {
    return youtubeDescriptionViolation(meta.description) ?? youtubeTitleViolation(meta);
  },
};
