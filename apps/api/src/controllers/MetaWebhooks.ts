import {Controller, Get, Post} from '@overnightjs/core';
import {raw} from 'express';
import type {Request, Response} from 'express';
import signale from 'signale';

import {loadInstagramConfig} from '../app/instagramConfig.js';
import {InstagramWebhookService} from '../services/social/InstagramWebhookService.js';

/** Path Express must mount {@link metaWebhookRawParser} on, before the global json(). */
export const META_WEBHOOK_PATH = '/webhooks/incoming/meta';
export const META_WEBHOOK_MAX_BODY_BYTES = 3 * 1024 * 1024;

/** Raw `Buffer` parser for the Meta route (any content type), so the signature covers the original bytes. */
export const metaWebhookRawParser = raw({type: () => true, limit: META_WEBHOOK_MAX_BODY_BYTES});

/**
 * Meta (Instagram) webhook receiver. GET answers the subscription handshake; POST verifies the
 * signature over the raw bytes, stores one INGRESS row per event and returns 200 without waiting
 * for any queue. Nothing from the request (query, body, signature) is logged.
 */
@Controller('webhooks/incoming/meta')
export class MetaWebhooks {
  @Get('')
  public verify(req: Request, res: Response) {
    const config = loadInstagramConfig();
    if (!config) {
      return res.status(404).json({success: false, error: 'Instagram is disabled'});
    }
    const challenge = InstagramWebhookService.verifyChallenge(req.query, config.webhookVerifyToken);
    if (challenge === null) {
      return res.status(403).json({success: false, error: 'Verification failed'});
    }
    return res.status(200).type('text/plain').send(challenge);
  }

  @Post('')
  public async receive(req: Request, res: Response) {
    const config = loadInstagramConfig();
    if (!config) {
      return res.status(404).json({success: false, error: 'Instagram is disabled'});
    }

    const body: unknown = req.body;
    if (!Buffer.isBuffer(body)) {
      return res.status(400).json({success: false, error: 'Invalid body'});
    }
    if (body.length > META_WEBHOOK_MAX_BODY_BYTES) {
      return res.status(413).json({success: false, error: 'Payload too large'});
    }

    const signature = req.headers['x-hub-signature-256'];
    const header = Array.isArray(signature) ? undefined : signature;
    const directSignature = !!config.appSecret && InstagramWebhookService.verifySignature(body, header, [config.appSecret]);
    const facebookSignature = !!config.facebookAppSecret &&
      InstagramWebhookService.verifySignature(body, header, [config.facebookAppSecret]);
    if (!directSignature && !facebookSignature) {
      return res.status(401).json({success: false, error: 'Invalid signature'});
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      return res.status(400).json({success: false, error: 'Invalid JSON'});
    }

    try {
      // Meta can sign notifications from both logins with the Basic secret of the same app.
      // An Instagram-product signature can still identify a callback from the direct integration.
      const method = config.facebook && directSignature && !facebookSignature ? 'INSTAGRAM' : undefined;
      await InstagramWebhookService.ingest(payload, method);
    } catch {
      signale.error('[META-WEBHOOK] Failed to store events');
      return res.status(503).json({success: false, error: 'Temporarily unavailable'});
    }
    return res.status(200).json({success: true});
  }
}
