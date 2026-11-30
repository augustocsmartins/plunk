import {randomUUID} from 'node:crypto';

import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {INSTAGRAM_REQUEST_TIMEOUT_MS} from '../InstagramAdapter.js';
import {getInstagramAutomationOwner, setInstagramAutomationMode} from '../InstagramAutomationOwnership.js';
import {SocialAccountService} from '../SocialAccountService.js';

const prisma = getPrismaClient();

async function createAccount(platformUserId = randomUUID(), tokenExpiresAt = new Date(Date.now() + 60_000)) {
  const {workspace} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({
    data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId, accessToken: 'enc', tokenExpiresAt},
  });
  return {platformUserId, workspaceId: workspace.id, socialAccountId: account.id};
}

type Scope = Awaited<ReturnType<typeof createAccount>>;
const mode = (scope: Scope, setting: 'ACTIVE' | 'OFF' | 'SHADOW') =>
  setInstagramAutomationMode(scope.workspaceId, scope.socialAccountId, setting);
const current = (scope: Scope, purpose: Parameters<typeof getInstagramAutomationOwner>[2], ownerEpoch?: number) =>
  prisma.$transaction(tx => getInstagramAutomationOwner(tx, {...scope, ownerEpoch}, purpose));
const channel = ({platformUserId}: Scope) => prisma.instagramAutomationChannel.findUniqueOrThrow({where: {platformUserId}});

describe('Instagram automation ownership', () => {
  it('elects only one of two Workspaces in a concurrent activation', async () => {
    const a = await createAccount();
    const b = await createAccount(a.platformUserId);
    const results = await Promise.allSettled([mode(a, 'ACTIVE'), mode(b, 'ACTIVE')]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({reason: {code: 409}});
    const owner = await channel(a);
    const winner = owner.workspaceId === a.workspaceId ? a : b;
    const loser = winner === a ? b : a;
    expect(await current(winner, 'inbox')).toMatchObject({channel: {epoch: owner.epoch}});
    expect(await current(loser, 'inbox')).toBeNull();
  });

  it('permits matching in SHADOW, blocks sends and inbox, and fences jobs and delayed events on reactivation', async () => {
    const a = await createAccount();
    await mode(a, 'SHADOW');
    const previous = await channel(a);
    expect(await current(a, 'match')).toMatchObject({channel: {mode: 'SHADOW'}});
    expect(await current(a, 'send', previous.epoch)).toBeNull();
    expect(await current(a, 'inbox')).toBeNull();

    await mode(a, 'OFF');
    await mode(a, 'ACTIVE');
    const active = await channel(a);
    await mode(a, 'ACTIVE');
    expect(await channel(a)).toMatchObject({epoch: active.epoch, activatedAt: active.activatedAt});
    expect(active.epoch).toBeGreaterThan(previous.epoch);
    expect(await current(a, 'resume', previous.epoch)).toBeNull();
    expect(await current(a, 'send', previous.epoch)).toBeNull();
    expect(await current(a, 'send')).toBeNull();
    expect(await current(a, 'send', active.epoch)).toMatchObject({channel: {epoch: active.epoch}});
    expect(await prisma.$transaction(tx =>
      getInstagramAutomationOwner(tx, {...a, occurredAt: new Date(active.activatedAt!.getTime() - 1)}, 'match'),
    )).toBeNull();
  });

  it('blocks an expired token even while the account row still says CONNECTED', async () => {
    const a = await createAccount(undefined, new Date(Date.now() - 60_000));
    await expect(mode(a, 'ACTIVE')).rejects.toMatchObject({code: 409});
    await prisma.socialAccount.update({where: {id: a.socialAccountId}, data: {tokenExpiresAt: new Date(Date.now() + 60_000)}});
    await mode(a, 'ACTIVE');
    const previous = await channel(a);
    await prisma.socialAccount.update({where: {id: a.socialAccountId}, data: {tokenExpiresAt: new Date(0)}});
    expect(await current(a, 'send', previous.epoch)).toBeNull();
    expect(await current(a, 'inbox')).toBeNull();
    expect(await current(a, 'match')).toBeNull();
  });

  it('disconnects the owner, invalidates its epoch and releases it for another Workspace', async () => {
    const a = await createAccount();
    const b = await createAccount(a.platformUserId);
    await mode(a, 'ACTIVE');
    const previous = await channel(a);

    await SocialAccountService.disconnect(a.workspaceId, a.socialAccountId);
    await expect(mode(a, 'ACTIVE')).rejects.toMatchObject({code: 409});
    expect(await current(a, 'send', previous.epoch)).toBeNull();
    expect(await channel(a)).toMatchObject({mode: 'OFF', socialAccountId: null, workspaceId: null});
    await mode(b, 'ACTIVE');
    expect((await channel(b)).epoch).toBeGreaterThan(previous.epoch);
  });

  it('blocks new sends and the competing Workspace until a reservation has settled', async () => {
    const a = await createAccount();
    const b = await createAccount(a.platformUserId);
    await mode(a, 'ACTIVE');
    const active = await channel(a);
    const operation = await prisma.instagramSendOperation.create({
      data: {...a, idempotencyKey: randomUUID(), kind: 'DM', status: 'RESERVED', reservedAt: new Date()},
    });

    const deactivation = mode(a, 'OFF');
    try {
      await expect.poll(async () => (await channel(a)).mode).toBe('OFF');
      expect(await current(a, 'send', active.epoch)).toBeNull();
      await expect(mode(b, 'ACTIVE')).rejects.toMatchObject({code: 409});
      expect(await channel(a)).toMatchObject({workspaceId: a.workspaceId, epoch: active.epoch});
    } finally {
      await prisma.instagramSendOperation.update({where: {id: operation.id}, data: {status: 'SENT'}});
      await deactivation;
    }
    await mode(b, 'ACTIVE');
    expect(await channel(b)).toMatchObject({mode: 'ACTIVE', workspaceId: b.workspaceId});
  });

  it('marks reservations past the client deadline uncertain and retires scheduled operations', async () => {
    const a = await createAccount();
    await mode(a, 'ACTIVE');
    const operation = await prisma.instagramSendOperation.create({
      data: {
        ...a,
        idempotencyKey: randomUUID(),
        kind: 'PRIVATE_REPLY',
        status: 'RESERVED',
        reservedAt: new Date(Date.now() - INSTAGRAM_REQUEST_TIMEOUT_MS - 100),
      },
    });
    const scheduled = await prisma.instagramSendOperation.create({
      data: {...a, idempotencyKey: randomUUID(), kind: 'DM'},
    });
    await mode(a, 'OFF');
    expect(await prisma.instagramSendOperation.findUniqueOrThrow({where: {id: operation.id}})).toMatchObject({
      status: 'UNCERTAIN',
      reason: 'OWNERSHIP_DRAIN_TIMEOUT',
    });
    expect(await prisma.instagramSendOperation.findUniqueOrThrow({where: {id: scheduled.id}})).toMatchObject({
      status: 'CANCELLED',
    });
  });

  it('recovers an interrupted drain when a new election is requested', async () => {
    const a = await createAccount();
    const b = await createAccount(a.platformUserId);
    await mode(a, 'ACTIVE');
    const previous = await channel(a);
    await prisma.instagramAutomationChannel.update({where: {id: previous.id}, data: {mode: 'OFF'}});
    await mode(b, 'ACTIVE');
    expect(await channel(b)).toMatchObject({socialAccountId: b.socialAccountId});
  });
});
