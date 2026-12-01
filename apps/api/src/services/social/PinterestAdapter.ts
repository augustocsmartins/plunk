import {asObject, InstagramAdapterError, nonBlankString, permissionsFrom} from './InstagramAdapter.js';
import type {SocialIdentity} from './SocialAdapter.js';

export const PINTEREST_AUTH_URL = 'https://www.pinterest.com/oauth/';
export const PINTEREST_API_URL = 'https://api.pinterest.com/v5';
export const PINTEREST_PUBLISH_SCOPE = 'pins:write';
export const PINTEREST_DEFAULT_SCOPES = ['boards:read', 'boards:write', 'pins:read', PINTEREST_PUBLISH_SCOPE, 'user_accounts:read'] as const;
/** What identifying the profile, reading and creating boards and publishing need, whatever the install lists. */
export const PINTEREST_REQUIRED_SCOPES = ['boards:read', 'boards:write', 'user_accounts:read', PINTEREST_PUBLISH_SCOPE] as const;
/** The scopes each channel feature needs, as the reference's channel permission map lists them. */
export const PINTEREST_FEATURE_SCOPES = {
  publish: [PINTEREST_PUBLISH_SCOPE],
  followers: ['user_accounts:read'],
  post_insights: ['pins:read', 'boards:read'],
  post_history: ['pins:read', 'boards:read'],
} as const;
/** Pinterest answers a token exchange without `expires_in` rarely; the reference then assumes 30 days. */
const DEFAULT_TOKEN_TTL_SECONDS = 30 * 86_400;
const REQUEST_TIMEOUT_MS = 10_000;
/** Absurd ceiling only: a normal account leaves the loop when the bookmark is blank. */
const MAX_BOARD_PAGES = 1000;

export interface PinterestClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string[];
}

export interface PinterestAdapterOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export interface PinterestAuthorization {
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date;
  /** The scopes Pinterest reports for the grant, or null when it reports none. */
  scopes: string[] | null;
}

export interface PinterestTokens {
  accessToken: string;
  refreshToken: string;
  tokenExpiresAt: Date;
}

export interface PinterestBoard {
  id: string;
  name: string;
  coverUrl: string | null;
}

export interface PinterestBoardList {
  boards: PinterestBoard[];
  truncated: boolean;
}

/** Scopes the connect asks for: the install's list, always with what identity, boards and publishing need. */
export function pinterestRequestedScopes(configured?: readonly string[]): string[] {
  return [...new Set([...(configured?.length ? configured : PINTEREST_DEFAULT_SCOPES), ...PINTEREST_REQUIRED_SCOPES])];
}

/**
 * Features a channel lacks scopes for, among those the install still asks for.
 * A scope the install no longer requests is never held against the channel, and an unknown grant lacks nothing.
 */
export function pinterestMissingFeatures(granted: readonly string[] | null, configured?: readonly string[]): string[] {
  if (!granted) return [];
  const requested = pinterestRequestedScopes(configured);
  return Object.entries(PINTEREST_FEATURE_SCOPES)
    .filter(([, scopes]) => scopes.some(scope => requested.includes(scope) && !granted.includes(scope)))
    .map(([feature]) => feature);
}

/** The board fields the app reads from a Pinterest API v5 board object. */
export function presentPinterestBoard(board: unknown): PinterestBoard {
  const object = asObject(board);
  const id = object?.id;
  const name = object?.name;
  const cover = nonBlankString(asObject(object?.media)?.image_cover_url);
  return {
    id: typeof id === 'string' || typeof id === 'number' ? String(id) : '',
    name: typeof name === 'string' || typeof name === 'number' ? String(name) : '',
    coverUrl: cover,
  };
}

function pinterestError(status: number): InstagramAdapterError {
  if (status === 401) return new InstagramAdapterError('TOKEN_REJECTED', undefined, undefined, status);
  if (status === 429) return new InstagramAdapterError('RATE_LIMITED', undefined, undefined, status);
  if (status >= 500) return new InstagramAdapterError('UPSTREAM_UNAVAILABLE', undefined, undefined, status);
  return new InstagramAdapterError('REQUEST_REJECTED', undefined, undefined, status);
}

export class PinterestAdapter {
  readonly platform = 'PINTEREST';
  readonly supportsTokenRefresh = true;
  readonly capabilityScopes = {publish: PINTEREST_PUBLISH_SCOPE, insights: 'pins:read'};
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: PinterestClientConfig, options: PinterestAdapterOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  requestedScopes(): string[] {
    return pinterestRequestedScopes(this.config.scopes);
  }

  /** Pinterest takes the scopes comma separated. */
  getAuthorizationUrl(state: string): string {
    const url = new URL(PINTEREST_AUTH_URL);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: this.requestedScopes().join(','),
      state,
    }).toString();
    return url.href;
  }

  async exchangeCode(code: string): Promise<PinterestAuthorization> {
    const body = await this.tokenRequest({grant_type: 'authorization_code', code, redirect_uri: this.config.redirectUri});
    const accessToken = nonBlankString(body.access_token);
    if (!accessToken) throw new InstagramAdapterError('INVALID_RESPONSE');
    // Pinterest reports the grant space separated, which a comma splitter would leave as one entry.
    const scopes = permissionsFrom(body.scope);
    return {
      accessToken,
      refreshToken: nonBlankString(body.refresh_token),
      tokenExpiresAt: expiryFrom(body.expires_in),
      scopes: scopes.length ? scopes : null,
    };
  }

  /** The profile behind the token. Pinterest answers `id` on newer accounts and always the username. */
  async fetchProfile(accessToken: string): Promise<SocialIdentity> {
    const {status, body} = await this.send(new URL(`${PINTEREST_API_URL}/user_account`), accessToken);
    if (status < 200 || status >= 300) throw pinterestError(status);
    const user = asObject(body);
    const username = nonBlankString(user?.username);
    const rawId = user?.id;
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? nonBlankString(String(rawId)) : null;
    const platformUserId = id ?? username;
    if (!user || !platformUserId) throw new InstagramAdapterError('INVALID_RESPONSE');
    return {
      platformUserId,
      username,
      displayName: username,
      avatarUrl: nonBlankString(user.profile_image),
      meta: {},
    };
  }

  /**
   * Trades the refresh token for a new access token. Any 4xx is a confirmed dead grant; 5xx, 429, a network failure
   * or an answer without a token are transient.
   */
  async refreshToken(refreshToken: string): Promise<PinterestTokens> {
    const body = await this.tokenRequest({grant_type: 'refresh_token', refresh_token: refreshToken});
    const accessToken = nonBlankString(body.access_token);
    if (!accessToken) throw new InstagramAdapterError('INVALID_RESPONSE');
    return {accessToken, refreshToken: nonBlankString(body.refresh_token) ?? refreshToken, tokenExpiresAt: expiryFrom(body.expires_in)};
  }

  /** `user_account` needs only the identity scope, so a bare 401 there is the token itself being dead. */
  async verifyConnection(accessToken: string): Promise<void> {
    const {status} = await this.send(new URL(`${PINTEREST_API_URL}/user_account`), accessToken);
    if (status < 200 || status >= 300) throw pinterestError(status);
  }

  /** Every board of the account, following Pinterest's bookmark pagination. */
  async listBoards(accessToken: string): Promise<PinterestBoardList> {
    const boards: PinterestBoard[] = [];
    let bookmark: string | null = null;
    for (let page = 1; ; page++) {
      if (page > MAX_BOARD_PAGES) return {boards, truncated: true};
      const url = new URL(`${PINTEREST_API_URL}/boards`);
      url.searchParams.set('page_size', '100');
      if (bookmark) url.searchParams.set('bookmark', bookmark);
      const {status, body} = await this.send(url, accessToken);
      if (status < 200 || status >= 300) throw pinterestError(status);
      const payload = asObject(body);
      const items = payload?.items;
      if (Array.isArray(items)) boards.push(...items.map(presentPinterestBoard).filter(board => board.id !== ''));
      const next = nonBlankString(payload?.bookmark);
      if (!next) return {boards, truncated: false};
      if (next === bookmark) return {boards, truncated: true};
      bookmark = next;
    }
  }

  /** Creates a board owned by the account (needs `boards:write`). */
  async createBoard(accessToken: string, name: string): Promise<PinterestBoard> {
    const {status, body} = await this.send(new URL(`${PINTEREST_API_URL}/boards`), accessToken, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name}),
    });
    if (status < 200 || status >= 300) throw pinterestError(status);
    return presentPinterestBoard(body);
  }

  private async tokenRequest(form: Record<string, string>): Promise<Record<string, unknown>> {
    const credentials = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString('base64');
    const {status, body} = await this.send(new URL(`${PINTEREST_API_URL}/oauth/token`), undefined, {
      method: 'POST',
      headers: {Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams(form),
    });
    if (status === 429 || status >= 500) throw pinterestError(status);
    if (status < 200 || status >= 300) {
      throw new InstagramAdapterError(form.grant_type === 'refresh_token' ? 'TOKEN_REJECTED' : 'REQUEST_REJECTED', undefined, undefined, status);
    }
    const object = asObject(body);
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
