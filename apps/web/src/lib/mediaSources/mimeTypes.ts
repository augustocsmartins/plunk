import {MEDIA_ALLOWED_MIME_TYPES} from '@plunk/shared';

/** What the Drive picker lets the user choose: the types a post accepts (and HEIC while the edge can convert it). */
export const ALLOWED_MIME_TYPES_LIST: string[] = [...MEDIA_ALLOWED_MIME_TYPES.image, ...MEDIA_ALLOWED_MIME_TYPES.video, 'application/pdf'];
export const HEIC_MIME_TYPES = ['image/heic', 'image/heif'];
