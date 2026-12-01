import {createHmac} from 'node:crypto';

import {Server} from '@overnightjs/core';
import {json, raw, type NextFunction, type Request, type Response} from 'express';
import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {getPrismaClient} from '../../../../../test/helpers';
import {mountMetaWebhookParser, socialControllers} from '../../app/socialRouting.js';
import {HttpException} from '../../exceptions/index.js';
import {processSocialWebhookJob} from '../../jobs/social-webhook-processor.js';
import {Webhooks} from '../../controllers/Webhooks.js';
import {WhatsAppWebhooks} from '../../controllers/WhatsApp.js';
import {
  createSocialMaintenanceQueue,
  createSocialWebhookQueue,
  syncSocialSchedulers,
} from '../../services/social/SocialQueues.js';

const SECRET = 'facebook-app-secret';
const VERIFY = 'verify-token-123';

// Same order as app.ts: raw parser for Stripe/Meta first, then the global json().
class TestServer extends Server {
  constructor() {
    super();
    this.app.use('/webhooks/incoming/stripe', raw({type: 'application/json'}));
    mountMetaWebhookParser(this.app);
    this.app.use(json({limit: '50mb'}));
    this.addControllers([...socialControllers(), new Webhooks(), new WhatsAppWebhooks()]);
    this.app.use('*', () => {
      throw new HttpException(404, 'Unknown route');
    });
    this.app.use(
      (error: Error & {status?: number; statusCode?: number}, _req: Request, res: Response, _n: NextFunction) => {
        res.status(error.status ?? error.statusCode ?? 500).json({success: false, message: error.message});
      },
    );
  }
  get handler() {
    return this.app;
  }
}

const sign = (body: string | Buffer) => `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
const payload = (id: string) => ({
  object: 'instagram',
  entry: [
    {
      id: '17841',
      time: 1700000000,
      changes: [{field: 'comments', value: {id, text: 'olá', from: {id: '9'}, media: {id: 'm'}}}],
    },
  ],
});

describe('social routing (real parser order)', () => {
  const prisma = getPrismaClient();
  const app = new TestServer().handler;

  beforeEach(() => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    vi.stubEnv('INSTAGRAM_APP_ID', '123456');
    vi.stubEnv('INSTAGRAM_APP_SECRET', 'instagram-app-secret');
    vi.stubEnv('FACEBOOK_APP_SECRET', SECRET);
    vi.stubEnv('INSTAGRAM_WEBHOOK_VERIFY_TOKEN', VERIFY);
    vi.stubEnv('SOCIAL_TOKEN_ENCRYPTION_KEY', 'a'.repeat(64));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('hands the signature check the original bytes and stores the event', async () => {
    // Whitespace and a non-ASCII char: json() re-serialization would break this signature.
    const body = JSON.stringify(payload('c1'), null, 4);
    const res = await request(app)
      .post('/webhooks/incoming/meta')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', sign(body))
      .send(body);
    expect(res.status).toBe(200);
    expect(await prisma.webhookEvent.count({where: {kind: 'INGRESS'}})).toBe(1);
  });

  it('accepts any content type on the Meta route and still rejects bad signatures with 401', async () => {
    const body = JSON.stringify(payload('c2'));
    const ok = await request(app)
      .post('/webhooks/incoming/meta')
      .set('Content-Type', 'text/plain')
      .set('X-Hub-Signature-256', sign(body))
      .send(body);
    expect(ok.status).toBe(200);
    const bad = await request(app).post('/webhooks/incoming/meta').set('Content-Type', 'application/json').send(body);
    expect(bad.status).toBe(401);
  });

  it('serves GET (challenge) and POST on the same callback path', async () => {
    const get = await request(app)
      .get('/webhooks/incoming/meta')
      .query({'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '777'});
    expect(get.status).toBe(200);
    expect(get.text).toBe('777');
    expect(get.headers['content-type']).toMatch(/text\/plain/);
    expect((await request(app).post('/webhooks/incoming/meta').send('{}')).status).toBe(401);
  });

  it('answers 413 above the Meta body limit', async () => {
    const res = await request(app)
      .post('/webhooks/incoming/meta')
      .set('Content-Type', 'application/json')
      .send(Buffer.alloc(3 * 1024 * 1024 + 10, 'a'));
    expect(res.status).toBe(413);
  });

  it('keeps the existing Stripe, SES (SNS) and WhatsApp routes reachable', async () => {
    const stripe = await request(app).post('/webhooks/incoming/stripe').send('{}');
    expect(stripe.body.error).toBe('Billing is disabled');
    const sns = await request(app).post('/webhooks/sns').send({});
    expect(sns.body.message).not.toBe('Unknown route');
    const wa = await request(app).post('/webhooks/whatsapp/not-a-secret').send({});
    expect(wa.body.message).not.toBe('Unknown route');
  });

  it('keeps pending events in Postgres when Redis/queues are never involved', async () => {
    const body = JSON.stringify(payload('c3'));
    await request(app).post('/webhooks/incoming/meta').set('X-Hub-Signature-256', sign(body)).send(body);
    expect(await prisma.webhookEvent.count({where: {kind: 'INGRESS', status: 'PENDING'}})).toBe(1);
    // A worker that comes up later (after a Redis outage or restart) drains it from the table.
    await processSocialWebhookJob({name: 'drain'});
    expect(await prisma.webhookEvent.count({where: {kind: 'INGRESS', status: 'PENDING'}})).toBe(0);
  });
});

describe('social schedulers', () => {
  it('do not duplicate when two workers start, and disappear when Instagram is disabled', async () => {
    const a = {w: createSocialWebhookQueue(), m: createSocialMaintenanceQueue()};
    const b = {w: createSocialWebhookQueue(), m: createSocialMaintenanceQueue()};
    try {
      await syncSocialSchedulers(true, a.w, a.m);
      await syncSocialSchedulers(true, b.w, b.m);
      await syncSocialSchedulers(true, a.w, a.m);
      const webhook = await a.w.getJobSchedulers();
      const maintenance = await a.m.getJobSchedulers();
      expect(webhook.map(s => s.key).sort()).toEqual(['social-webhook-cleanup', 'social-webhook-drain']);
      expect(maintenance.map(s => s.key)).toEqual(['social-account-maintenance']);
      expect(webhook.find(s => s.key === 'social-webhook-drain')?.every).toBe(30_000);

      await syncSocialSchedulers(false, b.w, b.m);
      expect(await a.w.getJobSchedulers()).toHaveLength(0);
      expect(await a.m.getJobSchedulers()).toHaveLength(0);
    } finally {
      for (const q of [a.w, a.m, b.w, b.m]) {
        await q.obliterate({force: true}).catch(() => undefined);
        await q.close();
      }
    }
  });
});
