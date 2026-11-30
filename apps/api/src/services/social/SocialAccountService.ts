import {Prisma, SocialAccountStatus} from '@plunk/db';
import {INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION} from '@plunk/types';
import type {InstagramAutomationMode, InstagramLoginMethod, SocialChannelDto, SocialChannelResult, SocialPlatform} from '@plunk/types';
import signale from 'signale';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {ConflictError, NotFound} from '../../exceptions/index.js';
import {InstagramAdapter, InstagramAdapterError, INSTAGRAM_REQUIRED_SCOPES, INSTAGRAM_REQUEST_TIMEOUT_MS, instagramAdapterForAccount} from './InstagramAdapter.js';
import {
  disconnectInstagramAutomationAccount,
  hasUsableInstagramToken,
  lockInstagramIdentity,
  setInstagramAutomationMode,
} from './InstagramAutomationOwnership.js';
import type {InstagramOAuthPayload} from './InstagramOAuthState.js';
import {toSocialChannelDto, type SocialConnection} from './SocialAdapter.js';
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
    metaLogin: account.metaLogin,
    ...(account.metaLogin === 'UNIFIED' && {capabilities: {
      refresh: false,
      webhooks: true,
      publish: scopesOf(account.scopes).includes('instagram_content_publish'),
      insights: scopesOf(account.scopes).includes('instagram_manage_insights'),
    }}),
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
    try {
      const connection = await this.discoverInstagram(config, code);
      await this.saveConnections(config, payload, 'INSTAGRAM', [connection]);
      return 'connected';
    } catch (error) {
      signale.warn('Instagram connection failed', safeErrorLabel(error));
      return 'error';
    }
  }

  static async discoverInstagram(config: InstagramConfig, code: string): Promise<SocialConnection> {
    const connection = await new InstagramAdapter(config).completeConnection(code);
    if (!INSTAGRAM_REQUIRED_SCOPES.every(scope => connection.scopes.includes(scope))) {
      throw new InstagramAdapterError('REQUEST_REJECTED');
    }
    return connection;
  }

  static async saveConnections(
    config: InstagramConfig,
    payload: InstagramOAuthPayload,
    method: InstagramLoginMethod,
    connections: SocialConnection[],
  ): Promise<void> {
    const prepared = [...connections].sort((a, b) => a.platformUserId.localeCompare(b.platformUserId)).map(connection => {
      const adapter = instagramAdapterForAccount(config, {metaLogin: method, meta: connection.meta});
      if (!adapter) throw new ConflictError('Instagram connection is unavailable');
      return {adapter, connection, encrypted: encryptSocialToken(connection.accessToken, config.tokenEncryptionKey)};
    });

    const saved = await prisma.$transaction(async tx => {
      const membership = await tx.membership.findUnique({
        where: {userId_workspaceId: {userId: payload.userId, workspaceId: payload.workspaceId}},
        select: {role: true},
      });
      if (membership?.role !== 'OWNER' && membership?.role !== 'ADMIN') {
        throw new NotFound('Instagram connection');
      }

      // Use the same lock order for overlapping selections and the locks used by automation sends.
      for (const {connection} of prepared) await lockInstagramIdentity(tx, connection.platformUserId);
      const now = new Date();
      const accounts = [];
      for (const {connection, encrypted, adapter} of prepared) {
        const {platformUserId, meta: {profileUnavailable, ...meta}} = connection;
        const where = {workspaceId_platform_platformUserId: {workspaceId: payload.workspaceId, platform: PLATFORM, platformUserId}};
        const existing = await tx.socialAccount.findUnique({where});
        if (payload.accountId && existing?.id !== payload.accountId) {
          throw new ConflictError('That is a different account. Authorize the one you are reconnecting.');
        }
        if (existing && !payload.accountId &&
            (existing.metaLogin !== method || (payload.method && existing.status === SocialAccountStatus.CONNECTED))) {
          throw new ConflictError('This account is already connected.');
        }
        const switching = existing && existing.metaLogin !== method;
        if (switching) {
          // Contacts and queued messages may carry IDs scoped to the previous app.
          const channel = await tx.instagramAutomationChannel.findUnique({where: {platformUserId}});
          if (channel?.socialAccountId === existing.id) {
            const inFlight = await tx.instagramSendOperation.findFirst({
              where: {
                socialAccountId: existing.id, status: 'RESERVED',
                reservedAt: {gt: new Date(now.getTime() - INSTAGRAM_REQUEST_TIMEOUT_MS)},
              },
              select: {id: true},
            });
            if (inFlight) throw new ConflictError('Waiting for outstanding sends…');
            await tx.instagramSendOperation.updateMany({
              where: {socialAccountId: existing.id, status: 'SCHEDULED'},
              data: {status: 'CANCELLED', reason: 'OWNERSHIP_RELEASED'},
            });
            await tx.instagramAutomationChannel.update({
              where: {id: channel.id},
              data: {epoch: {increment: 1}, ...(channel.mode !== 'OFF' && {activatedAt: now})},
            });
          }
        }

        const fields = {
          username: profileUnavailable ? existing?.username ?? null : connection.username,
          displayName: connection.displayName,
          avatarUrl: profileUnavailable ? existing?.avatarUrl ?? null : connection.avatarUrl,
          accessToken: encrypted,
          refreshToken: null,
          tokenExpiresAt: connection.tokenExpiresAt,
          scopes: connection.scopes,
          metaLogin: method,
          meta,
          status: SocialAccountStatus.CONNECTED,
          errorMessage: null,
          disconnectedAt: null,
          lastVerifiedAt: now,
        };
        const account = await tx.socialAccount.upsert({
          where,
          create: {workspaceId: payload.workspaceId, platform: PLATFORM, platformUserId, ...fields, connectedAt: now},
          update: {
            ...fields,
            ...(existing?.status === SocialAccountStatus.CONNECTED && !switching ? {} : {connectedAt: now}),
            ...(switching && {webhookSubscribed: false, webhookSubscriptionRevision: 0}),
          },
        });
        accounts.push({id: account.id, connection, encrypted, adapter});
      }
      return accounts;
    }, {timeout: 30_000});

    // Bound the requests on the finish path. Maintenance picks up remaining subscriptions.
    await Promise.all(saved.slice(0, 20).map(async ({id, connection, encrypted, adapter}) => {
      try {
        await adapter.subscribeWebhooks(connection.platformUserId, connection.accessToken);
        await prisma.socialAccount.updateMany({
          where: {id, status: SocialAccountStatus.CONNECTED, accessToken: encrypted},
          data: {webhookSubscribed: true, webhookSubscriptionRevision: INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION},
        });
      } catch (error) {
        signale.warn('Instagram webhook subscription pending', safeErrorLabel(error));
      }
    }));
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
