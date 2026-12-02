import {displayLength, plainText} from '@plunk/shared';

/**
 * The first comment of an Instagram post, kept in `meta.thread_replies` like TryPost keeps a thread (`lib/threadReplies.ts`).
 * Instagram takes one text comment, never on a story.
 */
export interface ThreadReply {
  /** A stable key for the list, never sent. */
  key?: string;
  text: string;
  media: unknown[];
  /** A Threads reply can be a poll: its choices (the question is the text). */
  poll?: {options: string[]};
}

let sequence = 0;
export const newThreadReply = (): ThreadReply => ({key: `reply-${Date.now().toString(36)}-${(sequence += 1)}`, text: '', media: []});

/** The replies stored in a meta (a plain string is a text reply). */
export function threadRepliesOf(meta: Record<string, unknown> | null | undefined): ThreadReply[] {
  const replies = meta?.thread_replies;
  if (!Array.isArray(replies)) return [];
  return replies.map((reply, index): ThreadReply => {
    if (typeof reply === 'string') return {key: `stored-${index}`, text: reply, media: []};
    const record = reply !== null && typeof reply === 'object' ? (reply as Record<string, unknown>) : {};
    const parsed: ThreadReply = {key: typeof record.key === 'string' ? record.key : `stored-${index}`, text: typeof record.text === 'string' ? record.text : '', media: Array.isArray(record.media) ? record.media : []};
    const poll = record.poll;
    if (poll !== null && typeof poll === 'object' && !Array.isArray(poll)) {
      const options = (poll as Record<string, unknown>).options;
      parsed.poll = {...(poll as object), options: Array.isArray(options) ? options.map(option => (typeof option === 'string' ? option : '')) : []} as {options: string[]};
    }
    return parsed;
  });
}

/** What the server stores: the text and media only. */
export const toStoredReplies = (replies: ThreadReply[]): Array<{text: string; media: unknown[]; poll?: {options: string[]}}> => replies.map(({text, media, poll}) => (poll ? {text, media, poll} : {text, media}));

export const withReplies = (meta: Record<string, unknown>, replies: ThreadReply[]): Record<string, unknown> => {
  const next = {...meta};
  if (replies.length === 0) delete next.thread_replies;
  else next.thread_replies = toStoredReplies(replies);
  return next;
};

/** Whether a reply says nothing: no visible text (invisible characters count as none) and no media. */
export const isBlankThreadReply = (reply: ThreadReply | undefined): boolean => !reply || (plainText(reply.text).replace(/[\s​-‍⁠﻿­͏]/g, '') === '' && reply.media.length === 0);

/** The text Instagram receives, as the preview and the counter measure it. */
export const replyDisplayText = (text: string): string => plainText(text);

export const replyRemaining = (reply: ThreadReply, limit: number): number => limit - displayLength(replyDisplayText(reply.text));

/**
 * Why a card offers no first comment, or null when it does (TryPost `threadUnavailableKey`): a story takes none, and a
 * channel connected without the comment grant cannot post one.
 */
export function commentUnavailableMessage(contentType: string, repliesEnabled: boolean): string | null {
  if (contentType === 'instagram_story') return "Stories don't support a first comment. Remove the comment or change the post type.";
  if (!repliesEnabled) return 'Comments are not available on this network.';
  return null;
}

/** Whether the channel was connected with the grant to comment (`missing_permissions` names `thread_replies` otherwise). */
export const repliesEnabled = (account: {missing_permissions?: Record<string, unknown>}): boolean => !('thread_replies' in (account.missing_permissions ?? {}));
