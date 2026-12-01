import {
  accessTokenFrom,
  asObject,
  InstagramAdapterError,
  isGraphId,
  metaGraphRequest,
  nonBlankString,
  permissionsFrom,
  tokensFrom,
  type InstagramTokens,
} from './InstagramAdapter.js';
import type {SocialIdentity} from './SocialAdapter.js';

export const THREADS_AUTH_URL = 'https://graph.threads.net';
export const THREADS_GRAPH_URL = 'https://graph.threads.net/v1.0';
export const THREADS_OAUTH_URL = 'https://threads.net/oauth/authorize';
export const THREADS_BASIC_SCOPE = 'threads_basic';
export const THREADS_PUBLISH_SCOPE = 'threads_content_publish';
export const THREADS_INSIGHTS_SCOPE = 'threads_manage_insights';
export const THREADS_DEFAULT_SCOPES = [
  THREADS_BASIC_SCOPE,
  THREADS_PUBLISH_SCOPE,
  THREADS_INSIGHTS_SCOPE,
  'threads_manage_replies',
] as const;
const REQUEST_TIMEOUT_MS = 10_000;
const SCOPE_INSPECTION_TIMEOUT_MS = 15_000;

export interface ThreadsClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string[];
}

export interface ThreadsAdapterOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export interface ThreadsAuthorization {
  accessToken: string;
  tokenExpiresAt: Date;
  userId: string;
}

/** Scopes the connect asks for: the install's list, always with what identity and publishing need. */
export function threadsRequestedScopes(configured?: readonly string[]): string[] {
  return [...new Set([...(configured?.length ? configured : THREADS_DEFAULT_SCOPES), THREADS_BASIC_SCOPE, THREADS_PUBLISH_SCOPE])];
}

export class ThreadsAdapter {
  readonly platform = 'THREADS';
  readonly supportsTokenRefresh = true;
  readonly capabilityScopes = {publish: THREADS_PUBLISH_SCOPE, insights: THREADS_INSIGHTS_SCOPE};
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: ThreadsClientConfig, options: ThreadsAdapterOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  requestedScopes(): string[] {
    return threadsRequestedScopes(this.config.scopes);
  }

  getAuthorizationUrl(state: string): string {
    const url = new URL(THREADS_OAUTH_URL);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.requestedScopes().join(','),
      response_type: 'code',
      state,
    }).toString();
    return url.href;
  }

  /** Short-lived token for the code, then the long-lived one: a connection never keeps the hour-long token. */
  async exchangeCode(code: string): Promise<ThreadsAuthorization> {
    const form = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      grant_type: 'authorization_code',
      redirect_uri: this.config.redirectUri,
      code,
    });
    const short = await this.request(new URL('/oauth/access_token', THREADS_AUTH_URL), {method: 'POST', body: form});
    const shortToken = accessTokenFrom(short);
    if (!isGraphId(short.user_id)) throw new InstagramAdapterError('INVALID_RESPONSE');

    const url = new URL('/access_token', THREADS_AUTH_URL);
    url.search = new URLSearchParams({
      grant_type: 'th_exchange_token',
      client_secret: this.config.clientSecret,
      access_token: shortToken,
    }).toString();
    const {accessToken, tokenExpiresAt} = tokensFrom(await this.request(url));
    return {accessToken, tokenExpiresAt, userId: short.user_id};
  }

  /** The scopes Threads reports for the token, or null when it reports none or the lookup fails. */
  async grantedScopes(accessToken: string): Promise<string[] | null> {
    const url = new URL(`${THREADS_GRAPH_URL}/debug_token`);
    url.search = new URLSearchParams({access_token: accessToken, input_token: accessToken}).toString();
    try {
      const body = await this.request(url, undefined, false, Math.max(this.timeoutMs, SCOPE_INSPECTION_TIMEOUT_MS));
      const scopes = permissionsFrom(asObject(body.data)?.scopes);
      return scopes.length ? scopes : null;
    } catch {
      return null;
    }
  }

  async fetchProfile(accessToken: string, userId: string): Promise<SocialIdentity> {
    const url = new URL(`${THREADS_GRAPH_URL}/${encodeURIComponent(userId)}`);
    url.search = new URLSearchParams({
      access_token: accessToken,
      fields: 'id,username,name,threads_profile_picture_url',
    }).toString();
    const profile = await this.request(url);
    if (!isGraphId(profile.id)) throw new InstagramAdapterError('INVALID_RESPONSE');
    const username = nonBlankString(profile.username);
    return {
      platformUserId: profile.id,
      username,
      displayName: nonBlankString(profile.name) ?? username,
      avatarUrl: nonBlankString(profile.threads_profile_picture_url),
      meta: {},
    };
  }

  /** Extends a still valid long-lived token. A dead token is a confirmed rejection, not a transient failure. */
  async refreshToken(accessToken: string): Promise<InstagramTokens> {
    const url = new URL('/refresh_access_token', THREADS_AUTH_URL);
    url.search = new URLSearchParams({grant_type: 'th_refresh_token', access_token: accessToken}).toString();
    return tokensFrom(await this.request(url, undefined, true));
  }

  async verifyConnection(accessToken: string, expected?: {platformUserId: string}): Promise<SocialIdentity> {
    const url = new URL(`${THREADS_GRAPH_URL}/me`);
    url.search = new URLSearchParams({fields: 'id,username', access_token: accessToken}).toString();
    const profile = await this.request(url, undefined, true);
    if (!isGraphId(profile.id)) throw new InstagramAdapterError('INVALID_RESPONSE');
    if (expected && profile.id !== expected.platformUserId) throw new InstagramAdapterError('IDENTITY_MISMATCH');
    const username = nonBlankString(profile.username);
    return {platformUserId: profile.id, username, displayName: username, avatarUrl: null, meta: {}};
  }

  private request(url: URL, init?: RequestInit, confirmRejection = false, timeoutMs = this.timeoutMs) {
    return metaGraphRequest(this.fetch, timeoutMs, url, init, false, confirmRejection);
  }
}
