import type {PostStatusValue} from '@plunk/types';
import {isUuid} from '@plunk/shared';

/**
 * Where the browser goes after the composer saves, a post is deleted or duplicated (TryPost `PublishPageRedirectsTest` and the redirects of
 * `PostController`). The composer opens over the page, so the rules are about the page's own address: the Publish list moves to the tab the
 * post landed on, every other page stays where it was, and what only meant "open this post" (`edit`, `post`, `compose`) never lingers.
 */
export type Query = Record<string, string | string[] | undefined>;

export interface PageRef {
  pathname: string;
  query: Query;
}

export const LIST_TABS = ['queue', 'drafts', 'sent', 'approvals'] as const;
export type ListTab = (typeof LIST_TABS)[number];

/** Parameters that only open something (the composer, a post's details) and are taken off the address afterwards. */
export const TRANSIENT_PARAMS = ['edit', 'post', 'compose', 'return'] as const;

const isListPage = (pathname: string): boolean => LIST_TABS.some(tab => pathname === `/publish/${tab}`);
export const isPublishPage = (pathname: string): boolean => isListPage(pathname) || pathname === '/publish/calendar' || pathname === '/publish/board' || pathname === '/publish';

/** The query as a string, keeping every key as it came (a dotted key stays dotted) and dropping the given ones. */
export function queryString(query: Query, drop: readonly string[] = TRANSIENT_PARAMS): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (drop.includes(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined && item !== '') params.append(key, item);
  }
  return params.toString();
}

const withQuery = (pathname: string, search: string): string => (search ? `${pathname}?${search}` : pathname);

/** The address of a page with its own filters but without the parameters that only opened something. */
export const cleanPublishHref = (page: PageRef): string => withQuery(page.pathname, queryString(page.query));

/** The tab a saved post lands on: scheduled and publishing posts in the queue, a post waiting for approval in approvals, drafts in drafts, the rest in sent. */
export const tabForStatus = (status: PostStatusValue): ListTab => (status === 'draft' ? 'drafts' : status === 'pending_approval' ? 'approvals' : status === 'scheduled' || status === 'publishing' ? 'queue' : 'sent');

/**
 * Where the Publish list goes after a save: the tab of the saved post, with the page's channel and filters. A calendar, a board or any other
 * page of the app stays as it was (null). The `edit` parameter that opened the post never stays.
 */
export function landingAfterSave(current: PageRef, saved: {status: PostStatusValue}): string | null {
  if (!isListPage(current.pathname)) return null;
  return withQuery(`/publish/${tabForStatus(saved.status)}`, queryString(current.query));
}

/** Where the page goes after a delete: a list, calendar or board keeps its own address (filters included) minus what only opened a post; other pages stay. */
export function landingAfterDelete(current: PageRef): string | null {
  return isPublishPage(current.pathname) ? cleanPublishHref(current) : null;
}

/** The address of a copy: the page that made it, with the copy open for editing; away from Publish, the drafts tab's edit address. */
export function hrefForCopy(current: PageRef, copyId: string): string {
  if (isPublishPage(current.pathname) && current.pathname !== '/publish') {
    const search = new URLSearchParams(queryString(current.query));
    search.set('edit', copyId);
    return withQuery(current.pathname, search.toString());
  }
  return `/publish/drafts?edit=${encodeURIComponent(copyId)}`;
}

/** The edit id of an address, when it is a valid id; a malformed one is ignored instead of failing the page. */
export function readEditId(query: Query): string | null {
  const value = Array.isArray(query.edit) ? query.edit[0] : query.edit;
  return typeof value === 'string' && isUuid(value) ? value : null;
}

/** The address that opens a post's details on its channel's page and tab, keeping the filters the user had (what a reconnect lands on). */
export function detailsHref(post: {id: string; status: PostStatusValue; socialAccountId: string | null}, current: PageRef): string {
  const search = new URLSearchParams(queryString(current.query, [...TRANSIENT_PARAMS, 'channel']));
  if (post.socialAccountId) search.set('channel', post.socialAccountId);
  search.set('post', post.id);
  return withQuery(`/publish/${tabForStatus(post.status)}`, search.toString());
}

/**
 * The page a `return` address names, only ever on this app: another host's address is read for its path, never followed, and the app's
 * own base path is not doubled. Dotted query keys come back as they were.
 */
export function safeReturnPath(value: string | null | undefined, options: {basePath?: string} = {}): string | null {
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value, 'http://app.invalid');
  } catch {
    return null;
  }
  let path = parsed.pathname;
  const base = (options.basePath ?? '').replace(/\/$/, '');
  if (base && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length) || '/';
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  return `${path}${parsed.search}`;
}
