import {describe, expect, it, vi} from 'vitest';

import {MediaTransforms} from '../../media/MediaTransforms.js';
import {GraphClient} from '../GraphClient.js';
import type {PublishablePost} from '../NetworkPublisher.js';
import type {PostContext} from '../PublishCheckpoint.js';
import {createPublishContext} from '../PublishContext.js';
import {ContentLimitError} from '../PublishErrors.js';
import {TELEGRAM_FACTORY, TelegramPublisher} from '../TelegramPublisher.js';
import {TelegramPublishError} from '../TelegramErrors.js';
import {dropped, fail, item, MEDIA_BASE, ok, type Reply, scriptedGraph, TRANSFORMS} from './harness.js';

vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `https://media.example.com/${key}`}));

const TOKEN = 'TESTTOKEN';
const BASE = `https://api.telegram.org/bot${TOKEN}`;
const CHAT = '-1001234567890';
const route = (method: string) => `POST /bot${TOKEN}/${method}`;
const message = (id: number) => ok({ok: true, result: {message_id: id}});

interface PostOptions {
  content?: string | null;
  media?: unknown[];
  errorContext?: PostContext | null;
  username?: string | null;
  chat?: string;
}

const post = (options: PostOptions = {}): PublishablePost => ({
  id: 'post-1',
  content: options.content === undefined ? 'Hello world' : options.content,
  contentType: 'telegram_post',
  meta: {},
  media: options.media ?? [],
  errorContext: options.errorContext ?? null,
  account: {platformUserId: options.chat ?? CHAT, platform: 'TELEGRAM', username: options.username === undefined ? 'mychannel' : options.username, metaLogin: 'INSTAGRAM', scopes: [], meta: {chatId: options.chat ?? CHAT, type: 'channel'}},
});

const file = (name: string, mime: string, type?: string) => ({...item('image'), id: name, path: `plunk/w1/${name}`, url: `${MEDIA_BASE}/plunk/w1/${name}`, mime_type: mime, ...(type === undefined ? {} : {type})});
const jpg = (name = 'pic.jpg') => file(name, 'image/jpeg', 'image');
const mp4 = (name = 'clip.mp4') => file(name, 'video/mp4', 'video');
const resized = (name: string) => `${MEDIA_BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=2048/plunk/w1/${name}`;

function setup(script: Record<string, Reply | Reply[]>, transforms = TRANSFORMS) {
  const graph = scriptedGraph(script);
  const publisher = new TelegramPublisher({
    client: new GraphClient('', {fetch: graph.fetch as unknown as typeof globalThis.fetch, sleep: async () => undefined, retryDelayMs: 0}),
    baseUrl: BASE,
    transforms: new MediaTransforms(transforms),
  });
  const stored: PostContext[] = [];
  const run = (input: PublishablePost) => publisher.publish(input, createPublishContext(input, async (_id, context) => void stored.push(JSON.parse(JSON.stringify(context)) as PostContext)));
  return {graph, publisher, run, stored};
}

// Ported from TryPost: tests/Feature/Services/Social/TelegramPublisherTest.php.
describe('Telegram publisher', () => {
  it('sends a text-only message', async () => {
    const {graph, run} = setup({[route('sendMessage')]: message(42)});
    const result = await run(post());
    expect(result).toEqual({id: '42', url: 'https://t.me/mychannel/42'});
    expect(graph.last(route('sendMessage')).body).toEqual({chat_id: CHAT, text: 'Hello world', parse_mode: 'HTML'});
  });

  it('sends a single image with its caption, through the Cloudflare URL', async () => {
    const {graph, run} = setup({[route('sendPhoto')]: message(7)});
    await run(post({content: 'A photo', media: [jpg()]}));
    expect(graph.last(route('sendPhoto')).body).toEqual({chat_id: CHAT, photo: resized('pic.jpg'), caption: 'A photo', parse_mode: 'HTML'});
  });

  it('sends a single video by its own URL', async () => {
    const {graph, run} = setup({[route('sendVideo')]: message(8)});
    await run(post({content: 'A clip', media: [mp4()]}));
    expect(graph.last(route('sendVideo')).body).toMatchObject({video: `${MEDIA_BASE}/plunk/w1/clip.mp4`, caption: 'A clip', parse_mode: 'HTML'});
  });

  it('sends a file that is neither image nor video as a document', async () => {
    const {graph, run} = setup({[route('sendDocument')]: message(9)});
    await run(post({content: 'A file', media: [file('report.pdf', 'application/pdf', 'document')]}));
    expect(graph.last(route('sendDocument')).body).toMatchObject({document: `${MEDIA_BASE}/plunk/w1/report.pdf`});
  });

  it('sends a GIF as it is, without resizing it', async () => {
    const {graph, run} = setup({[route('sendPhoto')]: message(10)});
    await run(post({media: [file('a.gif', 'image/gif', 'image')]}));
    expect(graph.last(route('sendPhoto')).body.photo).toBe(`${MEDIA_BASE}/plunk/w1/a.gif`);
  });

  it('sends several files as an album, with the caption on the first one only, and keeps the id of the first message', async () => {
    const {graph, run} = setup({[route('sendMediaGroup')]: ok({ok: true, result: [{message_id: 11}, {message_id: 12}]})});
    const result = await run(post({content: 'Album', media: [jpg('a.jpg'), mp4('b.mp4')]}));
    expect(result.id).toBe('11');
    expect(graph.last(route('sendMediaGroup')).body).toEqual({
      chat_id: CHAT,
      media: [{type: 'photo', media: resized('a.jpg'), caption: 'Album', parse_mode: 'HTML'}, {type: 'video', media: `${MEDIA_BASE}/plunk/w1/b.mp4`}],
    });
  });

  it('sends only the first ten files, dropping the rest without a word', async () => {
    const {graph, run} = setup({[route('sendMediaGroup')]: ok({ok: true, result: [{message_id: 1}]})});
    await run(post({media: Array.from({length: 12}, (_, n) => jpg(`p${n}.jpg`))}));
    expect((graph.last(route('sendMediaGroup')).body.media as unknown[]).length).toBe(10);
  });

  it('sends a long text as its own message after the media, which then carries no caption', async () => {
    const long = 'x'.repeat(1500);
    const {graph, run} = setup({[route('sendPhoto')]: message(5), [route('sendMessage')]: message(6)});
    const result = await run(post({content: long, media: [jpg()]}));
    expect(graph.last(route('sendPhoto')).body.caption).toBe('');
    expect(graph.last(route('sendMessage')).body.text).toBe(long);
    expect(result.id).toBe('5'); // the id of the post is the media's
    expect(graph.calls.map(call => call.key)).toEqual([route('sendPhoto'), route('sendMessage')]);
  });

  it('keeps a text of exactly 1024 characters as the caption', async () => {
    const {graph, run} = setup({[route('sendPhoto')]: message(5)});
    await run(post({content: 'y'.repeat(1024), media: [jpg()]}));
    expect(graph.count(route('sendMessage'))).toBe(0);
    expect((graph.last(route('sendPhoto')).body.caption as string).length).toBe(1024);
  });

  it('rejects a text over the 4096 limit without calling Telegram', async () => {
    const {graph, run} = setup({});
    await expect(run(post({content: 'x'.repeat(4097)}))).rejects.toBeInstanceOf(ContentLimitError);
    expect(graph.calls).toHaveLength(0);
  });

  it('measures the limit against the text that is read, not the markup', async () => {
    const {run} = setup({[route('sendMessage')]: message(1)});
    await expect(run(post({content: `<p>${'a&amp;'.repeat(2000)}</p>`}))).resolves.toMatchObject({id: '1'});
  });

  it('throws the mapped error on a response that is not ok', async () => {
    const {run} = setup({[route('sendMessage')]: fail(403, {ok: false, error_code: 403, description: 'Forbidden: bot is not a member of the channel chat'})});
    await expect(run(post())).rejects.toMatchObject({name: 'TelegramPublishError', category: 'permission', platformErrorCode: '403'});
  });

  it('treats a 200 answer that is not ok as a failure', async () => {
    const {run} = setup({[route('sendMessage')]: ok({ok: false, description: 'Weird'})});
    await expect(run(post())).rejects.toBeInstanceOf(TelegramPublishError);
  });

  it('carries the flood wait of a 429 on the error, after the three tries of the HTTP layer', async () => {
    const {graph, run} = setup({[route('sendMessage')]: fail(429, {ok: false, description: 'Too Many Requests: retry after 9', parameters: {retry_after: 9}})});
    const error = await run(post()).catch((caught: unknown) => caught as TelegramPublishError);
    expect(error).toMatchObject({category: 'rate_limit'});
    expect(error.retryAt).toBeInstanceOf(Date);
    expect(graph.count(route('sendMessage'))).toBe(3);
  });

  it('builds the private-channel URL when there is no username', async () => {
    const {run} = setup({[route('sendMessage')]: message(99)});
    const result = await run(post({username: null, chat: '-1009876543210'}));
    expect(result.url).toBe('https://t.me/c/9876543210/99');
  });

  it('keeps links intact', async () => {
    const {graph, run} = setup({[route('sendMessage')]: message(42)});
    await run(post({content: 'New post: https://acme.com/blog'}));
    expect(graph.last(route('sendMessage')).body.text).toBe('New post: https://acme.com/blog');
  });

  it('sends a group chat (negative id) the same way as a channel', async () => {
    const {graph, run} = setup({[route('sendMessage')]: message(3)});
    await run(post({chat: '-4012345678', username: null}));
    expect(graph.last(route('sendMessage')).body.chat_id).toBe('-4012345678');
  });

  it('never puts the bot token in a header or the body', async () => {
    const {graph, run} = setup({[route('sendMessage')]: message(1)});
    await run(post());
    const call = graph.last(route('sendMessage'));
    expect(JSON.stringify(call.body)).not.toContain(TOKEN);
    expect(JSON.stringify(call.headers)).not.toContain(TOKEN);
  });

  it('records image_not_resized when Cloudflare Images is not configured', async () => {
    const {run} = setup({[route('sendPhoto')]: message(1)}, {transformBaseUrl: null, storyComposerUrl: null});
    expect(await run(post({media: [jpg()]}))).toMatchObject({id: '1', media_warnings: ['image_not_resized']});
  });
});

// Decision D5: what Telegram accepted is stored before the next call, so a retry never posts twice (TryPost repeats everything).
describe('Telegram publisher checkpoints (D5)', () => {
  it('stores the media message before the long text, and a retry after a failed text sends only the text', async () => {
    const long = 'x'.repeat(1500);
    const first = setup({[route('sendPhoto')]: message(5), [route('sendMessage')]: fail(500, {ok: false, description: 'Internal'})});
    const input = post({content: long, media: [jpg()]});
    await expect(first.run(input)).rejects.toMatchObject({category: 'server_error'});
    expect(first.stored.at(-1)).toMatchObject({publish_steps: {media: {id: '5'}}});

    const retry = setup({[route('sendMessage')]: message(6)});
    const result = await retry.run(post({content: long, media: [jpg()], errorContext: first.stored.at(-1)!}));
    expect(retry.graph.count(route('sendPhoto'))).toBe(0);
    expect(retry.graph.count(route('sendMessage'))).toBe(1);
    expect(result.id).toBe('5');
  });

  it('does nothing at all when the whole publish is already stored', async () => {
    const {graph, run} = setup({});
    const result = await run(post({errorContext: {publish_steps: {text: {id: '77'}}}}));
    expect(result.id).toBe('77');
    expect(graph.calls).toHaveLength(0);
  });

  it('does not send again when the connection drops during a send: the message may exist', async () => {
    const {graph, run, stored} = setup({[route('sendMessage')]: dropped});
    const error = await run(post()).catch((caught: unknown) => caught as TelegramPublishError);
    expect(error).toMatchObject({name: 'TelegramPublishError', category: 'server_error', userMessage: expect.stringContaining('Check the chat')});
    expect(graph.count(route('sendMessage'))).toBe(1);
    expect(stored).toHaveLength(0);
  });

  it('stores nothing for a call Telegram refused', async () => {
    const {run, stored} = setup({[route('sendMessage')]: fail(400, {ok: false, description: 'Bad Request: chat not found'})});
    await expect(run(post())).rejects.toMatchObject({userMessage: 'Bad Request: chat not found'});
    expect(stored).toHaveLength(0);
  });
});

describe('the Telegram row of the registry', () => {
  it('publishes, with the bot as its credential', () => {
    expect(TELEGRAM_FACTORY).toMatchObject({network: 'TELEGRAM', label: 'Telegram', implemented: true, resumeCheckpoints: [], discardOnLimitWait: []});
    const publisher = TELEGRAM_FACTORY.createPublisher({accessToken: TOKEN, baseUrl: BASE}, {} as never, {} as never);
    expect(publisher).toBeInstanceOf(TelegramPublisher);
  });
});
