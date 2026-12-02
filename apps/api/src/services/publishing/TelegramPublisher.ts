/**
 * Publishes one post to a Telegram chat through the Bot API, as the one bot every connected channel shares. A port of TryPost
 * `Telegram/TelegramPublisher`: no media is a `sendMessage` (HTML); one media is `sendPhoto`, `sendVideo` or `sendDocument`; two to ten
 * are a `sendMediaGroup` with the caption on the first; only the first ten files go (the rest are dropped, as in TryPost); a text over
 * the 1024-character caption limit goes as its own message after the media; the id of the post is the id of its first message.
 *
 * Differences that are on purpose: images are the URLs Cloudflare Images answers (the server never processes media); the chat is the
 * channel's own `platformUserId`; and (decision D5) each message the network accepted is stored through `ctx.once` before the next
 * call, so a retry after the media but before the long text sends only the text, and a connection that drops during a send fails
 * with "check the chat" instead of sending again (the message may exist). TryPost repeats the whole publish.
 */
import {classifyMedia, contentTypeNetwork, displayLength, displayTextFor, isContentType, maxContentLength, sanitizeContent} from '@plunk/shared';

import {currentUrl, type MediaFile, MediaTransforms} from '../media/MediaTransforms.js';
import {GraphClient, GraphConnectionError} from './GraphClient.js';
import type {GraphResponse} from './GraphResponse.js';
import {TELEGRAM_CREDENTIALS} from './NetworkCredentials.js';
import {MEDIA_WARNINGS_RESULT, type NetworkPublisher, type NetworkPublisherFactory, type PublishablePost, type PublishContext, type PublishResult} from './NetworkPublisher.js';
import {ContentLimitError} from './PublishErrors.js';
import {createPublishContext} from './PublishContext.js';
import {skeletonFactory} from './SkeletonFactory.js';
import {TELEGRAM_NOT_CONFIRMED_MESSAGE, telegramErrorFor, TelegramPublishError} from './TelegramErrors.js';

/** Telegram caps a media caption at 1024 characters; a text-only message allows 4096. */
export const CAPTION_LIMIT = 1024;
/** One album takes ten items; the rest of the files are dropped. */
export const ALBUM_LIMIT = 10;

type Json = Record<string, unknown>;
type MediaKind = 'photo' | 'video' | 'document';
const SEND_METHOD: Record<MediaKind, string> = {photo: 'sendPhoto', video: 'sendVideo', document: 'sendDocument'};

const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const idText = (value: unknown): string | null => (typeof value === 'number' || (typeof value === 'string' && value !== '') ? String(value) : null);

function kindOf(item: MediaFile): MediaKind {
  const type = (item as Json).type;
  const kind = type === 'image' || type === 'video' ? type : classifyMedia(item.mime_type, item.path);
  return kind === 'image' ? 'photo' : kind === 'video' ? 'video' : 'document';
}

export interface TelegramPublisherOptions {
  client: GraphClient;
  /** `https://api.telegram.org/bot<token>`: the token is part of every Bot API URL, so this is never logged. */
  baseUrl: string;
  transforms: MediaTransforms;
}

export class TelegramPublisher implements NetworkPublisher {
  private warnings: string[] = [];

  constructor(private readonly options: TelegramPublisherOptions) {}

  /** `PublishContentValidator::validate` for Telegram: the text that is read must fit the message limit (nothing else gates it). */
  validate(post: PublishablePost): void {
    const limit = maxContentLength('TELEGRAM');
    if (displayLength(displayTextFor(post.content ?? '', 'TELEGRAM')) > limit) {
      throw new ContentLimitError(`The text is too long for Telegram (limit ${limit} characters).`, 'telegram');
    }
  }

  async publish(post: PublishablePost, ctx: PublishContext = createPublishContext(post, async () => undefined)): Promise<PublishResult> {
    this.validate(post);
    this.warnings = [];
    const type = post.contentType;
    if (isContentType(type) && contentTypeNetwork(type) !== 'TELEGRAM') throw new Error(`Content type ${type} is not a Telegram type`);

    const chatId = post.account.platformUserId;
    const content = sanitizeContent(post.content ?? '', 'TELEGRAM');
    const files = (Array.isArray(post.media) ? post.media.filter(isRecord) : []).slice(0, ALBUM_LIMIT) as MediaFile[];

    let messageId: string;
    if (files.length === 0) {
      messageId = (await ctx.once('text', () => this.sendText(chatId, content))).id;
    } else {
      const fits = Array.from(content).length <= CAPTION_LIMIT;
      const caption = fits ? content : '';
      messageId = (await ctx.once('media', () => (files.length === 1 ? this.sendSingle(chatId, files[0]!, caption) : this.sendAlbum(chatId, files, caption)))).id;
      // A long text cannot ride along as a caption: it follows as a message of its own, after the media is stored.
      if (!fits) await ctx.once('text', () => this.sendText(chatId, content));
    }
    const result: PublishResult = {id: messageId, url: this.postUrl(post, chatId, messageId)};
    return this.warnings.length === 0 ? result : {...result, [MEDIA_WARNINGS_RESULT]: [...new Set(this.warnings)]};
  }

  private sendText(chatId: string, text: string): Promise<{id: string}> {
    return this.call('sendMessage', {chat_id: chatId, text, parse_mode: 'HTML'}, 'result.message_id');
  }

  private sendSingle(chatId: string, item: MediaFile, caption: string): Promise<{id: string}> {
    const kind = kindOf(item);
    return this.call(SEND_METHOD[kind], {chat_id: chatId, [kind]: this.urlOf(item, kind), caption, parse_mode: 'HTML'}, 'result.message_id');
  }

  private sendAlbum(chatId: string, items: MediaFile[], caption: string): Promise<{id: string}> {
    const media = items.map((item, index) => {
      const kind = kindOf(item);
      return {type: kind, media: this.urlOf(item, kind), ...(index === 0 && caption !== '' ? {caption, parse_mode: 'HTML'} : {})};
    });
    return this.call('sendMediaGroup', {chat_id: chatId, media}, 'result.0.message_id');
  }

  /** An image goes by the URL Cloudflare Images answers (2048 px JPEG, a GIF as it is); anything else by its own URL. */
  private urlOf(item: MediaFile, kind: MediaKind): string {
    if (kind !== 'photo') return currentUrl(item);
    const variant = this.options.transforms.imageFor('TELEGRAM', item);
    if (variant.warning) this.warnings.push(variant.warning);
    return variant.url;
  }

  /**
   * One Bot API call. The message it creates may exist even when the answer never arrives, so a dropped connection is not tried again
   * here: the post fails and the user checks the chat (D5).
   */
  private async call(method: string, payload: Json, idPath: string): Promise<{id: string}> {
    let response: GraphResponse;
    try {
      response = await this.options.client.postJson(`${this.options.baseUrl}/${method}`, payload);
    } catch (error) {
      if (!(error instanceof GraphConnectionError)) throw error;
      throw new TelegramPublishError({userMessage: TELEGRAM_NOT_CONFIRMED_MESSAGE, category: 'server_error'});
    }
    if (response.failed || response.get('ok') !== true) throw telegramErrorFor(response);
    const id = idText(response.get(idPath));
    if (id === null) throw new TelegramPublishError({userMessage: TELEGRAM_NOT_CONFIRMED_MESSAGE, category: 'server_error', rawResponse: response.body});
    return {id};
  }

  /** `t.me/<username>/<id>`, or `t.me/c/<chat id without -100>/<id>` for a chat with no public name. */
  private postUrl(post: PublishablePost, chatId: string, messageId: string): string {
    const meta = isRecord(post.account.meta) ? post.account.meta : {};
    const username = (typeof meta.username === 'string' ? meta.username : post.account.username) ?? '';
    return username !== '' ? `https://t.me/${username}/${messageId}` : `https://t.me/c/${chatId.replace(/^-100/, '')}/${messageId}`;
  }
}

const base = skeletonFactory('TELEGRAM', 'Telegram', TELEGRAM_CREDENTIALS) as unknown as NetworkPublisherFactory;

/** The Telegram row of `PublisherRegistry`: the bot token is the credential and the bot's chat is the channel's own id. */
export const TELEGRAM_FACTORY: NetworkPublisherFactory = {
  ...base,
  implemented: true,
  createPublisher: credentials => new TelegramPublisher({client: new GraphClient(''), baseUrl: credentials.baseUrl, transforms: new MediaTransforms()}),
};
