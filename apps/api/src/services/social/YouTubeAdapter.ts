import {asObject, InstagramAdapterError, nonBlankString, permissionsFrom} from './InstagramAdapter.js';

export const YOUTUBE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const YOUTUBE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const YOUTUBE_API_URL = 'https://www.googleapis.com/youtube/v3';

const GOOGLE = 'https://www.googleapis.com/auth/';
/** The Google scope alternatives for each YouTube operation: any one of a list does the job. */
export const YOUTUBE_SCOPE = {
  UPLOAD: [`${GOOGLE}youtube.upload`, `${GOOGLE}youtube`, `${GOOGLE}youtube.force-ssl`, `${GOOGLE}youtubepartner`],
  READ: [`${GOOGLE}youtube.readonly`, `${GOOGLE}youtube`, `${GOOGLE}youtube.force-ssl`, `${GOOGLE}youtubepartner`],
  ANALYTICS: [`${GOOGLE}yt-analytics.readonly`, `${GOOGLE}yt-analytics-monetary.readonly`],
} as const;
export const YOUTUBE_DEFAULT_SCOPES = [
  YOUTUBE_SCOPE.UPLOAD[0],
  YOUTUBE_SCOPE.READ[0],
  `${GOOGLE}youtube.force-ssl`,
  YOUTUBE_SCOPE.ANALYTICS[0],
] as const;
/** The scope alternatives each channel feature needs, as the reference's channel permission map lists them. */
export const YOUTUBE_FEATURE_SCOPES = {
  publish: YOUTUBE_SCOPE.UPLOAD,
  followers: YOUTUBE_SCOPE.READ,
  post_insights: YOUTUBE_SCOPE.READ,
  post_insights_extended: YOUTUBE_SCOPE.ANALYTICS,
  post_history: YOUTUBE_SCOPE.READ,
} as const;
/** What identifying the channels and publishing to them need, each as a list of alternatives. */
const REQUIRED_SCOPES: ReadonlyArray<readonly string[]> = [YOUTUBE_SCOPE.UPLOAD, YOUTUBE_SCOPE.READ];
const DEFAULT_TOKEN_TTL_SECONDS = 3600;
const REQUEST_TIMEOUT_MS = 10_000;

export interface YouTubeClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string[];
}

export interface YouTubeAdapterOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export interface YouTubeAuthorization {
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date;
  /** The scopes Google reports for the grant, or null when it reports none. */
  scopes: string[] | null;
}

export interface YouTubeTokens {
  accessToken: string;
  refreshToken: string;
  tokenExpiresAt: Date;
}

export interface YouTubeChannel {
  id: string;
  title: string | null;
  customUrl: string | null;
  thumbnail: string | null;
}

const unmet = (granted: readonly string[], requirements: ReadonlyArray<readonly string[]>) =>
  requirements.filter(alternatives => !alternatives.some(scope => granted.includes(scope)));

/** Scopes the connect asks for: the install's list, always with what identity and publishing need (the first alternative of an unmet requirement). */
export function youtubeRequestedScopes(configured?: readonly string[]): string[] {
  const list = configured?.length ? configured : YOUTUBE_DEFAULT_SCOPES;
  return [...new Set([...list, ...unmet(list, REQUIRED_SCOPES).map(alternatives => alternatives[0]!)])];
}

/**
 * Features a channel lacks scopes for, among those the install still asks for.
 * A scope the install no longer requests is never held against the channel, and an unknown grant lacks nothing.
 */
export function youtubeMissingFeatures(granted: readonly string[] | null, configured?: readonly string[]): string[] {
  if (!granted) return [];
  const requested = youtubeRequestedScopes(configured);
  return Object.entries(YOUTUBE_FEATURE_SCOPES)
    .filter(([, alternatives]) => alternatives.some(scope => requested.includes(scope)) && !alternatives.some(scope => granted.includes(scope)))
    .map(([feature]) => feature);
}

function youtubeError(status: number): InstagramAdapterError {
  if (status === 429) return new InstagramAdapterError('RATE_LIMITED', undefined, undefined, status);
  if (status >= 500) return new InstagramAdapterError('UPSTREAM_UNAVAILABLE', undefined, undefined, status);
  return new InstagramAdapterError('REQUEST_REJECTED', undefined, undefined, status);
}

export class YouTubeAdapter {
  readonly platform = 'YOUTUBE';
  readonly supportsTokenRefresh = true;
  readonly capabilityScopes = {publish: YOUTUBE_SCOPE.UPLOAD[0], insights: YOUTUBE_SCOPE.READ[0]};
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(private readonly config: YouTubeClientConfig, options: YouTubeAdapterOptions = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  requestedScopes(): string[] {
    return youtubeRequestedScopes(this.config.scopes);
  }

  /** Offline access for the refresh token, and the account chooser with consent on every connect. */
  getAuthorizationUrl(state: string): string {
    const url = new URL(YOUTUBE_AUTH_URL);
    url.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: this.requestedScopes().join(' '),
      state,
      access_type: 'offline',
      prompt: 'select_account consent',
    }).toString();
    return url.href;
  }

  async exchangeCode(code: string): Promise<YouTubeAuthorization> {
    const body = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.redirectUri,
    });
    const accessToken = nonBlankString(body.access_token);
    if (!accessToken) throw new InstagramAdapterError('INVALID_RESPONSE');
    const scopes = permissionsFrom(body.scope);
    return {accessToken, refreshToken: nonBlankString(body.refresh_token), tokenExpiresAt: expiryFrom(body.expires_in), scopes: scopes.length ? scopes : null};
  }

  /** Every channel the login owns. A failed lookup offers none, as the reference does. */
  async fetchChannels(accessToken: string): Promise<YouTubeChannel[]> {
    const url = new URL(`${YOUTUBE_API_URL}/channels`);
    url.search = new URLSearchParams({part: 'snippet,contentDetails,statistics', mine: 'true'}).toString();
    let status: number; let body: unknown;
    try {
      ({status, body} = await this.send(url, accessToken));
    } catch { return []; }
    if (status < 200 || status >= 300) return [];
    const items = asObject(body)?.items;
    if (!Array.isArray(items)) return [];
    return items.flatMap(item => {
      const channel = asObject(item);
      const id = nonBlankString(channel?.id);
      if (!channel || !id) return [];
      const snippet = asObject(channel.snippet);
      return [{
        id,
        title: nonBlankString(snippet?.title),
        customUrl: nonBlankString(snippet?.customUrl),
        thumbnail: nonBlankString(asObject(asObject(snippet?.thumbnails)?.default)?.url),
      }];
    });
  }

  /**
   * Trades the refresh token for a new access token; Google keeps the refresh token. Any rejection of the request
   * is a confirmed dead grant; 5xx, 429, a network failure or an answer without a token are transient.
   */
  async refreshToken(refreshToken: string): Promise<YouTubeTokens> {
    const body = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
    });
    const accessToken = nonBlankString(body.access_token);
    if (!accessToken) throw new InstagramAdapterError('INVALID_RESPONSE');
    return {accessToken, refreshToken: nonBlankString(body.refresh_token) ?? refreshToken, tokenExpiresAt: expiryFrom(body.expires_in)};
  }

  /** A bare 401 from the channel lookup is the token itself being dead. */
  async verifyConnection(accessToken: string): Promise<void> {
    const url = new URL(`${YOUTUBE_API_URL}/channels`);
    url.search = new URLSearchParams({part: 'id', mine: 'true'}).toString();
    const {status} = await this.send(url, accessToken);
    if (status === 401) throw new InstagramAdapterError('TOKEN_REJECTED', undefined, undefined, status);
    if (status < 200 || status >= 300) throw youtubeError(status);
  }

  private async tokenRequest(form: Record<string, string>): Promise<Record<string, unknown>> {
    const {status, body} = await this.send(new URL(YOUTUBE_TOKEN_URL), undefined, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams(form),
    });
    if (status === 429 || status >= 500) throw youtubeError(status);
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
