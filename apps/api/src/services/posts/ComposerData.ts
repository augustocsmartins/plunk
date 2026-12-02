import {createHash} from 'node:crypto';

import {altTextMaxLength, CONTENT_TYPES, contentTypeNetwork, isContentTypeEnabled, maxContentLength, maxHashtags, NETWORKS_ENABLED, type SocialNetwork} from '@plunk/shared';
import type {ComposerBundle, ComposerDataDto, ComposerTakenSlotsDto, PostCardLabel} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import {holdingSlotWhere} from './PostScopes.js';
import {hasPostingSchedule, readSchedule} from './ReflowQueue.js';

/** The widest window the schedule picker asks for: one day in any zone (`ListComposerTakenSlotsRequest::MAX_RANGE_HOURS`). */
export const MAX_TAKEN_SLOTS_HOURS = 48;
/** The slots one window can hold; a channel posts a handful a day, so this is a ceiling, not a page. */
const TAKEN_SLOTS_LIMIT = 500;

const ACCOUNT_SELECT = {id: true, platform: true, timezone: true, postingSchedule: true, metaLogin: true, scopes: true} as const;
/** The networks whose settings read live data of the channel (TikTok creator info, Pinterest boards): `waitsForLiveData` in TryPost's `ComposerNetworkSettings.vue`. */
export const NETWORKS_WITH_LIVE_DATA: readonly SocialNetwork[] = ['TIKTOK', 'PINTEREST'];

const connected = (workspaceId: string) => ({workspaceId, status: {not: 'DISCONNECTED' as const}});

/**
 * Changes whenever a channel, signature or label of the workspace is created, updated or deleted: three aggregates over their
 * `[workspaceId]` indexes and the channels themselves, a handful per workspace (`ComposerResource::fingerprint`; deleted rows count too, so a
 * deletion moves the key).
 */
export async function composerKey(workspaceId: string): Promise<string> {
  const [accounts, signatures, labels] = await Promise.all([
    prisma.socialAccount.findMany({where: connected(workspaceId), select: {...ACCOUNT_SELECT, updatedAt: true}}),
    prisma.workspaceSignature.aggregate({where: {workspaceId}, _count: {_all: true}, _max: {updatedAt: true}}),
    prisma.workspaceLabel.aggregate({where: {workspaceId}, _count: {_all: true}, _max: {updatedAt: true}}),
  ]);
  const newest = accounts.reduce<Date | null>((latest, account) => (latest === null || account.updatedAt > latest ? account.updatedAt : latest), null);
  // The permissions a channel lacks depend on what the install asks for, so a change of configured scopes moves the key too.
  const permissions = accounts.map(account => [account.id, Object.keys(ChannelPermissions.missing(account)).sort()]);
  const fingerprint = JSON.stringify([accounts.length, newest, permissions, signatures._count._all, signatures._max.updatedAt, labels._count._all, labels._max.updatedAt]);
  return `composer:${workspaceId}:${createHash('sha1').update(fingerprint).digest('hex').slice(0, 16)}`;
}

/** The workspace data every composer open needs (`ComposerResource::make`): per channel its zone, posting times and limits; signatures; labels. */
export async function composerBundle(workspaceId: string): Promise<ComposerBundle> {
  const [accounts, signatures, labels] = await Promise.all([
    prisma.socialAccount.findMany({where: connected(workspaceId), select: ACCOUNT_SELECT, orderBy: [{position: 'asc'}, {createdAt: 'asc'}, {id: 'asc'}]}),
    prisma.workspaceSignature.findMany({where: {workspaceId, deletedAt: null}, orderBy: [{createdAt: 'asc'}, {id: 'asc'}], select: {id: true, name: true, content: true}}),
    prisma.workspaceLabel.findMany({where: {workspaceId, deletedAt: null}, orderBy: [{name: 'asc'}, {id: 'asc'}], select: {id: true, name: true, color: true}}),
  ]);
  return {
    accounts: Object.fromEntries(
      accounts.map(account => {
        const network = account.platform as SocialNetwork;
        return [
          account.id,
          {
            timezone: account.timezone,
            postingSchedule: Array.isArray(account.postingSchedule) ? account.postingSchedule : null,
            hasPostingSchedule: hasPostingSchedule({schedule: readSchedule(account.postingSchedule)}),
            live: NETWORKS_ENABLED[network],
            waitsForLiveData: NETWORKS_WITH_LIVE_DATA.includes(network),
            platformConfig: {
              platform: account.platform as SocialNetwork,
              contentTypes: CONTENT_TYPES.filter(type => contentTypeNetwork(type) === network && isContentTypeEnabled(type)),
              maxContentLength: maxContentLength(network),
              maxHashtags: maxHashtags(network),
              altTextMaxLength: altTextMaxLength(network),
              missingPermissions: ChannelPermissions.missing(account),
            },
          },
        ];
      }),
    ),
    signatures,
    labels: labels satisfies PostCardLabel[],
  };
}

/** `GET composer`: the bundle, left out when the client already holds the one this key names (`ComposerLiveDataController`). */
export async function composerData(workspaceId: string, clientKey: string | null): Promise<ComposerDataDto> {
  const key = await composerKey(workspaceId);
  return {composerKey: key, composer: clientKey === key ? null : await composerBundle(workspaceId)};
}

/**
 * The instants already held on one channel from `from` (never earlier than now) and before `to`, as UTC strings, oldest first without
 * repeats (`ListTakenSlots`). A scheduled post and a queue request waiting for approval both hold their slot.
 */
export async function listTakenSlots(workspaceId: string, channelId: string, from: Date, to: Date, now: Date = new Date()): Promise<ComposerTakenSlotsDto> {
  const channel = await prisma.socialAccount.findFirst({where: {id: channelId, workspaceId}, select: {id: true}});
  if (!channel) throw new NotFound('Social channel');
  const posts = await prisma.post.findMany({
    where: {socialAccountId: channelId, AND: [holdingSlotWhere()], scheduledAt: {gte: new Date(Math.max(from.getTime(), now.getTime())), lt: to}},
    select: {scheduledAt: true},
    orderBy: {scheduledAt: 'asc'},
    take: TAKEN_SLOTS_LIMIT,
  });
  return {takenSlots: [...new Set(posts.map(post => post.scheduledAt!.toISOString()))]};
}
