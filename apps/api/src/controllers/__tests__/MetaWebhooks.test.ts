import {createHmac} from 'node:crypto';

import type {Request, Response} from 'express';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getPrismaClient} from '../../../../../test/helpers';
import {InstagramWebhookService} from '../../services/social/InstagramWebhookService';
import {META_WEBHOOK_MAX_BODY_BYTES, MetaWebhooks} from '../MetaWebhooks';

const APP_SECRET = 'instagram-app-secret';
const FB_SECRET = 'facebook-app-secret';
const VERIFY = 'verify-token-123';

function res() {
  const out = {status: 0, body: undefined as unknown, type: ''};
  const r = {
    status(c: number) {
      out.status = c;
      return this;
    },
    type(t: string) {
      out.type = t;
      return this;
    },
    json(b: unknown) {
      out.body = b;
      return this;
    },
    send(b: unknown) {
      out.body = b;
      return this;
    },
  } as unknown as Response;
  return {r, out};
}

const sign = (body: Buffer | string, secret = FB_SECRET) =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

const post = (body: unknown, signature?: string) =>
  ({body, headers: signature ? {'x-hub-signature-256': signature} : {}}) as unknown as Request;

const comment = (accountId: string, id: string) => ({
  object: 'instagram',
  entry: [
    {
      id: accountId,
      time: 1700000000,
      changes: [{field: 'comments', value: {id, text: 'oi', from: {id: '99'}, media: {id: 'm1'}}}],
    },
  ],
});

describe('MetaWebhooks controller', () => {
  const prisma = getPrismaClient();
  const controller = new MetaWebhooks();

  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', APP_SECRET);
    vi.stubEnv('FACEBOOK_APP_SECRET', FB_SECRET);
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', VERIFY);
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
    vi.stubEnv('API_URI', 'https://api.example.com');
    vi.stubEnv('DASHBOARD_URI', 'https://app.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('GET (challenge)', () => {
    const get = (query: Record<string, string>) => {
      const {r, out} = res();
      controller.verify({query} as unknown as Request, r);
      return out;
    };

    it('echoes the challenge as text for a valid token', () => {
      const out = get({'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '12345'});
      expect(out).toMatchObject({status: 200, body: '12345', type: 'text/plain'});
    });

    it.each([
      ['wrong token', {'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1'}],
      ['wrong mode', {'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1'}],
      ['missing token', {'hub.mode': 'subscribe', 'hub.challenge': '1'}],
      ['missing challenge', {'hub.mode': 'subscribe', 'hub.verify_token': VERIFY}],
    ])('refuses %s with 403', (_n, q) => {
      expect(get(q).status).toBe(403);
    });

    it('is 404 when Instagram is disabled', () => {
      vi.stubEnv('INSTAGRAM_ENABLED', 'false');
      expect(get({'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1'}).status).toBe(404);
    });
  });

  describe('POST', () => {
    const send = async (req: Request) => {
      const {r, out} = res();
      await controller.receive(req, r);
      return out;
    };
    const count = () => prisma.webhookEvent.count({where: {kind: 'INGRESS'}});

    it('stores events and answers 200 for a valid signature (either configured secret)', async () => {
      const raw = Buffer.from(JSON.stringify(comment('17841', 'c1')));
      expect((await send(post(raw, sign(raw)))).status).toBe(200);
      expect(await count()).toBe(1);

      const raw2 = Buffer.from(JSON.stringify(comment('17841', 'c2')));
      expect((await send(post(raw2, sign(raw2, APP_SECRET)))).status).toBe(200);
      expect(await count()).toBe(2);
    });

    it('rejects missing, malformed and wrong signatures with 401 and stores nothing', async () => {
      const raw = Buffer.from(JSON.stringify(comment('17841', 'c1')));
      for (const sig of [undefined, 'garbage', sign(raw).replace('sha256=', ''), sign(raw, 'other')]) {
        expect((await send(post(raw, sig))).status).toBe(401);
      }
      expect(await count()).toBe(0);
    });

    it('rejects a tampered body', async () => {
      const raw = Buffer.from(JSON.stringify(comment('17841', 'c1')));
      const sig = sign(raw);
      expect((await send(post(Buffer.from(JSON.stringify(comment('17841', 'c9'))), sig))).status).toBe(401);
    });

    it('verifies the original bytes, whatever the whitespace', async () => {
      const spaced = Buffer.from(JSON.stringify(comment('17841', 'c1'), null, 4));
      expect((await send(post(spaced, sign(spaced)))).status).toBe(200);
      const compact = Buffer.from(JSON.stringify(comment('17841', 'c1')));
      expect((await send(post(spaced, sign(compact)))).status).toBe(401);
    });

    it('answers 400 for signed invalid JSON and for a non-Buffer body', async () => {
      const raw = Buffer.from('{not json');
      expect((await send(post(raw, sign(raw)))).status).toBe(400);
      expect((await send(post({object: 'instagram'}, 'sha256=' + '0'.repeat(64)))).status).toBe(400);
    });

    it('answers 413 for an oversized body', async () => {
      const raw = Buffer.alloc(META_WEBHOOK_MAX_BODY_BYTES + 1, 'a');
      expect((await send(post(raw, sign(raw)))).status).toBe(413);
    });

    it('answers 503 when the database write fails', async () => {
      vi.spyOn(InstagramWebhookService, 'ingest').mockRejectedValueOnce(new Error('db down'));
      const raw = Buffer.from(JSON.stringify(comment('17841', 'c1')));
      expect((await send(post(raw, sign(raw)))).status).toBe(503);
    });

    it('is 404 when disabled', async () => {
      vi.stubEnv('INSTAGRAM_ENABLED', 'false');
      expect((await send(post(Buffer.from('{}'), undefined))).status).toBe(404);
    });

    it('stores a batch with several accounts, comment and DM, and dedups a regrouped retry', async () => {
      const batch = {
        object: 'instagram',
        entry: [
          {id: 'A', time: 1, changes: [{field: 'comments', value: {id: 'c1', from: {id: '9'}, media: {id: 'm'}}}]},
          {id: 'B', time: 1, messaging: [{sender: {id: '9'}, recipient: {id: 'B'}, timestamp: 5, message: {mid: 'mid1', text: 'hi'}}]},
        ],
      };
      const raw = Buffer.from(JSON.stringify(batch));
      await send(post(raw, sign(raw)));
      expect(await count()).toBe(2);

      const regrouped = Buffer.from(JSON.stringify({object: 'instagram', entry: [batch.entry[1]]}));
      expect((await send(post(regrouped, sign(regrouped)))).status).toBe(200);
      expect(await count()).toBe(2);
    });

    it('does not leak anything into the logs', async () => {
      const spies = ['log', 'info', 'warn', 'error'].map(m => vi.spyOn(console, m as 'log').mockImplementation(() => {}));
      const raw = Buffer.from(JSON.stringify(comment('17841', 'c1')));
      await send(post(raw, sign(raw, 'bad')));
      for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(VERIFY);
    });
  });
});
