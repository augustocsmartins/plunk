import {z} from 'zod';

import type {FacebookInstagramConfig} from '../../app/instagramConfig.js';
import {FACEBOOK_GRAPH_URL, InstagramAdapter, InstagramAdapterError} from './InstagramAdapter.js';
import {isTransientGraphFailure} from './MetaGraphError.js';
import {mergeManagedPages} from './MetaManagedPageList.js';
import type {SocialConnection} from './SocialAdapter.js';

const REQUIRED_SCOPES = [
  'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish',
  'instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata',
];
export const INSTAGRAM_FACEBOOK_DEFAULT_SCOPES = ['public_profile', 'business_management', 'instagram_manage_insights', ...REQUIRED_SCOPES];
const CONSENT_REQUIRED_SCOPES = ['instagram_content_publish', 'pages_show_list', 'pages_read_engagement', 'instagram_basic'];
const PUBLISH_SCOPE = 'instagram_content_publish';
export const FACEBOOK_DEFAULT_SCOPES = ['public_profile', 'business_management', 'pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'read_insights', 'pages_read_user_content', 'pages_manage_engagement'];
const PAGE_FIELDS = 'id,name,access_token,instagram_business_account';
const LOOKUP_CONCURRENCY = 20;
const MAX_CONTINUATIONS = 25;
const graphId = z.string().trim().min(1);
const graphPage = z.object({
  data: z.array(z.unknown()).default([]),
  paging: z.object({next: z.unknown().optional()}).nullish(),
});
const pageSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  access_token: z.string().nullish(),
  instagram_business_account: z.object({id: graphId}).nullish(),
});

export type InstagramConnectionFailure = 'missing_permission' | 'no_pages' | 'page_access' | 'incomplete' | 'wrong_account' | 'page_not_found' | 'all_connected' | 'publish_permission_missing' | 'pages_read_incomplete' | 'consent_required';

export class InstagramConnectionError extends Error {
  constructor(readonly reason: InstagramConnectionFailure) {
    super(reason);
  }
}

export class InstagramFacebookOAuth extends InstagramAdapter {
  constructor(private readonly facebook: FacebookInstagramConfig, private readonly pagesOnly = false) {
    super(facebook);
  }

  override getAuthorizationUrl(state: string, switchAccount = false): string {
    const url = new URL(`https://www.facebook.com/${this.facebook.graphApiVersion}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: this.facebook.appId,
      redirect_uri: this.facebook.redirectUri,
      state,
      response_type: 'code',
      ...(this.facebook.oauthConfigId
        ? {config_id: this.facebook.oauthConfigId, override_default_response_type: 'true'}
        : {scope: this.requestedScopes().join(',')}),
      ...(switchAccount
        ? {auth_type: 'rerequest,reauthenticate'}
        : this.facebook.oauthConfigId ? {} : {auth_type: 'rerequest'}),
    }).toString();
    return url.href;
  }

  async discover(code: string, filter?: (ids: string[]) => Promise<Set<string>>, requestedScopes: string[] | null = this.requestedScopes()): Promise<SocialConnection[]> {
    const common = {client_id: this.facebook.appId, client_secret: this.facebook.appSecret};
    const shortToken = await this.exchange({...common, redirect_uri: this.facebook.redirectUri, code});
    const userToken = await this.exchange({...common, grant_type: 'fb_exchange_token', fb_exchange_token: shortToken});
    const signal = AbortSignal.timeout(25_000);
    const headers = {Authorization: `Bearer ${userToken}`};
    // Meta asks integrators to touch the Facebook profile as part of their connection flow.
    await this.request(this.facebookUrl('me', {fields: 'id,name'}), {headers, signal}).catch(() => undefined);

    let continuations = 0;
    let incomplete = false;
    const read = async (path: string, fields?: string, partial = false, singlePage = false, onPage?: (rows: unknown[]) => void) => {
      let url = this.facebookUrl(path, {limit: '100', ...(fields && {fields})});
      const rows: unknown[] = [];
      const seenCursors = new Set<string>([url.href]);
      let fetched = 0;
      for (;;) {
        if (!partial && fetched >= 100) throw new InstagramConnectionError('incomplete');
        let body: Record<string, unknown>;
        try {
          body = await this.request(url, {headers, signal});
        } catch (error) {
          if (!partial || fetched === 0) throw error;
          incomplete = true;
          return rows;
        }
        const result = graphPage.safeParse(body);
        if (!result.success) throw new InstagramAdapterError('INVALID_RESPONSE');
        fetched++;
        rows.push(...result.data.data);
        onPage?.(result.data.data);
        const next = result.data.paging?.next;
        if (typeof next !== "string" || !next.trim()) return rows;
        if (singlePage) { incomplete = true; return rows; }
        if (signal.aborted) {
          if (partial) { incomplete = true; return rows; }
          throw new InstagramConnectionError('incomplete');
        }
        let nextUrl: URL;
        try { nextUrl = new URL(next); } catch {
          if (partial) { incomplete = true; return rows; }
          throw new InstagramConnectionError('incomplete');
        }
        if (nextUrl.protocol !== "https:" || nextUrl.host !== "graph.facebook.com") {
          if (partial) { incomplete = true; return rows; }
          throw new InstagramConnectionError("incomplete");
        }
        const continuation = nextUrl.href;
        if ((!partial && seenCursors.has(continuation)) || (partial && ++continuations > MAX_CONTINUATIONS)) {
          if (partial) { incomplete = true; return rows; }
          throw new InstagramConnectionError('incomplete');
        }
        seenCursors.add(continuation);
        url = nextUrl;
      }
    };

    let permissions: {permission: string; status: string}[];
    const reportedPermissions: {permission: string; status: string}[] = [];
    const parsePermissions = (rows: unknown[]) => rows.flatMap(row => {
      const parsed = z.object({permission: z.string().min(1), status: z.string()}).safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
    try {
      const rows = (this.facebook.oauthConfigId || (this.pagesOnly && requestedScopes === null))
        ? await read('me/permissions', undefined, false, false, page => {
          reportedPermissions.push(...parsePermissions(page));
        })
        : (await this.request(this.facebookUrl('me/permissions', {}), {headers, signal})).data;
      permissions = parsePermissions(z.array(z.unknown()).parse(rows));
    } catch (error) {
      if (this.facebook.oauthConfigId || (this.pagesOnly && requestedScopes === null)) {
        const reportedStatuses = new Map(reportedPermissions.map(({permission, status}) => [permission, status]));
        if (['declined', 'expired'].includes(reportedStatuses.get(this.pagesOnly ? 'pages_manage_posts' : PUBLISH_SCOPE) ?? '')) {
          throw new InstagramConnectionError(this.pagesOnly ? 'publish_permission_missing' : 'missing_permission');
        }
        if (this.pagesOnly && requestedScopes === null) throw new InstagramConnectionError('consent_required');
        throw error;
      }
      permissions = (requestedScopes ?? []).map(permission => ({permission, status: 'granted'}));
    }
    const statuses = new Map(permissions.map(({permission, status}) => [permission, status]));
    const scopes = (this.facebook.oauthConfigId || (this.pagesOnly && requestedScopes === null))
      ? permissions.filter(({status}) => status === 'granted').map(({permission}) => permission)
      : (requestedScopes ?? []).filter(scope => !['declined', 'expired'].includes(statuses.get(scope) ?? ''));
    if (this.pagesOnly && requestedScopes === null && !scopes.includes('pages_manage_posts') && !['declined', 'expired'].includes(statuses.get('pages_manage_posts') ?? '')) throw new InstagramConnectionError('consent_required');
    if (!scopes.includes(this.pagesOnly ? 'pages_manage_posts' : PUBLISH_SCOPE)) throw new InstagramConnectionError(this.pagesOnly ? 'publish_permission_missing' : 'missing_permission');

    const pages = await read('me/accounts', this.pagesOnly ? 'id,name,username,picture{url},access_token' : PAGE_FIELDS);
    if (scopes.includes('business_management')) {
      const businesses = await read('me/businesses', 'id', false, true).catch(() => {
        incomplete = true;
        return [];
      });
      const ids = businesses.flatMap(value => {
        const parsed = z.object({id: z.union([z.string().min(1), z.number().finite()])}).safeParse(value);
        return parsed.success && parsed.data.id ? [encodeURIComponent(String(parsed.data.id))] : [];
      });
      const edges = ids.slice(0, 100).flatMap(id => [`${id}/owned_pages`, `${id}/client_pages`]);
      for (let i = 0; i < edges.length && !signal.aborted; i += LOOKUP_CONCURRENCY) {
        const round = await Promise.all(edges.slice(i, i + LOOKUP_CONCURRENCY).map(async edge => {
          try {
            return await read(edge, this.pagesOnly ? 'id,name,username,picture{url},access_token' : PAGE_FIELDS, true);
          } catch (error) {
            if (!(error instanceof InstagramAdapterError && (
              ['REQUEST_REJECTED', 'TOKEN_REJECTED'].includes(error.code) ||
              (error.httpStatus !== undefined && !isTransientGraphFailure(error.httpStatus, {error: {code: error.metaCode}}))
            ))) {
              incomplete = true;
            }
            return [];
          }
        }));
        pages.push(...round.flat());
      }
    }

    if (this.pagesOnly) {
      const merged = mergeManagedPages(pages);
      const available = merged.filter(page => page.access_token?.trim());
      if (!available.length) throw new InstagramConnectionError(incomplete || signal.aborted ? 'pages_read_incomplete' : merged.length ? 'page_access' : 'no_pages');
      return available.map(page => ({platformUserId: page.id, username: typeof page.username === 'string' ? page.username : null, displayName: typeof page.name === 'string' ? page.name : null, avatarUrl: z.object({data: z.object({url: z.string().nullish()}).nullish()}).nullish().safeParse(page.picture).data?.data?.url ?? null, accessToken: page.access_token!, refreshToken: null, tokenExpiresAt: null, scopes, meta: {}}));
    }

    const eligible = new Map<string, {id: string; pageId: string; pageName: string | null; accessToken: string}>();
    let hasLinkedPage = false;
    for (const raw of mergeManagedPages(pages)) {
      const result = pageSchema.safeParse(raw);
      if (!result.success || !result.data.instagram_business_account) continue;
      const {id: pageId, name, access_token: accessToken, instagram_business_account: {id}} = result.data;
      hasLinkedPage = true;
      if (accessToken?.trim()) eligible.set(pageId, {id, pageId, pageName: name ?? null, accessToken});
    }
    if (!eligible.size) {
      throw new InstagramConnectionError(incomplete || signal.aborted ? 'incomplete' : hasLinkedPage ? 'page_access' : 'no_pages');
    }

    const accounts: SocialConnection[] = [];
    const allowed = filter ? await filter([...eligible.values()].map(candidate => candidate.id)) : null;
    const candidates = [...eligible.values()].filter(candidate => !allowed || allowed.has(candidate.id));
    if (!candidates.length && (incomplete || signal.aborted)) throw new InstagramConnectionError('incomplete');
    const profileSchema = z.object({username: z.string().nullish(), name: z.string().nullish(), profile_picture_url: z.string().nullish()});
    for (let i = 0; i < candidates.length; i += LOOKUP_CONCURRENCY) {
      const round = await Promise.all(candidates.slice(i, i + LOOKUP_CONCURRENCY).map(async candidate => {
        const {id, pageId, pageName, accessToken} = candidate;
        const raw = signal.aborted ? null : await this.request(
          this.facebookUrl(encodeURIComponent(id), {fields: 'id,username,name,profile_picture_url'}),
          {headers: {Authorization: `Bearer ${accessToken}`}, signal},
        ).catch(() => null);
        const profile = profileSchema.safeParse(raw).data;
        return {
          platformUserId: id,
          username: profile?.username ?? null,
          displayName: profile?.name ?? profile?.username ?? pageName,
          avatarUrl: profile?.profile_picture_url ?? null,
          accessToken,
          refreshToken: null,
          tokenExpiresAt: null,
          scopes,
          meta: {pageId, ...(pageName && {pageName}), ...(!profile && {profileUnavailable: 'true'})},
        };
      }));
      accounts.push(...round);
    }
    return accounts;
  }

  requestedScopes(): string[] {
    return [...new Set([...(this.facebook.scopes ?? (this.pagesOnly ? FACEBOOK_DEFAULT_SCOPES : INSTAGRAM_FACEBOOK_DEFAULT_SCOPES)), ...(this.pagesOnly ? ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'] : CONSENT_REQUIRED_SCOPES)])];
  }

  private facebookUrl(path: string, parameters: Record<string, string>): URL {
    const url = new URL(`${FACEBOOK_GRAPH_URL}/${this.facebook.graphApiVersion}/${path}`);
    url.search = new URLSearchParams(parameters).toString();
    return url;
  }

  private async exchange(parameters: Record<string, string>): Promise<string> {
    const result = await this.request(this.facebookUrl('oauth/access_token', parameters));
    if (typeof result.access_token !== 'string' || !result.access_token.trim()) {
      throw new InstagramAdapterError('INVALID_RESPONSE');
    }
    return result.access_token;
  }
}
