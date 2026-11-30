import {z} from 'zod';

import type {FacebookInstagramConfig} from '../../app/instagramConfig.js';
import {FACEBOOK_GRAPH_URL, InstagramAdapter, InstagramAdapterError} from './InstagramAdapter.js';
import type {SocialConnection} from './SocialAdapter.js';

const REQUIRED_SCOPES = [
  'pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish',
  'instagram_manage_comments', 'instagram_manage_messages', 'pages_manage_metadata',
];
const REQUESTED_SCOPES = ['public_profile', 'business_management', 'instagram_manage_insights', ...REQUIRED_SCOPES];
const PAGE_FIELDS = 'id,name,access_token,instagram_business_account';
const LOOKUP_CONCURRENCY = 20;
const MAX_CONTINUATIONS = 25;
const digitId = z.string().regex(/^\d+$/);
const graphPage = z.object({
  data: z.array(z.unknown()),
  paging: z.object({next: z.string().optional(), cursors: z.object({after: z.string().optional()}).optional()}).optional(),
});
const pageSchema = z.object({
  id: digitId,
  name: z.string().nullish(),
  access_token: z.string().min(1).nullish(),
  instagram_business_account: z.object({id: digitId}).nullish(),
});

export type InstagramConnectionFailure = 'missing_permission' | 'no_pages' | 'page_access' | 'incomplete' | 'wrong_account' | 'all_connected';

export class InstagramConnectionError extends Error {
  constructor(readonly reason: InstagramConnectionFailure) {
    super(reason);
  }
}

export class InstagramFacebookOAuth extends InstagramAdapter {
  constructor(private readonly facebook: FacebookInstagramConfig) {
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
        : {scope: (this.facebook.scopes ?? REQUESTED_SCOPES).join(',')}),
      ...(switchAccount
        ? {auth_type: 'rerequest,reauthenticate'}
        : this.facebook.oauthConfigId ? {} : {auth_type: 'rerequest'}),
    }).toString();
    return url.href;
  }

  async discover(code: string): Promise<SocialConnection[]> {
    const common = {client_id: this.facebook.appId, client_secret: this.facebook.appSecret};
    const shortToken = await this.exchange({...common, redirect_uri: this.facebook.redirectUri, code});
    const userToken = await this.exchange({...common, grant_type: 'fb_exchange_token', fb_exchange_token: shortToken});
    const signal = AbortSignal.timeout(25_000);
    const headers = {Authorization: `Bearer ${userToken}`};
    // Meta asks integrators to touch the Facebook profile as part of their connection flow.
    await this.request(this.facebookUrl('me', {fields: 'id,name'}), {headers, signal}).catch(() => undefined);

    let continuations = 0;
    const read = async (path: string, fields?: string) => {
      const url = this.facebookUrl(path, {limit: '100', ...(fields && {fields})});
      const rows: unknown[] = [];
      for (;;) {
        const result = graphPage.safeParse(await this.request(url, {headers, signal}));
        if (!result.success) throw new InstagramAdapterError('INVALID_RESPONSE');
        rows.push(...result.data.data);
        if (!result.data.paging?.next) return rows;
        const cursor = result.data.paging.cursors?.after;
        if (!cursor || cursor === url.searchParams.get('after') || ++continuations > MAX_CONTINUATIONS) {
          throw new InstagramConnectionError('incomplete');
        }
        // Meta's next URL can contain credentials. Only reuse the cursor on our Graph URL.
        url.searchParams.set('after', cursor);
      }
    };

    const permissions = z.object({permission: z.string(), status: z.string()}).array().parse(await read('me/permissions'));
    const scopes = permissions.filter(({status}) => status === 'granted').map(({permission}) => permission);
    if (!REQUIRED_SCOPES.every(scope => scopes.includes(scope))) throw new InstagramConnectionError('missing_permission');

    const pages = await read('me/accounts', PAGE_FIELDS);
    let incomplete = false;
    if (scopes.includes('business_management')) {
      const businesses = await read('me/businesses', 'id').catch(() => {
        incomplete = true;
        return [];
      });
      if (businesses.length > 100) incomplete = true;
      const edges = businesses.slice(0, 100).flatMap(value => {
        const parsed = z.object({id: digitId}).safeParse(value);
        return parsed.success ? [`${parsed.data.id}/owned_pages`, `${parsed.data.id}/client_pages`] : [];
      });
      for (let i = 0; i < edges.length && !signal.aborted; i += LOOKUP_CONCURRENCY) {
        const round = await Promise.all(edges.slice(i, i + LOOKUP_CONCURRENCY).map(async edge => {
          try {
            return await read(edge, PAGE_FIELDS);
          } catch (error) {
            if (!(error instanceof InstagramAdapterError && ['REQUEST_REJECTED', 'TOKEN_REJECTED'].includes(error.code))) {
              incomplete = true;
            }
            return [];
          }
        }));
        pages.push(...round.flat());
      }
    }

    const eligible = new Map<string, {id: string; pageId: string; pageName: string | null; accessToken: string}>();
    let hasLinkedPage = false;
    for (const raw of pages) {
      const result = pageSchema.safeParse(raw);
      if (!result.success || !result.data.instagram_business_account) continue;
      const {id: pageId, name, access_token: accessToken, instagram_business_account: {id}} = result.data;
      hasLinkedPage = true;
      if (accessToken?.trim() && !eligible.has(id)) eligible.set(id, {id, pageId, pageName: name ?? null, accessToken});
    }
    if (!eligible.size) {
      throw new InstagramConnectionError(incomplete || signal.aborted ? 'incomplete' : hasLinkedPage ? 'page_access' : 'no_pages');
    }

    const accounts: SocialConnection[] = [];
    const candidates = [...eligible.values()];
    const profileSchema = z.object({username: z.string().nullish(), name: z.string().nullish(), profile_picture_url: z.string().nullish()});
    for (let i = 0; i < candidates.length; i += LOOKUP_CONCURRENCY) {
      const round = await Promise.all(candidates.slice(i, i + LOOKUP_CONCURRENCY).map(async candidate => {
        const {id, pageId, pageName, accessToken} = candidate;
        const raw = signal.aborted ? null : await this.request(
          this.facebookUrl(id, {fields: 'id,username,name,profile_picture_url'}),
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
