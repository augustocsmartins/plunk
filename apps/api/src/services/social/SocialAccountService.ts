import {Prisma, SocialAccountStatus} from '@plunk/db';
import {INSTAGRAM_WEBHOOK_SUBSCRIPTION_REVISION} from '@plunk/types';
import type {InstagramAutomationMode, InstagramLoginMethod, PostingDay, SocialChannelDto, SocialChannelResult, SocialPlatform} from '@plunk/types';
import signale from 'signale';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {ConflictError, NotFound} from '../../exceptions/index.js';
import {newChannelDefaults} from './ChannelDefaults.js';
import {deleteChannelPosts} from '../posts/DeletePost.js';
import {ChannelPermissions} from './ChannelPermissions.js';
import {InstagramAdapter, InstagramAdapterError, INSTAGRAM_REQUIRED_SCOPES, INSTAGRAM_REQUEST_TIMEOUT_MS, instagramAdapterForAccount} from './InstagramAdapter.js';
import {
  disconnectInstagramAutomationAccount,
  hasUsableInstagramToken,
  lockInstagramIdentity,
  setInstagramAutomationMode,
} from './InstagramAutomationOwnership.js';
import type {InstagramOAuthPayload} from './InstagramOAuthState.js';
import {THREADS_INSIGHTS_SCOPE, THREADS_PUBLISH_SCOPE} from './ThreadsAdapter.js';
import {TIKTOK_INSIGHTS_SCOPE, TIKTOK_PUBLISH_SCOPE} from './TikTokAdapter.js';
import {PinterestBoards} from './PinterestBoards.js';
import {PINTEREST_FEATURE_SCOPES, PINTEREST_PUBLISH_SCOPE} from './PinterestAdapter.js';
import {YOUTUBE_SCOPE} from './YouTubeAdapter.js';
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

function baseDto(account: Prisma.SocialAccountGetPayload<{include: typeof includeAutomation}>): Omit<SocialChannelDto, 'timezone' | 'postingGoal' | 'postingSchedule' | 'position' | 'missingPermissions'> {
  if (account.platform === 'FACEBOOK') {
    return {
      id: account.id, platform: 'FACEBOOK', platformUserId: account.platformUserId,
      username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl,
      status: account.status, connectedAt: account.connectedAt?.toISOString() ?? null,
      tokenExpiresAt: account.tokenExpiresAt?.toISOString() ?? null, lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      webhookSubscribed: false,
      capabilities: {refresh: false, webhooks: false, publish: scopesOf(account.scopes).includes('pages_manage_posts'), insights: false},
      automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    };
  }
  if (account.platform === 'THREADS') {
    const scopes = scopesOf(account.scopes);
    return {
      id: account.id, platform: 'THREADS', platformUserId: account.platformUserId,
      username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl,
      status: account.status, connectedAt: account.connectedAt?.toISOString() ?? null,
      tokenExpiresAt: account.tokenExpiresAt?.toISOString() ?? null, lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      webhookSubscribed: false,
      capabilities: {refresh: true, webhooks: false, publish: scopes.includes(THREADS_PUBLISH_SCOPE), insights: scopes.includes(THREADS_INSIGHTS_SCOPE)},
      automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    };
  }
  if (account.platform === 'TIKTOK') {
    const scopes = scopesOf(account.scopes);
    return {
      id: account.id, platform: 'TIKTOK', platformUserId: account.platformUserId,
      username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl,
      status: account.status, connectedAt: account.connectedAt?.toISOString() ?? null,
      tokenExpiresAt: account.tokenExpiresAt?.toISOString() ?? null, lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      webhookSubscribed: false,
      capabilities: {refresh: true, webhooks: false, publish: scopes.includes(TIKTOK_PUBLISH_SCOPE), insights: scopes.includes(TIKTOK_INSIGHTS_SCOPE)},
      automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    };
  }
  if (account.platform === 'YOUTUBE') {
    const scopes = scopesOf(account.scopes);
    return {
      id: account.id, platform: 'YOUTUBE', platformUserId: account.platformUserId,
      username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl,
      status: account.status, connectedAt: account.connectedAt?.toISOString() ?? null,
      tokenExpiresAt: account.tokenExpiresAt?.toISOString() ?? null, lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      webhookSubscribed: false,
      capabilities: {
        refresh: true, webhooks: false,
        publish: YOUTUBE_SCOPE.UPLOAD.some(scope => scopes.includes(scope)), insights: YOUTUBE_SCOPE.READ.some(scope => scopes.includes(scope)),
      },
      automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    };
  }
  if (account.platform === 'PINTEREST') {
    const scopes = scopesOf(account.scopes);
    return {
      id: account.id, platform: 'PINTEREST', platformUserId: account.platformUserId,
      username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl,
      status: account.status, connectedAt: account.connectedAt?.toISOString() ?? null,
      tokenExpiresAt: account.tokenExpiresAt?.toISOString() ?? null, lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      webhookSubscribed: false,
      capabilities: {
        refresh: true, webhooks: false,
        publish: scopes.includes(PINTEREST_PUBLISH_SCOPE), insights: PINTEREST_FEATURE_SCOPES.post_insights.every(scope => scopes.includes(scope)),
      },
      automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    };
  }
  if (account.platform === 'TELEGRAM') {
    return {
      id: account.id, platform: 'TELEGRAM', platformUserId: account.platformUserId,
      username: account.username, displayName: account.displayName, avatarUrl: account.avatarUrl,
      status: account.status, connectedAt: account.connectedAt?.toISOString() ?? null,
      tokenExpiresAt: null, lastVerifiedAt: account.lastVerifiedAt?.toISOString() ?? null,
      webhookSubscribed: false,
      // The bot is admin of the chat: there is no token to renew and no per-channel scope to lack.
      capabilities: {refresh: false, webhooks: false, publish: true, insights: false},
      automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    };
  }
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

type AccountRow = Prisma.SocialAccountGetPayload<{include: typeof includeAutomation}>;

/** The channel as the dashboard sees it: identity and health, the posting settings and what its grant lacks. */
export function toDto(account: AccountRow): SocialChannelDto {
  return {
    ...baseDto(account),
    timezone: account.timezone,
    postingGoal: account.postingGoal,
    postingSchedule: Array.isArray(account.postingSchedule) ? (account.postingSchedule as unknown as PostingDay[]) : null,
    position: account.position,
    missingPermissions: ChannelPermissions.missing(account),
  };
}

export class SocialAccountService {
  /** All accounts of the Workspace, disconnected ones included. */
  static async list(workspaceId: string): Promise<SocialChannelDto[]> {
    const accounts = await prisma.socialAccount.findMany({
      where: {workspaceId, platform: {in: [PLATFORM, 'FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM']}},
      orderBy: [{position: 'asc'}, {createdAt: 'asc'}, {id: 'asc'}],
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
      for (const identity of [...new Set([...prepared.map(({connection}) => connection.platformUserId), ...(payload.legacyReconnect ? [payload.legacyReconnect.previousId] : [])])].sort()) await lockInstagramIdentity(tx, identity);
      const now = new Date();
      const accounts = [];
      for (const {connection, encrypted, adapter} of prepared) {
        const {platformUserId, meta: {profileUnavailable, ...meta}} = connection;
        const where = {workspaceId_platform_platformUserId: {workspaceId: payload.workspaceId, platform: PLATFORM, platformUserId}};
        let existing = await tx.socialAccount.findUnique({where});
        const legacy = payload.legacyReconnect;
        if (!existing && payload.accountId && legacy?.professionalId === platformUserId) {
          const target = await tx.socialAccount.findFirst({where: {id: payload.accountId, workspaceId: payload.workspaceId, platform: PLATFORM, platformUserId: legacy.previousId, accessToken: legacy.accessToken, metaLogin: 'INSTAGRAM'}});
          // Do not migrate an identity that still owns automation state.
          if (target && !(await tx.instagramAutomationChannel.findFirst({where: {socialAccountId: target.id}}))) {
            existing = await tx.socialAccount.update({where: {id: target.id}, data: {platformUserId}});
          }
        }
        if (payload.accountId && existing?.id !== payload.accountId) {
          throw new ConflictError('That is a different account. Authorize the one you are reconnecting.');
        }
        if (existing && !payload.accountId &&
            (existing.metaLogin !== method || (payload.method && existing.status === SocialAccountStatus.CONNECTED))) {
          throw new ConflictError('This account is already connected.');
        }
        const switching = existing && existing.metaLogin !== method;
        if (switching && existing) {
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
        const fresh = existing ? {} : await newChannelDefaults(tx, payload.workspaceId, PLATFORM);
        const account = await tx.socialAccount.upsert({
          where,
          create: {workspaceId: payload.workspaceId, platform: PLATFORM, platformUserId, ...fields, ...fresh, connectedAt: now},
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
    const page = await prisma.socialAccount.findFirst({where: {id: accountId, workspaceId, platform: {in: ['FACEBOOK', 'THREADS', 'TIKTOK', 'YOUTUBE', 'PINTEREST', 'TELEGRAM']}}});
    if (page) {
      // Posts go first, under the channel queue lock: a busy queue fails the disconnect before anything changes, and a
      // failure half way leaves the channel connected so the retry finishes the job (the deletion is idempotent).
      await deleteChannelPosts(page.id);
      await prisma.socialAccount.updateMany({where: {id: accountId, workspaceId, platform: page.platform}, data: {
        status: 'DISCONNECTED', accessToken: null, refreshToken: null, tokenExpiresAt: null,
        webhookSubscribed: false, errorMessage: null, disconnectedAt: new Date(),
      }});
      if (page.platform === 'PINTEREST') await PinterestBoards.forget(page.id);
      return;
    }
    const instagram = await prisma.socialAccount.findFirst({where: {id: accountId, workspaceId}, select: {id: true}});
    if (instagram) await deleteChannelPosts(instagram.id);
    await disconnectInstagramAutomationAccount(workspaceId, accountId);
  }
}
