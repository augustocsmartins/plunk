import type {InstagramConfig} from '../../app/instagramConfig.js';
import type {SocialAdapter, SocialIdentity, SocialTokens} from './SocialAdapter.js';

const GRAPH_URL = 'https://graph.instagram.com';
const DEFAULT_TIMEOUT_MS = 10_000;
const LONG_LIVED_TTL_SECONDS = 60 * 24 * 60 * 60;
const PUBLISH_SCOPE = 'instagram_business_content_publish';
const INSIGHTS_SCOPE = 'instagram_business_manage_insights';

export const INSTAGRAM_REQUIRED_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
] as const;

const AUTHORIZATION_SCOPES = [
  INSTAGRAM_REQUIRED_SCOPES[0],
  PUBLISH_SCOPE,
  INSTAGRAM_REQUIRED_SCOPES[1],
  INSTAGRAM_REQUIRED_SCOPES[2],
  INSIGHTS_SCOPE,
];

const GRAPH_RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002]);

export type InstagramAdapterErrorCode =
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'TOKEN_REJECTED'
  | 'REQUEST_REJECTED'
  | 'INVALID_RESPONSE';

export class InstagramAdapterError extends Error {
  constructor(readonly code: InstagramAdapterErrorCode) {
    super(code);
    this.name = 'InstagramAdapterError';
  }
}

export type InstagramIdentity = SocialIdentity & {meta: {appScopedId: string}};
export type InstagramTokens = SocialTokens & {refreshToken: null; tokenExpiresAt: Date};
export type InstagramConnection = InstagramIdentity & InstagramTokens & {scopes: string[]};

export interface InstagramAdapterOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export type InstagramClientConfig = Pick<InstagramConfig, 'appId' | 'appSecret' | 'graphApiVersion' | 'redirectUri'>;

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function accessTokenFrom(body: Record<string, unknown>): string {
  const token = nonBlankString(body.access_token);
  if (!token) {
    throw new InstagramAdapterError('INVALID_RESPONSE');
  }
  return token;
}

function tokensFrom(body: Record<string, unknown>): InstagramTokens {
  const accessToken = accessTokenFrom(body);
  const ttl = body.expires_in === undefined ? LONG_LIVED_TTL_SECONDS : body.expires_in;
  if (typeof ttl !== 'number' || !Number.isSafeInteger(ttl) || ttl < 0) {
    throw new InstagramAdapterError('INVALID_RESPONSE');
  }
  const tokenExpiresAt = new Date(Date.now() + ttl * 1000);
  if (Number.isNaN(tokenExpiresAt.getTime())) {
    throw new InstagramAdapterError('INVALID_RESPONSE');
  }
  return {accessToken, refreshToken: null, tokenExpiresAt};
}

function permissionsFrom(value: unknown): string[] {
  const permissions = Array.isArray(value) ? value : [value];
  const scopes = permissions.flatMap((permission: unknown) =>
    typeof permission === 'string' ? permission.split(/[,\s]+/).filter(Boolean) : [],
  );
  return [...new Set(scopes)];
}

function isInstagramId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

function parseBody(text: string): Record<string, unknown> | undefined {
  try {
    // Node supplies the original JSON lexeme even if a numeric ID exceeds MAX_SAFE_INTEGER.
    const value: unknown = JSON.parse(text, (key: string, field: unknown, context?: {source: string}) => {
      if ((key === 'id' || key === 'user_id') && typeof field === 'number') {
        return context?.source;
      }
      return field;
    });
    return asObject(value);
  } catch {
    return undefined;
  }
}

export class InstagramAdapter implements SocialAdapter {
  readonly platform = 'INSTAGRAM';
  readonly capabilityScopes = {publish: PUBLISH_SCOPE, insights: INSIGHTS_SCOPE};
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: InstagramClientConfig, options: InstagramAdapterOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  getAuthorizationUrl(state: string): string {
    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: this.config.appId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: AUTHORIZATION_SCOPES.join(','),
      state,
      enable_fb_login: '0',
      force_reauth: 'true',
    }).toString();
    return url.href;
  }

  async completeConnection(code: string): Promise<InstagramConnection> {
    const form = new FormData();
    form.set('client_id', this.config.appId);
    form.set('client_secret', this.config.appSecret);
    form.set('grant_type', 'authorization_code');
    form.set('redirect_uri', this.config.redirectUri);
    form.set('code', code);
    const response = await this.request(new URL('https://api.instagram.com/oauth/access_token'), {
      method: 'POST',
      body: form,
    });
    const shortLived = Array.isArray(response.data) ? asObject(response.data[0]) ?? {} : response;
    const exchangeUrl = new URL('/access_token', GRAPH_URL);
    exchangeUrl.search = new URLSearchParams({
      grant_type: 'ig_exchange_token',
      client_id: this.config.appId,
      client_secret: this.config.appSecret,
      access_token: accessTokenFrom(shortLived),
    }).toString();
    const tokens = tokensFrom(await this.request(exchangeUrl));
    const identity = await this.verifyConnection(tokens.accessToken);
    return {...identity, ...tokens, scopes: permissionsFrom(shortLived.permissions)};
  }

  async refreshToken(accessToken: string): Promise<InstagramTokens> {
    const url = new URL('/refresh_access_token', GRAPH_URL);
    url.search = new URLSearchParams({grant_type: 'ig_refresh_token', access_token: accessToken}).toString();
    return tokensFrom(await this.request(url));
  }

  async verifyConnection(accessToken: string): Promise<InstagramIdentity> {
    const url = new URL(`${GRAPH_URL}/${this.config.graphApiVersion}/me`);
    url.searchParams.set('fields', 'id,user_id,username,account_type,name,profile_picture_url');
    url.searchParams.set('access_token', accessToken);
    const profile = await this.request(url);
    if (!isInstagramId(profile.user_id) || !isInstagramId(profile.id) || profile.account_type === 'PERSONAL') {
      throw new InstagramAdapterError('INVALID_RESPONSE');
    }

    const username = nonBlankString(profile.username);
    return {
      platformUserId: profile.user_id,
      username,
      displayName: nonBlankString(profile.name) ?? username,
      avatarUrl: nonBlankString(profile.profile_picture_url),
      meta: {appScopedId: profile.id},
    };
  }

  async subscribeWebhooks(platformUserId: string, accessToken: string): Promise<void> {
    if (!isInstagramId(platformUserId)) {
      throw new InstagramAdapterError('REQUEST_REJECTED');
    }
    const url = new URL(`${GRAPH_URL}/${this.config.graphApiVersion}/${platformUserId}/subscribed_apps`);
    const body = await this.request(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`},
      body: JSON.stringify({subscribed_fields: ['comments', 'messages']}),
    });
    if (body.success !== true) {
      throw new InstagramAdapterError('INVALID_RESPONSE');
    }
  }

  private async request(url: URL, init?: RequestInit): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetch(url, {...init, signal, redirect: 'error'});
      if (response.status === 429 || response.status >= 500) {
        // The HTTP status suffices. Discard the error body without waiting for it.
        void response.body?.cancel().catch(() => undefined);
        throw new InstagramAdapterError(response.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM_UNAVAILABLE');
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof InstagramAdapterError) {
        throw error;
      }
      throw new InstagramAdapterError(signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
    }

    const body = parseBody(text);
    if (!body) {
      throw new InstagramAdapterError('INVALID_RESPONSE');
    }
    const error = asObject(body.error);
    if (!response.ok || body.error != null) {
      const code = error?.code ?? body.code;
      if (typeof code === 'number' && GRAPH_RATE_LIMIT_CODES.has(code)) {
        throw new InstagramAdapterError('RATE_LIMITED');
      }
      if (error?.is_transient === true || code === 1 || code === 2) {
        throw new InstagramAdapterError('UPSTREAM_UNAVAILABLE');
      }
      if (response.status === 401 || code === 190 || code === 102) {
        throw new InstagramAdapterError('TOKEN_REJECTED');
      }
      throw new InstagramAdapterError('REQUEST_REJECTED');
    }
    return body;
  }
}
