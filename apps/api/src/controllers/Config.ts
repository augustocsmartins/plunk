import {Controller, Get} from '@overnightjs/core';
import type {Request, Response} from 'express';

import {
  API_URI,
  AWS_SES_REGION,
  DASHBOARD_URI,
  GITHUB_OAUTH_ENABLED,
  GOOGLE_OAUTH_ENABLED,
  LANDING_URI,
  MAIL_FROM_SUBDOMAIN,
  NODE_ENV,
  S3_ENABLED,
  SHOW_SPONSOR,
  SMTP_DOMAIN,
  SMTP_ENABLED,
  SMTP_PORT_SECURE,
  SMTP_PORT_SUBMISSION,
  STRIPE_ENABLED,
  TRACKING_TOGGLE_ENABLED,
  WHATSAPP_ENABLED,
  WIKI_URI,
} from '../app/constants.js';
import {instagramLoginMethods, loadInstagramConfig} from '../app/instagramConfig.js';
import {isAiEnabled} from '../services/ai/AiService.js';
import {loadMediaTransformConfig} from '../services/media/MediaTransforms.js';
import {facebookConfig} from '../services/social/FacebookConnection.js';
import {threadsConfig} from '../services/social/ThreadsConnection.js';
import {tiktokConfig} from '../services/social/TikTokConnection.js';
import {heicEnabled} from '../services/media/MediaUploads.js';
import {pinterestConfig} from '../services/social/PinterestConnection.js';
import {telegramConfig} from '../services/social/TelegramConnection.js';
import {youtubeConfig} from '../services/social/YouTubeConnection.js';
import {UserService} from '../services/UserService.js';

@Controller('config')
export class Config {
  /**
   * GET /config
   * Expose a unified view of instance capabilities and feature flags for frontends.
   */
  @Get('')
  public async getConfig(req: Request, res: Response) {
    const signupsDisabled = !(await UserService.signupsAllowed());

    return res.status(200).json({
      environment: NODE_ENV,
      urls: {
        api: API_URI,
        dashboard: DASHBOARD_URI,
        landing: LANDING_URI,
        wiki: WIKI_URI || null,
      },
      features: {
        billing: {
          enabled: STRIPE_ENABLED,
        },
        storage: {
          s3Enabled: S3_ENABLED,
          // Origin that answers Cloudflare Images URLs (`/cdn-cgi/image/...`); lets the composer preview HEIC photos and resized images.
          mediaTransformBaseUrl: loadMediaTransformConfig().transformBaseUrl,
          // HEIC/HEIF uploads are accepted while that transformation exists: Cloudflare turns them into JPEG, the server never does.
          heic: heicEnabled(),
        },
        authProviders: {
          github: GITHUB_OAUTH_ENABLED,
          google: GOOGLE_OAUTH_ENABLED,
        },
        signup: {
          signupsDisabled,
        },
        email: {
          trackingToggleEnabled: TRACKING_TOGGLE_ENABLED,
        },
        sponsor: {
          enabled: SHOW_SPONSOR,
        },
        whatsapp: {
          enabled: WHATSAPP_ENABLED,
        },
        socialChannels: {
          enabled: loadInstagramConfig() !== null || facebookConfig() !== null || threadsConfig() !== null || tiktokConfig() !== null || youtubeConfig() !== null || pinterestConfig() !== null || telegramConfig() !== null,
          facebookEnabled: process.env.FACEBOOK_ENABLED !== 'false',
          threadsEnabled: process.env.THREADS_ENABLED !== 'false',
          tiktokEnabled: process.env.TIKTOK_ENABLED !== 'false',
          youtubeEnabled: process.env.YOUTUBE_ENABLED !== 'false',
          pinterestEnabled: process.env.PINTEREST_ENABLED !== 'false',
          telegramEnabled: process.env.TELEGRAM_ENABLED !== 'false',
          instagramMethods: instagramLoginMethods(),
        },
        ai: {
          enabled: isAiEnabled(),
        },
        smtp: {
          enabled: SMTP_ENABLED,
          domain: SMTP_ENABLED ? SMTP_DOMAIN : null,
          ports: SMTP_ENABLED
            ? {
                secure: SMTP_PORT_SECURE,
                submission: SMTP_PORT_SUBMISSION,
              }
            : null,
        },
      },
      aws: {
        sesRegion: AWS_SES_REGION,
        mailFromSubdomain: MAIL_FROM_SUBDOMAIN,
      },
    });
  }
}
