import {Prisma, SocialAccountStatus} from '@plunk/db';
import {INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION} from '@plunk/types';
import type {InstagramAutomationMode, SocialChannelDto, SocialChannelResult, SocialPlatform} from '@plunk/types';
import signale from 'signale';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {InstagramAdapter, InstagramAdapterError, INSTAGRAM_REQUIRED_SCOPES} from './InstagramAdapter.js';
import {
  disconnectInstagramAutomationAccount,
  hasUsableInstagramToken,
  setInstagramAutomationMode,
} from './InstagramAutomationOwnership.js';
import type {InstagramOAuthPayload} from './InstagramOAuthState.js';
import {toSocialChannelDto} from './SocialAdapter.js';
import {encryptSocialToken} from './socialTokenCrypto.js';

const PLATFORM: SocialPlatform = 'INSTAGRAM';

// Only the capability scopes are read from this adapter; no request is ever made with it.
const capabilityAdapter = new InstagramAdapter({appId: '0', appSecret: '', graphApiVersion: 'v0.0', redirectUri: ''});

function scopesOf(value: Prisma.JsonValue | null): string[] {
  return Array.isArray(value) ? value.filter((scope): scope is string => typeof scope === 'string') : [];
}

/** Only fixed adapter codes or the error class name: free-form messages (Prisma args, URLs) can carry credentials. */
function safeErrorLabel(error: unknown): string {
  if (error instanceof InstagramAdapterError) return error.code;
  return error instanceof Error ? error.name : 'unknown';
}

const includeAutomation = {automationChannel: true} as const;

function toDto(account: Prisma.SocialAccountGetPayload<{include: typeof includeAutomation}>): SocialChannelDto {
  const channel = account.automationChannel;
  const local =
    channel?.workspaceId === account.workspaceId && channel.platformUserId === account.platformUserId ? channel : null;
  const mode = local?.mode ?? 'OFF';
  return {
    ...toSocialChannelDto({...account, platform: PLATFORM, scopes: scopesOf(account.scopes)}, capabilityAdapter),
    automation: {
      mode,
      available: mode !== 'OFF' && hasUsableInstagramToken(account),
      draining: local !== null && mode === 'OFF',
      activatedAt: mode === 'OFF' ? null : (local?.activatedAt?.toISOString() ?? null),
    },
  };
}

export class SocialAccountService {
  /** All accounts of the Workspace, disconnected ones included. */
  static async list(workspaceId: string): Promise<SocialChannelDto[]> {
    const accounts = await prisma.socialAccount.findMany({
      where: {workspaceId, platform: PLATFORM},
      orderBy: [{position: 'asc'}, {createdAt: 'asc'}],
      include: includeAutomation,
    });
    return accounts.map(toDto);
  }

  /** Whether the account (local id) belongs to the Workspace. */
  static async exists(workspaceId: string, accountId: string): Promise<boolean> {
    return (await prisma.socialAccount.count({where: {id: accountId, workspaceId, platform: PLATFORM}})) > 0;
  }

  /**
   * Finish the Instagram OAuth flow. `connectedAt` marks when the account started receiving
   * webhooks for this Workspace, so it moves to now whenever the link is (re)established from a
   * non-connected state, and stays put when an already connected account is refreshed.
   */
  static async completeInstagram(
    config: InstagramConfig,
    payload: InstagramOAuthPayload,
    code: string,
  ): Promise<SocialChannelResult> {
    const adapter = new InstagramAdapter(config);
    let connection;
    try {
      connection = await adapter.completeConnection(code);
    } catch (error) {
      signale.warn('Instagram connection failed', safeErrorLabel(error));
      return 'error';
    }

    if (!INSTAGRAM_REQUIRED_SCOPES.every(scope => connection.scopes.includes(scope))) {
      return 'error';
    }

    if (payload.accountId) {
      const target = await prisma.socialAccount.findFirst({
        where: {id: payload.accountId, workspaceId: payload.workspaceId, platform: PLATFORM},
        select: {platformUserId: true},
      });
      if (!target || target.platformUserId !== connection.platformUserId) {
        return 'error';
      }
    }

    const now = new Date();
    const encrypted = encryptSocialToken(connection.accessToken, config.tokenEncryptionKey);
    const fields = {
      username: connection.username,
      displayName: connection.displayName,
      avatarUrl: connection.avatarUrl,
      accessToken: encrypted,
      refreshToken: null,
      tokenExpiresAt: connection.tokenExpiresAt,
      scopes: connection.scopes,
      meta: connection.meta,
      status: SocialAccountStatus.CONNECTED,
      errorMessage: null,
      disconnectedAt: null,
      lastVerifiedAt: now,
    };
    const where = {
      workspaceId_platform_platformUserId: {
        workspaceId: payload.workspaceId,
        platform: PLATFORM,
        platformUserId: connection.platformUserId,
      },
    };

    const save = async () => {
      const existing = await prisma.socialAccount.findUnique({where});
      return prisma.socialAccount.upsert({
        where,
        create: {
          workspaceId: payload.workspaceId,
          platform: PLATFORM,
          platformUserId: connection.platformUserId,
          ...fields,
          connectedAt: now,
        },
        update: {...fields, ...(existing?.status === SocialAccountStatus.CONNECTED ? {} : {connectedAt: now})},
      });
    };

    let account;
    try {
      try {
        account = await save();
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          account = await save();
        } else {
          throw error;
        }
      }
    } catch (error) {
      signale.error('Instagram account save failed', error instanceof Error ? error.name : 'unknown');
      return 'error';
    }

    try {
      await adapter.subscribeWebhooks(connection.platformUserId, connection.accessToken);
      await prisma.socialAccount.updateMany({
        where: {id: account.id, status: SocialAccountStatus.CONNECTED, accessToken: encrypted},
        data: {webhookSubscribed: true, webhookSubscriptionRevision: INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION},
      });
    } catch (error) {
      // Stays connected with the subscription pending; the maintenance job retries it.
      signale.warn('Instagram webhook subscription pending', safeErrorLabel(error));
    }

    return 'connected';
  }

  static async setAutomation(
    workspaceId: string,
    accountId: string,
    mode: InstagramAutomationMode,
  ): Promise<SocialChannelDto> {
    await setInstagramAutomationMode(workspaceId, accountId, mode);
    const account = await prisma.socialAccount.findFirst({
      where: {id: accountId, workspaceId, platform: PLATFORM},
      include: includeAutomation,
    });
    if (!account) throw new NotFound('Social channel');
    return toDto(account);
  }

  /** Idempotent local disconnect that preserves the shared Meta subscription. */
  static async disconnect(workspaceId: string, accountId: string): Promise<void> {
    await disconnectInstagramAutomationAccount(workspaceId, accountId);
  }
}
