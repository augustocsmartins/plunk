import {randomBytes} from 'node:crypto';

import type {InstagramConnectionOffer, InstagramLoginMethod} from '@plunk/types';

import type {InstagramConfig} from '../../app/instagramConfig.js';
import {prisma} from '../../database/prisma.js';
import {redis} from '../../database/redis.js';
import {BadRequest, NotFound} from '../../exceptions/index.js';
import {instagramAdapterForAccount} from './InstagramAdapter.js';
import {InstagramConnectionError} from './InstagramFacebookOAuth.js';
import type {InstagramOAuthPayload} from './InstagramOAuthState.js';
import {SocialAccountService} from './SocialAccountService.js';
import type {SocialConnection} from './SocialAdapter.js';
import {decryptSocialToken, encryptSocialToken} from './socialTokenCrypto.js';

const TTL_SECONDS = 15 * 60;
const key = (ticket: string) => `social:oauth:instagram:selection:${ticket}`;
const ownerKey = (owner: {userId: string; workspaceId: string}) => `social:oauth:instagram:owner:${owner.workspaceId}:${owner.userId}`;
const consume = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;

type OfferOwner = Pick<InstagramOAuthPayload, 'userId' | 'workspaceId'>;
type Candidate = Omit<SocialConnection, 'tokenExpiresAt'> & {tokenExpiresAt: string | null};
type StoredOffer = {payload: InstagramOAuthPayload; method: InstagramLoginMethod; candidates: Candidate[]; expiresAt: number};

async function existingAccounts(workspaceId: string, candidates: Candidate[]) {
  return prisma.socialAccount.findMany({
    where: {workspaceId, platform: 'INSTAGRAM', platformUserId: {in: candidates.map(candidate => candidate.platformUserId)}},
    select: {id: true, platformUserId: true, status: true, metaLogin: true},
  });
}

async function load(ticket: string, owner: OfferOwner) {
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new NotFound('Instagram connection');
  const raw = await redis.get(key(ticket));
  if (!raw) throw new NotFound('Instagram connection');
  const offer = JSON.parse(raw) as StoredOffer;
  if (offer.payload.userId !== owner.userId || offer.payload.workspaceId !== owner.workspaceId) {
    throw new NotFound('Instagram connection');
  }
  return {raw, offer};
}

function offeredCandidates(offer: StoredOffer, existing: Awaited<ReturnType<typeof existingAccounts>>) {
  const byIdentity = new Map(existing.map(account => [account.platformUserId, account]));
  return offer.candidates.flatMap(candidate => {
    const existingAccount = byIdentity.get(candidate.platformUserId);
    if (offer.payload.accountId) {
      return (existingAccount?.id === offer.payload.accountId || (!existingAccount && offer.payload.legacyReconnect?.professionalId === candidate.platformUserId)) ? [{candidate, locked: false}] : [];
    }
    if (existingAccount && existingAccount.metaLogin !== offer.method) return [];
    return [{candidate, locked: existingAccount?.status === 'CONNECTED'}];
  });
}

export const InstagramConnectionSelection = {
  async issue(config: InstagramConfig, payload: InstagramOAuthPayload, method: InstagramLoginMethod, connections: SocialConnection[]) {
    const candidates = connections.map(connection => ({
      ...connection,
      accessToken: encryptSocialToken(connection.accessToken, config.tokenEncryptionKey),
      tokenExpiresAt: connection.tokenExpiresAt?.toISOString() ?? null,
    }));
    const offer = {payload, method, candidates, expiresAt: Date.now() + TTL_SECONDS * 1000};
    const eligible = offeredCandidates(offer, await existingAccounts(payload.workspaceId, candidates));
    if (!eligible.length) throw new InstagramConnectionError(payload.accountId ? (method === 'UNIFIED' ? 'page_not_found' : 'wrong_account') : 'all_connected');
    const ticket = randomBytes(32).toString('hex');
    await redis.set(key(ticket), JSON.stringify(offer), 'EX', TTL_SECONDS);
    // One open offer per admin and workspace: a newer login replaces whatever an abandoned one left.
    const previous = await redis.get(ownerKey(payload));
    if (previous && previous !== ticket) await redis.del(key(previous));
    await redis.set(ownerKey(payload), ticket, 'EX', TTL_SECONDS);
    return ticket;
  },

  /** Forgets the identities and tokens an abandoned connection offered, when its owner starts a new one. */
  async discard(owner: OfferOwner): Promise<void> {
    const previous = await redis.get(ownerKey(owner));
    if (previous) await redis.del(key(previous), ownerKey(owner));
  },

  async view(ticket: string, owner: OfferOwner): Promise<InstagramConnectionOffer> {
    const {offer} = await load(ticket, owner);
    const identities = offeredCandidates(offer, await existingAccounts(owner.workspaceId, offer.candidates));
    return {
      method: offer.method, accountId: offer.payload.accountId,
      identities: identities.map(({candidate: {platformUserId, username, displayName, avatarUrl}, locked}) => ({
        id: platformUserId, username, displayName, avatarUrl, locked,
      })),
    };
  },

  async finish(config: InstagramConfig, ticket: string, owner: OfferOwner, ids: string[]) {
    const {raw, offer} = await load(ticket, owner);
    const available = offeredCandidates(offer, await existingAccounts(owner.workspaceId, offer.candidates));
    const selectedIds = new Set(ids);
    const selected = available.filter(({candidate, locked}) => !locked && selectedIds.has(candidate.platformUserId));
    if (selectedIds.size !== ids.length || selectedIds.size !== new Set(selected.map(({candidate}) => candidate.platformUserId)).size) {
      throw new BadRequest('Invalid Instagram account selection');
    }

    const connections: SocialConnection[] = [];
    // Bound concurrent verification by the same round size as discovery.
    for (let offset = 0; offset < selected.length; offset += 20) {
      const round = await Promise.all(selected.slice(offset, offset + 20).map(async ({candidate}) => {
        const adapter = instagramAdapterForAccount(config, {metaLogin: offer.method, meta: candidate.meta});
        if (!adapter) throw new NotFound('Instagram integration');
        const accessToken = decryptSocialToken(candidate.accessToken, config.tokenEncryptionKey);
        if (offer.method === 'UNIFIED') {
          await adapter.verifyConnection(accessToken, {platformUserId: candidate.platformUserId});
        }
        return {...candidate, accessToken, tokenExpiresAt: candidate.tokenExpiresAt ? new Date(candidate.tokenExpiresAt) : null};
      }));
      connections.push(...round);
    }
    if (await redis.eval(consume, 1, key(ticket), raw) !== 1) throw new NotFound('Instagram connection');
    try {
      // Multiple Pages can point at one Instagram identity; the last Page wins,
      // as when the reference saves each offered identity in order.
      const byIdentity = new Map(connections.map(connection => [connection.platformUserId, connection]));
      await SocialAccountService.saveConnections(config, offer.payload, offer.method, [...byIdentity.values()]);
    } catch (error) {
      const remaining = offer.expiresAt - Date.now();
      if (remaining > 0) await redis.set(key(ticket), raw, 'PX', remaining, 'NX');
      throw error;
    }
  },
};
