import {type ChannelInfo, type Composition, countHashtags, displayLength, plainText, validateComposition} from '@plunk/shared';
import {useMemo} from 'react';

import {type CompositionState, materialize} from './composition';
import {violationMessage} from './postMessages';
import type {ComposerAccount, ComposerScheduleMode} from './types';

export interface ComposerIssue {
  field: string;
  code: string;
  message: string;
  /** The channel the issue belongs to, or null for the whole post (schedule, labels). */
  accountId: string | null;
  params?: Record<string, string | number>;
}

export interface ComposerValidation {
  issues: ComposerIssue[];
  /** Issues of one channel, in the order the rules found them. */
  byAccount: Record<string, ComposerIssue[]>;
  /** The first issue that stops a schedule or publish; a draft is never blocked. */
  blocking: ComposerIssue | null;
}

export const channelInfo = (accounts: ComposerAccount[]): Map<string, ChannelInfo> =>
  new Map(accounts.map(account => [account.id, {id: account.id, network: account.platform, metaLogin: account.meta_login ?? null, hasPostingSchedule: account.has_posting_schedule, repliesEnabled: !('thread_replies' in account.missing_permissions)}]));

const DESTINATION = /^destinations\.(\d+)(?:\.(.*))?$/;

/**
 * The problems of the composition if it were scheduled (or published now) as it stands, from the same shared rules the API
 * runs, grouped by channel. The composer shows them and blocks the schedule button on them; saving a draft ignores them.
 */
export function composerValidation(state: CompositionState, accounts: ComposerAccount[], mode: ComposerScheduleMode, scheduledInstant: string, now: Date = new Date()): ComposerValidation {
  const status = mode === 'now' ? 'publishing' : 'scheduled';
  const queue = mode === 'next' || mode === 'top' ? mode : null;
  const composition = materialize(state, accounts, status, queue);
  const input = {...composition, scheduled_at: status === 'scheduled' && !queue ? scheduledInstant || null : null} as unknown as Composition;
  const result = validateComposition(input, channelInfo(accounts), now);

  const permissionIssues: ComposerIssue[] = composition.destinations.flatMap(destination => {
    const channel = accounts.find(candidate => candidate.id === destination.social_account_id);
    const missing = channel?.missing_permissions.thread_replies;
    const replies = (destination.meta as {thread_replies?: unknown[]} | undefined)?.thread_replies;
    return channel && missing && Array.isArray(replies) && replies.length > 0 ? [{field: 'thread_replies.permission', code: 'channel_permission', message: missing.message, accountId: channel.id}] : [];
  });
  const issues: ComposerIssue[] = result.errors.map(violation => {
    const match = DESTINATION.exec(violation.field);
    const accountId = match ? (composition.destinations[Number(match[1])]?.social_account_id ?? null) : null;
    return {field: match?.[2] ?? violation.field, code: violation.code, message: violationMessage(violation), accountId, params: violation.params};
  });
  issues.push(...permissionIssues);
  const byAccount: Record<string, ComposerIssue[]> = {};
  for (const issue of issues) if (issue.accountId) (byAccount[issue.accountId] ??= []).push(issue);
  return {issues, byAccount, blocking: issues[0] ?? null};
}

export function useComposerValidation(state: CompositionState, accounts: ComposerAccount[], mode: ComposerScheduleMode, scheduledInstant: string): ComposerValidation {
  return useMemo(() => composerValidation(state, accounts, mode, scheduledInstant), [state, accounts, mode, scheduledInstant]);
}

/** Characters and hashtags left against the limits the channel serves (`remainingCharacters`); null when there is no limit. */
export function remaining(account: ComposerAccount, content: string): {characters: number | null; hashtags: number | null} {
  const text = plainText(content);
  return {
    characters: account.max_content_length > 0 ? account.max_content_length - displayLength(text) : null,
    hashtags: account.max_hashtags === null ? null : account.max_hashtags - countHashtags(text),
  };
}
