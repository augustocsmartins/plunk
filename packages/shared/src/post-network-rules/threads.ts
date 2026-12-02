import {isString} from '../post-helpers.js';
import {normalizePoll, pollFirstViolation, pollFormatErrors, pollOptionsCountViolation} from '../post-poll-rules.js';

import {isNull} from './shared.js';
import type {NetworkRules, PostMeta, RuleViolation} from './types.js';

export const THREADS_TOPIC_MAX = 50;

/** A topic as the API takes it: trimmed, without a leading # (`PostPlatformMetaRules::threadsTopicTag`). */
export const threadsTopicTag = (value: string): string => value.trim().replace(/^#+/, '');

/** 1 to 50 characters after the leading # is dropped, without . or &. */
export const isThreadsTopicTag = (value: string): boolean => {
  const tag = threadsTopicTag(value);
  return tag !== '' && Array.from(tag).length <= THREADS_TOPIC_MAX && !/[.&]/.test(tag);
};

/** What a Threads poll stores: its choices, trimmed, and nothing else (a length or a switch another network takes is dropped). */
export const threadsPollOf = (poll: PostMeta): PostMeta => ({options: normalizePoll(poll).options});

/** Threads' settings: the topic and the poll (on `threads_poll`). Replies are `thread_replies`, shared with Instagram's first comment. */
export const threadsRules: NetworkRules = {
  knownKeys: ['topic_tag', 'poll'],
  validate(meta: PostMeta, type): RuleViolation[] {
    const errors: RuleViolation[] = [];
    if (!isNull(meta.topic_tag) && !(isString(meta.topic_tag) && isThreadsTopicTag(meta.topic_tag))) errors.push({field: 'topic_tag', code: 'posts.form.threads.topic_invalid'});
    const poll = meta.poll;
    if (!isNull(poll)) {
      if (typeof poll !== 'object' || Array.isArray(poll)) errors.push({field: 'poll', code: 'posts.form.poll.poll_object'});
      else {
        const options = (poll as PostMeta).options;
        if (!isNull(options) && !Array.isArray(options)) errors.push({field: 'poll.options', code: 'posts.form.poll.options_list'});
        else if (Array.isArray(options)) {
          const count = pollOptionsCountViolation(options);
          if (count) errors.push(count);
          if (options.some(option => !isNull(option) && !isString(option))) errors.push({field: 'poll.options', code: 'posts.form.poll.choice_text'});
        }
      }
    }
    if (type === 'threads_poll' && errors.length === 0) errors.push(...pollFormatErrors(meta));
    // A reply of the thread can be a poll too, under the same rules (`ThreadReplies::pollFormatErrors`).
    const replies = Array.isArray(meta.thread_replies) ? meta.thread_replies : [];
    replies.forEach((reply, index) => {
      const replyPoll = reply !== null && typeof reply === 'object' ? (reply as PostMeta).poll : undefined;
      if (replyPoll !== null && typeof replyPoll === 'object' && !Array.isArray(replyPoll) && Object.keys(replyPoll).length > 0) {
        errors.push(...pollFormatErrors({poll: normalizePoll(replyPoll as PostMeta)}, `thread_replies.${index}.`));
      }
    });
    return errors;
  },
  required: (meta, type) => (type === 'threads_poll' ? pollFirstViolation(meta) : null),
};
