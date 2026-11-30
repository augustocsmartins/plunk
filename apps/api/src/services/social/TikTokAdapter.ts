import {asObject, InstagramAdapterError, nonBlankString, permissionsFrom} from './InstagramAdapter.js';
import type {SocialIdentity} from './SocialAdapter.js';

export const TIKTOK_AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_API_URL = 'https://open.tiktokapis.com/v2';
export const TIKTOK_BASIC_SCOPE = 'user.info.basic';
export const TIKTOK_PROFILE_SCOPE = 'user.info.profile';
export const TIKTOK_PUBLISH_SCOPE = 'video.publish';
export const TIKTOK_INSIGHTS_SCOPE = 'video.list';
export const TIKTOK_DEFAULT_SCOPES = [
  TIKTOK_BASIC_SCOPE,
  TIKTOK_PROFILE_SCOPE,
  'user.info.stats',
  TIKTOK_PUBLISH_SCOPE,
  'video.upload',
  TIKTOK_INSIGHTS_SCOPE,
] as const;
/** The scopes each channel feature needs, as the reference's channel permission map lists them. */
export const TIKTOK_FEATURE_SCOPES = {
  publish: [TIKTOK_PUBLISH_SCOPE],
  followers: ['user.info.stats'],
  post_insights: [TIKTOK_INSIGHTS_SCOPE],
  post_history: [TIKTOK_INSIGHTS_SCOPE],
} as const;
/** TikTok answers a token exchange with an error code naming a refresh token that is gone for good. */
const DEAD_REFRESH_ERRORS = ['invalid_grant'];
const DEFAULT_TOKEN_TTL_SECONDS = 86_400;
const REQUEST_TIMEOUT_MS = 10_000;

export interface TikTokClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string[];
}

export interface TikTokAdapterOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export interface TikTokAuthorization {
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date;
  openId: string;
  /** The scopes TikTok reports for the grant, or null when it reports none. */
  scopes: string[] | null;
}

export interface TikTokTokens {
  accessToken: string;
  refreshToken: string;
  tokenExpiresAt: Date;
}

/** Scopes the connect asks for: the install's list, always with what identity and publishing need. */
export function tiktokRequestedScopes(configured?: readonly string[]): string[] {
  return [...new Set([...(configured?.length ? configured : TIKTOK_DEFAULT_SCOPES), TIKTOK_BASIC_SCOPE, TIKTOK_PUBLISH_SCOPE])];
}

/**
 * Features a channel lacks scopes for, among those the install still asks for.
 * A scope the install no longer requests is never held against the channel, and an unknown grant lacks nothing.
 */
export function tiktokMissingFeatures(granted: readonly string[] | null, configured?: readonly string[]): string[] {
  if (!granted) return [];
  const requested = tiktokRequestedScopes(configured);
  return Object.entries(TIKTOK_FEATURE_SCOPES)
    .filter(([, scopes]) => scopes.some(scope => requested.includes(scope) && !granted.includes(scope)))
    .map(([feature]) => feature);
}

function tiktokError(status: number): InstagramAdapterError {
  if (status === 429) return new InstagramAdapterError('RATE_LIMITED', undefined, undefined, status);
  if (status >= 500) return new InstagramAdapterError('UPSTREAM_UNAVAILABLE', undefined, undefined, status);
  return new InstagramAdapterError('REQUEST_REJECTED', undefined, undefined, status);
}

export class TikTokAdapter {
  readonly platform = 'TIKTOK';
  readonly supportsTokenRefresh = true;
  readonly capabilityScopes = {publish: TIKTOK_PUBLISH_SCOPE, insights: TIKTOK_INSIGHTS_SCOPE};
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: TikTokClientConfig, options: TikTokAdapterOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  requestedScopes(): string[] {
    return tiktokRequestedScopes(this.config.scopes);
  }

  /** TikTok takes `client_key`, comma separated scopes and `disable_auto_auth` so the account chooser always shows. */
  getAuthorizationUrl(state: string): string {
    const url = new URL(TIKTOK_AUTH_URL);
    url.search = new URLSearchParams({
      client_key: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      scope: this.requestedScopes().join(','),
      response_type: 'code',
      state,
      disable_auto_auth: '1',
    }).toString();
    return url.href;
  }

  async exchangeCode(code: string): Promise<TikTokAuthorization> {
    const body = await this.tokenRequest({
      client_key: this.config.clientId,
      client_secret: this.config.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: this.config.redirectUri,
    });
    const accessToken = nonBlankString(body.access_token);
    const openId = nonBlankString(body.open_id);
    if (!accessToken || !openId || nonBlankString(body.error)) throw new InstagramAdapterError('INVALID_RESPONSE');
    const scopes = permissionsFrom(body.scope);
    return {
      accessToken, openId,
      refreshToken: nonBlankString(body.refresh_token),
      tokenExpiresAt: expiryFrom(body.expires_in),
      scopes: scopes.length ? scopes : null,
    };
  }

  /** Profile fields follow the grant: the username needs `user.info.profile`, which the person may have declined. */
  async fetchProfile(accessToken: string, scopes: readonly string[]): Promise<SocialIdentity> {
    const fields = ['open_id', 'avatar_large_url', 'display_name', ...(scopes.includes(TIKTOK_PROFILE_SCOPE) ? ['username'] : [])];
    const {status, body} = await this.send(this.userInfoUrl(fields), accessToken);
    if (status < 200 || status >= 300) throw tiktokError(status);
    const user = asObject(asObject(asObject(body)?.data)?.user);
    const id = nonBlankString(user?.open_id);
    if (!user || !id) throw new InstagramAdapterError('INVALID_RESPONSE');
    const username = nonBlankString(user.username);
    return {
      platformUserId: id,
      username,
      displayName: nonBlankString(user.display_name) ?? username,
      avatarUrl: nonBlankString(user.avatar_large_url),
      meta: {},
    };
  }

  /**
   * Trades the refresh token for a new access token. A dead refresh token is a confirmed rejection whatever the
   * status; any other failure, or an answer with neither a token nor an error, is transient.
   */
  async refreshToken(refreshToken: string): Promise<TikTokTokens> {
    const body = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_key: this.config.clientId,
      client_secret: this.config.clientSecret,
    });
    const accessToken = nonBlankString(body.access_token);
    if (!accessToken) throw new InstagramAdapterError('INVALID_RESPONSE');
    return {accessToken, refreshToken: nonBlankString(body.refresh_token) ?? refreshToken, tokenExpiresAt: expiryFrom(body.expires_in)};
  }

  /** `user/info` only needs the always granted basic scope, so a 401 there is the token itself being dead. */
  async verifyConnection(accessToken: string): Promise<void> {
    const {status} = await this.send(this.userInfoUrl(['open_id', 'display_name']), accessToken);
    if (status === 401) throw new InstagramAdapterError('TOKEN_REJECTED', undefined, undefined, status);
    if (status < 200 || status >= 300) throw tiktokError(status);
  }

  private userInfoUrl(fields: string[]) {
    const url = new URL(`${TIKTOK_API_URL}/user/info/`);
    url.searchParams.set('fields', fields.join(','));
    return url;
  }

  private async tokenRequest(form: Record<string, string>): Promise<Record<string, unknown>> {
    const {status, body} = await this.send(new URL(`${TIKTOK_API_URL}/oauth/token/`), undefined, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams(form),
    });
    const object = asObject(body);
    const error = object?.error;
    if (typeof error === 'string' && DEAD_REFRESH_ERRORS.includes(error) && form.grant_type === 'refresh_token') {
      throw new InstagramAdapterError('TOKEN_REJECTED', undefined, undefined, status);
    }
    if (status < 200 || status >= 300) throw tiktokError(status);
    if (!object) throw new InstagramAdapterError('INVALID_RESPONSE');
    return object;
  }

  private async send(url: URL, accessToken?: string, init: RequestInit = {}) {
    let response: Response;
    try {
      response = await this.fetch(url, {
        ...init,
        headers: {...(init.headers as Record<string, string> | undefined), ...(accessToken ? {Authorization: `Bearer ${accessToken}`} : {})},
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new InstagramAdapterError(error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR');
    }
    const body: unknown = await response.json().catch(() => null);
    return {status: response.status, body};
  }
}

function expiryFrom(value: unknown): Date {
  const ttl = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_TOKEN_TTL_SECONDS;
  return new Date(Date.now() + ttl * 1000);
}
