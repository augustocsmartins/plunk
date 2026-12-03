/** The webhook rules of TryPost `WebhookServiceTest` and `WebhookRequestRules`: signing, the test event, the endpoint guard, dispatch, payload. */
import {createServer} from 'node:http';

import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {bodyPrefix, nodeTransport, vetEndpoint} from '../SafeHttp.js';
import {assertEndpointAllowed, createWebhook, dispatchEvent, openSecret, postPayload, replayLog, rotateSecret, sendTest, signature, updateWebhook, validateWebhookInput} from '../WebhookService.js';
import {hook, prisma, scene, unwire, wireNet, type Net} from './support';

let net: Net;
beforeEach(() => void (net = wireNet()));
afterEach(unwire);

describe('signing and the test event', () => {
  it('signs the exact body with HMAC-SHA256 and the signing secret', () => {
    expect(signature('{"a":1}', 'whsec_x')).toMatch(/^[0-9a-f]{64}$/);
    expect(signature('{"a":1}', 'whsec_x')).not.toBe(signature('{"a":1}', 'whsec_y'));
  });

  it('sends a signed webhook.test with empty data, 5 seconds, to the vetted address', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    await sendTest(workspace.id, row.id);
    const sent = net.sent[0]!;
    const envelope = JSON.parse(sent.body);
    expect(envelope).toMatchObject({type: 'webhook.test', data: {}});
    expect(envelope.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent.headers['X-Webhook-Signature']).toBe(signature(sent.body, 'whsec_test'));
    expect(sent).toMatchObject({address: '93.184.216.34', timeoutMs: 5000});
  });

  it('answers 422 when the endpoint is unreachable or answers outside 2xx', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    net.reply = new Error('connect ECONNREFUSED');
    await expect(sendTest(workspace.id, row.id)).rejects.toMatchObject({message: 'The endpoint is not reachable.'});
    net.reply = {status: 500, body: ''};
    await expect(sendTest(workspace.id, row.id)).rejects.toMatchObject({message: 'The endpoint returned HTTP 500.'});
  });

  it('refuses a private endpoint on the test event', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id, {endpoint: 'http://10.0.0.5/hook'});
    await expect(sendTest(workspace.id, row.id)).rejects.toMatchObject({message: 'This endpoint is not allowed.'});
    expect(net.sent).toHaveLength(0);
  });
});

describe('the endpoint guard', () => {
  it('refuses loopback, private, link-local, metadata, credentials and other schemes', async () => {
    for (const endpoint of ['http://127.0.0.1/x', 'http://10.1.2.3/x', 'http://192.168.0.1/x', 'http://169.254.169.254/latest', 'http://[::1]/x', 'ftp://example.com/x', 'https://user:pw@example.com/x', 'not a url']) {
      await expect(vetEndpoint(endpoint), endpoint).rejects.toThrow('not allowed');
    }
    await expect(assertEndpointAllowed('http://127.0.0.1/x')).rejects.toBeDefined();
  });

  it('refuses a host that resolves to a private address', async () => {
    const {setResolver} = await import('../SafeHttp.js');
    setResolver(async () => '10.0.0.7');
    await expect(vetEndpoint('https://rebind.example.com/x')).rejects.toThrow('not allowed');
  });

  it('keeps the vetted address even when the host would answer differently later', async () => {
    const vetted = await vetEndpoint('https://hooks.example.com/in');
    expect(vetted).toMatchObject({address: '93.184.216.34', family: 4});
  });

  it('does not follow a redirect and reads only the first bytes of a long answer', async () => {
    let hits = 0;
    const server = createServer((req, res) => {
      hits += 1;
      if (req.url === '/redirect') return void res.writeHead(302, {Location: '/target'}).end();
      res.writeHead(200).end('é'.repeat(5000));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as {port: number}).port;
    const call = (path: string, maxBytes: number) =>
      nodeTransport({endpoint: {url: new URL(`http://hooks.invalid:${port}${path}`), address: '127.0.0.1', family: 4}, body: '{}', headers: {'Content-Type': 'application/json'}, timeoutMs: 2000, maxBytes});
    const redirect = await call('/redirect', 2000);
    expect(redirect.status).toBe(302);
    expect(hits).toBe(1);
    const long = await call('/', 2000);
    expect(long.status).toBe(200);
    // 2000 bytes of two-byte characters is 1000 characters: nothing is cut in half.
    expect(long.body).toBe('é'.repeat(1000));
    expect((await call('/', 0)).body).toBe('');
    server.close();
  });

  it('never stores a character cut in half or a NUL byte', () => {
    expect(bodyPrefix(Buffer.from('aé'), 2)).toBe('a');
    expect(bodyPrefix(Buffer.from('a\0b'), 10)).toBe('ab');
  });
});

describe('validation', () => {
  it('requires an endpoint and a known event, and refuses wildcards', () => {
    expect(() => validateWebhookInput({}, false)).toThrow();
    expect(() => validateWebhookInput({endpoint: 'ftp://x.com', events: ['post.published']}, false)).toThrow();
    expect(() => validateWebhookInput({endpoint: 'https://x.com', events: ['*']}, false)).toThrow();
    expect(() => validateWebhookInput({endpoint: 'https://x.com', events: ['post.*']}, false)).toThrow();
    expect(() => validateWebhookInput({endpoint: 'https://x.com', events: []}, false)).toThrow();
    expect(() => validateWebhookInput({endpoint: 'https://x.com/' + 'a'.repeat(260), events: ['post.created']}, false)).toThrow();
    expect(validateWebhookInput({endpoint: 'https://x.com', events: ['post.created', 'post.created']}, false).events).toEqual(['post.created']);
  });

  it('accepts only enabled or disabled as a status, and only on update', () => {
    expect(() => validateWebhookInput({status: 'paused'}, true)).toThrow();
    expect(() => validateWebhookInput({endpoint: 'https://x.com', events: ['post.created'], status: 'enabled'}, false)).toThrow();
    expect(validateWebhookInput({status: 'disabled'}, true)).toEqual({status: 'disabled'});
  });
});

describe('create, update and rotate', () => {
  it('creates enabled with a whsec_ secret that is not pinged', async () => {
    const {workspace} = await scene();
    const {webhook, secret} = await createWebhook(workspace.id, {endpoint: 'https://hooks.example.com/in', events: ['post.published', 'post.failed']});
    expect(secret).toMatch(/^whsec_.{32}$/);
    expect(webhook).toMatchObject({status: 'enabled', consecutiveFailures: 0});
    expect(openSecret(webhook.signingSecret)).toBe(secret);
    expect(net.sent).toHaveLength(0);
  });

  it('refuses a private endpoint on create and on a changed endpoint, but not an unchanged one', async () => {
    const {workspace} = await scene();
    await expect(createWebhook(workspace.id, {endpoint: 'http://192.168.1.1/x', events: ['post.created']})).rejects.toMatchObject({message: 'This endpoint is not allowed.'});
    const row = await hook(workspace.id, {endpoint: 'http://192.168.1.1/legacy'});
    await expect(updateWebhook(workspace.id, row.id, {endpoint: 'http://10.0.0.1/x'})).rejects.toBeDefined();
    await expect(updateWebhook(workspace.id, row.id, {endpoint: 'http://192.168.1.1/legacy', events: ['post.failed']})).resolves.toMatchObject({events: ['post.failed']});
  });

  it('re-enabling a webhook that was not enabled resets the failures; an enabled one keeps them', async () => {
    const {workspace} = await scene();
    const paused = await hook(workspace.id, {status: 'paused', consecutiveFailures: 5, pausedAt: new Date()});
    expect(await updateWebhook(workspace.id, paused.id, {status: 'enabled'})).toMatchObject({status: 'enabled', consecutiveFailures: 0, pausedAt: null});
    const running = await hook(workspace.id, {consecutiveFailures: 3});
    expect(await updateWebhook(workspace.id, running.id, {status: 'enabled'})).toMatchObject({consecutiveFailures: 3});
  });

  it('rotates to a new secret', async () => {
    const {workspace} = await scene();
    const row = await hook(workspace.id);
    const {secret} = await rotateSecret(workspace.id, row.id);
    expect(secret).not.toBe('whsec_test');
    expect(openSecret((await prisma.outboundWebhook.findUniqueOrThrow({where: {id: row.id}})).signingSecret)).toBe(secret);
  });
});

describe('dispatch', () => {
  it('queues one log and one job per enabled webhook that listens to the event', async () => {
    const {workspace} = await scene();
    const a = await hook(workspace.id);
    await hook(workspace.id, {events: ['post.created']});
    await hook(workspace.id, {status: 'disabled'});
    await hook(workspace.id, {status: 'paused'});
    await hook(workspace.id, {events: ['*', 'post.*']});
    expect(await dispatchEvent(workspace.id, 'post.published', {id: 'p1'})).toBe(1);
    expect(net.queued).toHaveLength(1);
    const log = await prisma.outboundWebhookLog.findFirstOrThrow({where: {webhookId: a.id}});
    expect(log.payload).toMatchObject({id: log.id, type: 'post.published', data: {id: 'p1'}});
    expect(net.queued[0]).toMatchObject({name: 'deliver', data: {kind: 'deliver', webhookLogId: log.id, force: false}, opts: {jobId: `webhook-${log.id}`}});
  });

  it('delivers to several webhooks of the workspace and none of another', async () => {
    const {workspace} = await scene();
    const other = await scene();
    await hook(workspace.id);
    await hook(workspace.id);
    await hook(other.workspace.id);
    expect(await dispatchEvent(workspace.id, 'post.published', {})).toBe(2);
  });

  it('replays a log as a forced delivery with a new envelope id, and refuses a log of another webhook', async () => {
    const {workspace} = await scene();
    const a = await hook(workspace.id);
    const b = await hook(workspace.id);
    await dispatchEvent(workspace.id, 'post.published', {id: 'p1'});
    const log = await prisma.outboundWebhookLog.findFirstOrThrow({where: {webhookId: a.id}});
    const id = await replayLog(workspace.id, a.id, log.id);
    expect(id).not.toBe(log.id);
    expect(net.queued.at(-1)).toMatchObject({data: {webhookLogId: id, force: true}});
    expect((await prisma.outboundWebhookLog.findUniqueOrThrow({where: {id}})).payload).toMatchObject({type: 'post.published', data: {id: 'p1'}});
    await expect(replayLog(workspace.id, b.id, log.id)).rejects.toMatchObject({code: 404});
    const other = await scene();
    await expect(replayLog(other.workspace.id, a.id, log.id)).rejects.toMatchObject({code: 404});
  });
});

describe('postPayload', () => {
  it('carries the lifecycle fields, author, labels, media and channel', async () => {
    const {user, workspace} = await scene();
    const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: 'u1', username: 'loja', displayName: 'Loja'}});
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Promo', color: '#ff0000'}});
    const post = await prisma.post.create({
      data: {
        workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, platform: 'INSTAGRAM', content: 'Oi', status: 'published', publishStatus: 'published', createdVia: 'api',
        publishedAt: new Date('2030-01-02T03:04:05Z'), errorMessage: 'boom', media: [{id: 'm1', url: 'https://cdn.example.com/a.jpg', type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg'}],
        labels: {create: [{labelId: label.id}]},
      },
    });
    const payload = (await postPayload(post.id))!;
    expect(payload).toMatchObject({
      id: post.id, workspace_id: workspace.id, user_id: user.id, status: 'published', created_via: 'api', content: 'Oi', published_at: '2030-01-02T03:04:05.000Z', publish_status: 'published',
      author: {id: user.id}, workspace: {id: workspace.id}, labels: [{id: label.id, name: 'Promo', color: '#ff0000'}], error_message: 'boom', platform: 'INSTAGRAM',
      social_account: {id: account.id, display_name: 'Loja', username: 'loja'}, media: [{id: 'm1', url: 'https://cdn.example.com/a.jpg', type: 'image', mime_type: 'image/jpeg', original_filename: 'a.jpg'}],
    });
  });

  it('has a null author without a user and keeps the display fields when the channel is gone', async () => {
    const {workspace} = await scene();
    const post = await prisma.post.create({data: {workspaceId: workspace.id, content: 'x', status: 'draft', platformName: 'Loja', platformUsername: 'loja', platformAvatar: 'https://a/b.png'}});
    const payload = (await postPayload(post.id))!;
    expect(payload).toMatchObject({author: null, social_account: null, display_name: 'Loja', display_username: 'loja', display_avatar: 'https://a/b.png'});
    expect(await postPayload('00000000-0000-0000-0000-000000000000')).toBeNull();
  });
});
