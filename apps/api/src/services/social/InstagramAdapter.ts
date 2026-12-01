import {InstagramWorkflowSchemas} from '@plunk/shared';
import {
  INSTAGRAM_WEBHOOK_FIELDS,
  type InstagramDmStepConfig,
  type InstagramFollowStatus,
  type InstagramWorkflowButton,
} from '@plunk/types';
import {z} from 'zod';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {isTransientGraphFailure} from './MetaGraphError.js';
import type {SocialAdapter, SocialIdentity, SocialTokens} from './SocialAdapter.js';

export const INSTAGRAM_GRAPH_URL = 'https://graph.instagram.com';
const GRAPH_URL = INSTAGRAM_GRAPH_URL;
export const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';
export const INSTAGRAM_REQUEST_TIMEOUT_MS = 10_000;
const LONG_LIVED_TTL_SECONDS = 60 * 24 * 60 * 60;
const PUBLISH_SCOPE = 'instagram_business_content_publish';
const INSIGHTS_SCOPE = 'instagram_business_manage_insights';

export const INSTAGRAM_REQUIRED_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
] as const;

export const INSTAGRAM_AUTHORIZATION_SCOPES = [
  INSTAGRAM_REQUIRED_SCOPES[0],
  PUBLISH_SCOPE,
  INSTAGRAM_REQUIRED_SCOPES[1],
  INSTAGRAM_REQUIRED_SCOPES[2],
  INSIGHTS_SCOPE,
];

export {INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION} from '@plunk/types';

const GRAPH_RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 368, 613, 80001, 80002]);
const CONFIRMED_SEND_REJECTION_CODES = new Set([10, 100, 200, 551]);

export type InstagramAdapterErrorCode =
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'RATE_LIMITED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'TOKEN_REJECTED'
  | 'REQUEST_REJECTED'
  | 'INVALID_RESPONSE'
  | 'IDENTITY_MISMATCH'
  | 'DELIVERY_UNCONFIRMED'
  | 'TEMPLATE_REJECTED'
  | 'WINDOW_EXPIRED'
  | 'THREAD_REFUSED'
  | 'PRIVATE_REPLY_NOT_ELIGIBLE';

export class InstagramAdapterError extends Error {
  constructor(
    readonly code: InstagramAdapterErrorCode,
    readonly metaCode?: number,
    readonly metaSubcode?: number,
    readonly httpStatus?: number,
  ) {
    super(code);
    this.name = 'InstagramAdapterError';
  }
}

export type InstagramIdentity = SocialIdentity & {meta: {appScopedId: string}};
export type InstagramTokens = SocialTokens & {refreshToken: null; tokenExpiresAt: Date};
export type InstagramConnection = InstagramIdentity & InstagramTokens & {scopes: string[]};

export interface InstagramExpectedIdentity {
  platformUserId: string;
  appScopedId?: string;
}

export interface InstagramPageOptions {
  after?: string;
  limit?: number;
}

export interface InstagramPage<T> {
  data: T[];
  nextCursor: string | null;
}

export interface InstagramUserProfile {
  username: string | null;
  followStatus: InstagramFollowStatus;
}

export type InstagramMessageContent = Omit<InstagramDmStepConfig, 'button'> & {
  button?: InstagramWorkflowButton & {payload: string};
};

export interface InstagramMessageReceipt {
  recipient_id: string;
  message_id: string;
}

const MEDIA_FIELDS =
  'id,caption,media_type,media_product_type,media_url,thumbnail_url,timestamp,permalink,like_count,comments_count';
const COMMENT_FIELDS = 'id,text,timestamp,from,replies{from}';
const CONVERSATION_FIELDS = 'id,participants,updated_time,messages.limit(1){id,message,from,created_time}';
const CONVERSATION_DETAIL_FIELDS = 'id,participants,updated_time,messages.limit(20){id,created_time,from,to,message}';

const graphId = z.string().min(1);
const textField = z.string().nullish();
const participant = z.object({id: graphId, username: textField});
const message = z.object({
  id: graphId,
  created_time: textField,
  message: textField,
  from: participant.nullish(),
  to: z.object({data: z.array(participant)}).nullish(),
});
const conversation = z.object({
  id: graphId,
  updated_time: textField,
  participants: z.object({data: z.array(participant)}).nullish(),
  messages: z.object({data: z.array(message)}).nullish(),
});
const media = z.object({
  id: graphId,
  caption: textField,
  media_type: textField,
  media_product_type: textField,
  media_url: textField,
  thumbnail_url: textField,
  timestamp: textField,
  permalink: textField,
  like_count: z.number().nullish(),
  comments_count: z.number().nullish(),
});
const comment = z.object({
  id: graphId,
  text: textField,
  timestamp: textField,
  from: participant.nullish(),
  replies: z.object({data: z.array(z.object({id: graphId, from: participant.nullish()}))}).nullish(),
});

export type InstagramMedia = z.infer<typeof media>;
export type InstagramComment = z.infer<typeof comment>;
export type InstagramMessage = z.infer<typeof message>;
export type InstagramConversation = z.infer<typeof conversation> & {detailsUnavailable?: true};

export interface InstagramAdapterOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  facebookPageId?: string;
}

export type InstagramClientConfig = Pick<InstagramConfig, 'appId' | 'appSecret' | 'graphApiVersion' | 'redirectUri'>;

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function nonBlankString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function accessTokenFrom(body: Record<string, unknown>): string {
  const token = nonBlankString(body.access_token);
  if (!token) {
    throw new InstagramAdapterError('INVALID_RESPONSE');
  }
  return token;
}

export function tokensFrom(body: Record<string, unknown>): InstagramTokens {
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

export function permissionsFrom(value: unknown): string[] {
  const permissions = Array.isArray(value) ? value : [value];
  const scopes = permissions.flatMap((permission: unknown) =>
    typeof permission === 'string' ? permission.split(/[,\s]+/).filter(Boolean) : [],
  );
  return [...new Set(scopes)];
}

export function isGraphId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isInstagramId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value);
}

function parseBody(text: string): Record<string, unknown> | undefined {
  try {
    // Node supplies the original JSON lexeme even if a numeric ID exceeds MAX_SAFE_INTEGER.
    const value: unknown = JSON.parse(text, (key: string, field: unknown, context?: {source: string}) => {
      if (
        (key === 'id' || key === 'user_id' || key === 'recipient_id' || key === 'message_id') &&
        typeof field === 'number'
      ) {
        return context?.source;
      }
      return field;
    });
    return asObject(value);
  } catch {
    return undefined;
  }
}

function decode<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new InstagramAdapterError('INVALID_RESPONSE');
  return result.data;
}

function requireInstagramId(id: string): void {
  if (!isInstagramId(id)) throw new InstagramAdapterError('REQUEST_REJECTED');
}

function bearer(accessToken: string): HeadersInit {
  return {Authorization: `Bearer ${accessToken}`};
}

function graphPost(accessToken: string, body: object): RequestInit {
  return {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'Authorization': `Bearer ${accessToken}`},
    body: JSON.stringify(body),
  };
}

function graphError(
  status: number,
  error: Record<string, unknown> | undefined,
  bodyCode: unknown,
  sending: boolean,
): InstagramAdapterError {
  const rawCode = error?.code ?? bodyCode;
  const code = typeof rawCode === 'number' ? rawCode : undefined;
  const subcode = typeof error?.error_subcode === 'number' ? error.error_subcode : undefined;
  const failure = (kind: InstagramAdapterErrorCode) => new InstagramAdapterError(kind, code, subcode, status);
  if (code !== undefined && GRAPH_RATE_LIMIT_CODES.has(code)) return failure('RATE_LIMITED');
  if (error?.is_transient === true || code === 1 || code === 2) {
    return failure(sending ? 'DELIVERY_UNCONFIRMED' : 'UPSTREAM_UNAVAILABLE');
  }
  if (status === 401 || code === 190 || code === 102) return failure('TOKEN_REJECTED');
  if (!sending) return failure('REQUEST_REJECTED');
  if (code === undefined || !CONFIRMED_SEND_REJECTION_CODES.has(code)) return failure('DELIVERY_UNCONFIRMED');

  const message = typeof error?.message === 'string' ? error.message : '';
  if (subcode === 2534001 || /thread owner has archived or deleted this conversation/i.test(message)) {
    return failure('THREAD_REFUSED');
  }
  if (subcode === 2534025 || /invalid for a private reply/i.test(message)) return failure('PRIVATE_REPLY_NOT_ELIGIBLE');
  if (/outside of (?:the )?allowed window/i.test(message)) return failure('WINDOW_EXPIRED');
  if (code === 100 && /template|button/i.test(message) && !/requested user cannot be found/i.test(message)) {
    return failure('TEMPLATE_REJECTED');
  }
  return failure('REQUEST_REJECTED');
}

export class InstagramAdapter implements SocialAdapter {
  readonly platform = 'INSTAGRAM';
  get supportsTokenRefresh(): boolean { return !this.facebookPageId; }
  readonly capabilityScopes = {publish: PUBLISH_SCOPE, insights: INSIGHTS_SCOPE};
  private readonly fetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;
  private readonly facebookPageId?: string;

  constructor(
    private readonly config: InstagramClientConfig,
    options: InstagramAdapterOptions = {},
  ) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? INSTAGRAM_REQUEST_TIMEOUT_MS;
    this.facebookPageId = options.facebookPageId;
  }

  getAuthorizationUrl(state: string): string {
    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: this.config.appId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: INSTAGRAM_AUTHORIZATION_SCOPES.join(','),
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
    const shortLived = Array.isArray(response.data) ? (asObject(response.data[0]) ?? {}) : response;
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
    if (this.facebookPageId) throw new Error('Facebook Page tokens cannot be refreshed with Instagram Login');
    const url = new URL('/refresh_access_token', GRAPH_URL);
    url.search = new URLSearchParams({grant_type: 'ig_refresh_token', access_token: accessToken}).toString();
    return tokensFrom(await this.request(url));
  }

  async verifyConnection(accessToken: string, expected?: InstagramExpectedIdentity): Promise<InstagramIdentity> {
    if (this.facebookPageId) {
      const url = this.graphUrl(encodeURIComponent(this.facebookPageId), {fields: 'id,instagram_business_account'});
      const page = await this.request(url, {headers: bearer(accessToken)}, false, true);
      const id = asObject(page.instagram_business_account)?.id;
      if (page.id !== this.facebookPageId || !isGraphId(id) || (expected && id !== expected.platformUserId)) {
        throw new InstagramAdapterError('IDENTITY_MISMATCH');
      }
      return {platformUserId: id, username: null, displayName: null, avatarUrl: null, meta: {appScopedId: id}};
    }

    const url = new URL(`${GRAPH_URL}/${this.config.graphApiVersion}/me`);
    url.searchParams.set('fields', 'id,user_id,username,account_type,name,profile_picture_url');
    url.searchParams.set('access_token', accessToken);
    const profile = await this.request(url);
    if (!isGraphId(profile.user_id) || !isGraphId(profile.id) || profile.account_type === 'PERSONAL') {
      throw new InstagramAdapterError('INVALID_RESPONSE');
    }

    if (
      expected &&
      (profile.user_id !== expected.platformUserId ||
        (expected.appScopedId !== undefined && profile.id !== expected.appScopedId))
    ) {
      throw new InstagramAdapterError('IDENTITY_MISMATCH');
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
    requireInstagramId(platformUserId);
    const body = await this.request(
      this.graphUrl(`${this.facebookPageId ?? platformUserId}/subscribed_apps`),
      // The Facebook Page subscription activates the Instagram object fields configured on the app.
      graphPost(accessToken, {subscribed_fields: this.facebookPageId ? 'feed' : INSTAGRAM_WEBHOOK_FIELDS}),
    );
    if (body.success !== true) throw new InstagramAdapterError('INVALID_RESPONSE');
  }

  async listMedia(
    accessToken: string,
    platformUserId: string,
    page: InstagramPageOptions = {},
  ): Promise<InstagramPage<InstagramMedia>> {
    requireInstagramId(platformUserId);
    const url = this.graphUrl(`${platformUserId}/media`, {fields: MEDIA_FIELDS});
    return this.readPage(accessToken, url, media, {...page, limit: page.limit ?? 25});
  }

  async listComments(
    accessToken: string,
    mediaId: string,
    page: InstagramPageOptions = {},
  ): Promise<InstagramPage<InstagramComment>> {
    requireInstagramId(mediaId);
    const url = this.graphUrl(`${mediaId}/comments`, {fields: COMMENT_FIELDS, order: 'reverse_chronological'});
    return this.readPage(accessToken, url, comment, {...page, limit: page.limit ?? 50});
  }

  async listConversations(
    accessToken: string,
    platformUserId: string,
    page: InstagramPageOptions = {},
  ): Promise<InstagramPage<InstagramConversation>> {
    requireInstagramId(platformUserId);
    const url = this.graphUrl(`${this.facebookPageId ?? platformUserId}/conversations`, {platform: 'instagram', fields: CONVERSATION_FIELDS});
    let limit = page.limit ?? 50;
    for (;;) {
      try {
        return await this.readPage(accessToken, url, conversation, {...page, limit});
      } catch (error) {
        // A broken detail expansion may make the entire page fail with Meta code 1.
        if (!(error instanceof InstagramAdapterError) || error.metaCode !== 1) throw error;
        if (limit === 1) break;
        limit = Math.max(1, Math.floor(limit / 2));
      }
    }

    url.searchParams.set('fields', 'id,updated_time');
    const result = await this.readPage(accessToken, url, conversation, {...page, limit: 1});
    return {...result, data: result.data.map(row => ({...row, detailsUnavailable: true}))};
  }

  async getConversation(accessToken: string, conversationId: string): Promise<InstagramConversation> {
    if (!nonBlankString(conversationId) || conversationId === '.' || conversationId === '..') {
      throw new InstagramAdapterError('REQUEST_REJECTED');
    }
    const url = this.graphUrl(encodeURIComponent(conversationId), {fields: CONVERSATION_DETAIL_FIELDS});
    const result = decode(conversation, await this.request(url, {headers: bearer(accessToken)}));
    if (result.id !== conversationId) throw new InstagramAdapterError('INVALID_RESPONSE');
    return result;
  }

  async getUserProfile(accessToken: string, recipientId: string): Promise<InstagramUserProfile> {
    requireInstagramId(recipientId);
    const url = this.graphUrl(recipientId, {fields: 'username,is_user_follow_business'});
    const profile = await this.request(url, {headers: bearer(accessToken)});
    return {
      username: nonBlankString(profile.username),
      followStatus: typeof profile.is_user_follow_business === 'boolean' ? profile.is_user_follow_business : 'unknown',
    };
  }

  async getUserFollowStatus(accessToken: string, recipientId: string): Promise<InstagramFollowStatus> {
    requireInstagramId(recipientId);
    try {
      return (await this.getUserProfile(accessToken, recipientId)).followStatus;
    } catch (error) {
      if (error instanceof InstagramAdapterError) return 'unknown';
      throw error;
    }
  }

  sendPrivateReply(
    accessToken: string,
    platformUserId: string,
    commentId: string,
    content: InstagramMessageContent,
  ): Promise<InstagramMessageReceipt> {
    return this.sendMessage(accessToken, platformUserId, {comment_id: commentId}, content);
  }

  sendDirectMessage(
    accessToken: string,
    platformUserId: string,
    recipientId: string,
    content: InstagramMessageContent,
  ): Promise<InstagramMessageReceipt> {
    return this.sendMessage(accessToken, platformUserId, {id: recipientId}, content);
  }

  async sendCommentReply(accessToken: string, commentId: string, message: string): Promise<{id: string}> {
    requireInstagramId(commentId);
    if (!InstagramWorkflowSchemas.publicReply.safeParse({variations: [message]}).success) {
      throw new InstagramAdapterError('REQUEST_REJECTED');
    }
    const body = await this.request(this.graphUrl(`${commentId}/replies`), graphPost(accessToken, {message}), true);
    if (!isInstagramId(body.id)) throw new InstagramAdapterError('DELIVERY_UNCONFIRMED');
    return {id: body.id};
  }

  protected graphUrl(path: string, params: Record<string, string> = {}): URL {
    const url = new URL(`${this.facebookPageId ? FACEBOOK_GRAPH_URL : GRAPH_URL}/${this.config.graphApiVersion}/${path}`);
    url.search = new URLSearchParams(params).toString();
    return url;
  }

  private async readPage<T>(
    accessToken: string,
    url: URL,
    rowSchema: z.ZodType<T>,
    {after, limit}: InstagramPageOptions,
  ): Promise<InstagramPage<T>> {
    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new InstagramAdapterError('REQUEST_REJECTED');
      url.searchParams.set('limit', String(limit));
    }
    if (after) url.searchParams.set('after', after);
    const body = await this.request(url, {headers: bearer(accessToken)});
    const data = decode(z.array(rowSchema), body.data);
    const paging = asObject(body.paging);
    if (!nonBlankString(paging?.next)) return {data, nextCursor: null};

    // Meta's next URL can contain a credential. Keep only the outer cursor and rebuild the URL.
    const nextCursor = nonBlankString(asObject(paging?.cursors)?.after);
    if (!nextCursor || nextCursor === after) throw new InstagramAdapterError('INVALID_RESPONSE');
    return {data, nextCursor};
  }

  private async sendMessage(
    accessToken: string,
    platformUserId: string,
    recipient: {id: string} | {comment_id: string},
    content: InstagramMessageContent,
  ): Promise<InstagramMessageReceipt> {
    requireInstagramId(platformUserId);
    const recipientId = 'id' in recipient ? recipient.id : null;
    requireInstagramId('id' in recipient ? recipient.id : recipient.comment_id);

    const {button, ...messageConfig} = content;
    const parsed = InstagramWorkflowSchemas.dm.safeParse({...messageConfig, button: button && {label: button.label}});
    if (!parsed.success || (button && !nonBlankString(button.payload))) {
      throw new InstagramAdapterError('REQUEST_REJECTED');
    }
    const {text, links} = parsed.data;
    const buttons =
      button && parsed.data.button
        ? [{type: 'postback', title: parsed.data.button.label, payload: button.payload}]
        : links?.map(({label, url}) => ({type: 'web_url', title: label, url}));
    const message = buttons?.length
      ? {attachment: {type: 'template', payload: {template_type: 'button', text, buttons}}}
      : {text};

    const body = await this.request(
      this.graphUrl(`${this.facebookPageId ?? platformUserId}/messages`),
      graphPost(accessToken, {
        recipient, message,
        ...(this.facebookPageId && 'id' in recipient ? {messaging_type: 'RESPONSE'} : {}),
      }),
      true,
    );
    const messageId = nonBlankString(body.message_id);
    if (!isInstagramId(body.recipient_id) || !messageId || (recipientId && body.recipient_id !== recipientId)) {
      throw new InstagramAdapterError('DELIVERY_UNCONFIRMED');
    }
    return {recipient_id: body.recipient_id, message_id: messageId};
  }

  protected request(url: URL, init?: RequestInit, sending = false, verifyingPage = false): Promise<Record<string, unknown>> {
    return metaGraphRequest(this.fetch, this.timeoutMs, url, init, sending, verifyingPage);
  }
}

/** One Meta Graph request with the shared timeout, redirect and failure classification rules. */
export async function metaGraphRequest(
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
  url: URL,
  init?: RequestInit,
  sending = false,
  verifyingPage = false,
): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(url, {...init, signal, redirect: 'error'});
    if (response.status === 429 || response.status >= 500) {
      // The HTTP status suffices. Discard the error body without waiting for it.
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 429) throw new InstagramAdapterError('RATE_LIMITED');
      throw new InstagramAdapterError(sending ? 'DELIVERY_UNCONFIRMED' : 'UPSTREAM_UNAVAILABLE');
    }
    text = await response.text();
  } catch (error) {
    if (error instanceof InstagramAdapterError) {
      throw error;
    }
    if (sending) throw new InstagramAdapterError('DELIVERY_UNCONFIRMED');
    throw new InstagramAdapterError(signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR');
  }

  const body = parseBody(text);
  if (!body) {
    // A JSON array is a parseable Graph response, hence a confirmed 4xx
    // rejection; an unparseable body does not establish that the token failed.
    if (!response.ok && !sending) {
      try {
        if (Array.isArray(JSON.parse(text))) throw new InstagramAdapterError(verifyingPage ? 'TOKEN_REJECTED' : 'REQUEST_REJECTED', undefined, undefined, response.status);
      } catch (error) {
        if (error instanceof InstagramAdapterError) throw error;
      }
    }
    throw new InstagramAdapterError(sending ? 'DELIVERY_UNCONFIRMED' : response.ok ? 'INVALID_RESPONSE' : 'UPSTREAM_UNAVAILABLE');
  }
  if (!response.ok || body.error != null) {
    if (verifyingPage && !response.ok) {
      const code = asObject(body.error)?.code;
      if (!isTransientGraphFailure(response.status, body)) {
        throw new InstagramAdapterError('TOKEN_REJECTED', typeof code === 'number' ? code : undefined, undefined, response.status);
      }
    }
    throw graphError(response.status, asObject(body.error), body.code, sending);
  }
  return body;
}

/** Select the adapter from the persisted credential, including the Page endpoint for messaging. */
export function instagramAdapterForAccount(
  config: InstagramConfig,
  account: {metaLogin: 'INSTAGRAM' | 'UNIFIED'; meta: unknown},
  options: InstagramAdapterOptions = {},
): InstagramAdapter | null {
  if (account.metaLogin === 'INSTAGRAM') return config.appId ? new InstagramAdapter(config, options) : null;
  const pageId = asObject(account.meta)?.pageId;
  return config.facebook && isGraphId(pageId)
    ? new InstagramAdapter(config.facebook, {...options, facebookPageId: pageId})
    : null;
}
