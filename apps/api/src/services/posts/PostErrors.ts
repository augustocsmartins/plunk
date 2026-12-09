import type {RuleViolation} from '@plunk/shared';

import {ConflictError, type FieldError, ValidationError} from '../../exceptions/index.js';

/** English text of the translation keys the post services raise (keys are the TryPost `lang/en` keys). */
export const POST_MESSAGES: Record<string, string> = {
  'posts.errors.queue_order_stale': 'The queue changed since you opened it. Refresh and try again.',
  'posts.errors.queue_requires_schedule': 'This channel has no posting times yet. Add posting times in the channel settings to use the queue.',
  'posts.errors.queue_with_scheduled_at': 'Choose either a queue position or a date and time, not both.',
  'posts.errors.queue_busy': 'The queue is being updated. Please try again.',
  'posts.errors.choose_channel': 'Choose a channel before scheduling or publishing this post.',
  'posts.errors.media_expired': 'This upload expired. Add the file again.',
  'posts.errors.media_not_public': 'This media is not reachable from the internet, so the networks cannot fetch it. Check the public storage URL (S3_PUBLIC_URL).',
  'posts.errors.cover_not_image': 'The cover must be a still image.',
  'posts.errors.retry_not_failed': 'Only failed posts with a channel can be retried.',
  'posts.errors.retry_confirm_comment': 'Did you check Instagram and confirm the first comment is missing?',
  'posts.errors.retry_changed': 'The post changed while it was being retried; nothing was retried.',
  'posts.errors.instagram.comment_unconfirmed': "Instagram didn't confirm the comment. Check the post on Instagram before trying again.",
  'posts.errors.network_not_supported': 'Publishing to this network is not available yet.',
  'posts.approvals.errors.not_pending': 'This post is no longer waiting for approval.',
  'posts.approvals.errors.time_passed': 'The requested time has passed. Choose a new time.',
  'posts.approvals.errors.forbidden': 'Only members who publish directly can approve or reject posts.',
  'posts.recurrence.errors.not_scheduled': 'Only scheduled posts can repeat.',
  'posts.recurrence.errors.too_far': 'The last occurrence must be before 2038.',
  'notes.errors.too_long': 'Notes can have up to 2000 characters.',
  'notes.errors.invalid_emoji': 'Pick a single emoji.',
  'posts.flash.cannot_delete_published': 'Sent posts cannot be deleted.',
  'posts.edit.compliance.requires_content_or_media': 'Add text or media before scheduling or publishing.',
  'calendar.reschedule.errors.pending': 'This post is waiting for approval and cannot be moved.',
  'calendar.reschedule.errors.publishing_soon': 'This post is about to be published and cannot be moved.',
  'calendar.reschedule.errors.slot_taken': 'That posting time was taken. Pick another one.',
  'calendar.reschedule.errors.past': 'Pick a time in the future.',
  'calendar.reschedule.errors.too_far': 'Pick an earlier date.',
  'posts.form.instagram.music.requires_facebook': 'Music needs an Instagram account connected through Facebook.',
  'posts.form.instagram.music.search_failed': "Couldn't load music from Instagram. Try again.",
  'posts.form.instagram.music.too_many_searches': 'Too many music searches. Wait a minute and try again.',
  'posts.form.thread.instagram_story': 'Stories cannot have a first comment.',
  'posts.form.thread.unsupported': 'This network does not take replies.',
  'posts.form.thread.too_many': 'Add only one first comment.',
  'posts.form.thread.comment_empty': 'The first comment cannot be empty.',
  'posts.form.thread.comment_too_long': 'The first comment is too long.',
  'posts.form.tiktok.privacy_required': 'TikTok privacy level is required when publishing.',
  'posts.form.tiktok.privacy.private_disabled_branded': 'Branded content visibility cannot be set to private.',
  'posts.form.tiktok.creator_info_unavailable': "TikTok didn't answer. Try again in a moment.",
  'posts.form.tiktok.creator_info_limit_reached': 'TikTok posting limit reached; scheduled posts will retry automatically.',
  'validation.required': 'This field is required.',
  'validation.exists': 'The selected value is invalid.',
  'validation.in': 'The selected value is invalid.',
  'validation.date': 'This is not a valid date.',
  'validation.after': 'The date must be in the future.',
  'validation.before': 'The date is too far in the future.',
  'validation.distinct': 'This value is repeated.',
  'validation.prohibited': 'This field is not allowed.',
  'validation.prohibits': 'This field cannot be combined with the other one.',
  'validation.prohibited_unless': 'This field is only allowed when scheduling.',
  'validation.boolean': 'This must be true or false.',
  'validation.string': 'This must be text.',
  'validation.array': 'This must be a list.',
  'validation.uuid': 'This is not a valid id.',
  'validation.min.array': 'Add at least one item.',
  'validation.max.string': 'This is too long.',
  'validation.max.array': 'There are too many items.',
  'create.ideas.errors.empty': 'Add a title, some text or media to save this idea.',
  'create.ideas.errors.stale_order': 'The groups changed since you loaded the page. Refresh and try again.',
  'create.ideas.errors.stale_idea_order': 'Ideas changed since you loaded the page. Refresh and try again.',
  'create.templates.errors.visibility_owner_only': 'Only the creator can change who can see this template.',
  'validation.regex': 'This format is invalid. Use a color like #FF5733.',
};

export const EDIT_BLOCKED_MESSAGE = 'This post can no longer be edited.';
export const PUBLISHING_MESSAGE = 'This post is being published and cannot be changed.';

export const messageFor = (code: string): string => POST_MESSAGES[code] ?? code;

export const fieldError = (field: string, code: string): FieldError => ({field, message: messageFor(code), code});

export const violationErrors = (violations: ReadonlyArray<Pick<RuleViolation, 'field' | 'code'>>): FieldError[] =>
  violations.map(violation => fieldError(violation.field, violation.code));

/** A 422 with one field error whose code is a TryPost translation key. */
export const postValidation = (field: string, code: string): ValidationError => new ValidationError([fieldError(field, code)], messageFor(code));

/** Raised when the channel queue lock stays busy past its wait (409). */
export class QueueBusyError extends ConflictError {
  constructor() {
    super(POST_MESSAGES['posts.errors.queue_busy']!, undefined);
    this.name = 'QueueBusyError';
  }
}
