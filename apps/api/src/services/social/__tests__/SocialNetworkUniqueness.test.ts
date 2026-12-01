import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';

const prisma = getPrismaClient();

async function workspace() {
  return (await factories.createUserWithWorkspace()).workspace;
}

const account = (workspaceId: string, platform: string, platformUserId: string, extra: Record<string, unknown> = {}) =>
  prisma.socialAccount.create({data: {workspaceId, platform, platformUserId, accessToken: 'enc', ...extra}});

describe('one card per network identity', () => {
  it('allows a second account of the same network', async () => {
    const {id} = await workspace();
    await account(id, 'INSTAGRAM', 'ig-a');
    const second = await account(id, 'INSTAGRAM', 'ig-b');
    expect(second.id).toBeTruthy();
    expect(await prisma.socialAccount.count({where: {workspaceId: id}})).toBe(2);
  });

  it('allows both variants of a network side by side', async () => {
    const {id} = await workspace();
    await account(id, 'INSTAGRAM', 'ig-login', {metaLogin: 'INSTAGRAM'});
    const unified = await account(id, 'INSTAGRAM', 'ig-via-facebook', {metaLogin: 'UNIFIED'});
    expect(unified.metaLogin).toBe('UNIFIED');
    expect(await prisma.socialAccount.count({where: {workspaceId: id}})).toBe(2);
  });

  it('allows different networks in the same workspace, even with the same identity id', async () => {
    const {id} = await workspace();
    await account(id, 'INSTAGRAM', 'same-id');
    await expect(account(id, 'THREADS', 'same-id')).resolves.toBeDefined();
    await expect(account(id, 'TELEGRAM', 'same-id')).resolves.toBeDefined();
  });

  it('allows the same network in different workspaces', async () => {
    const [a, b] = [await workspace(), await workspace()];
    await account(a.id, 'INSTAGRAM', 'ig-a');
    await expect(account(b.id, 'INSTAGRAM', 'ig-a')).resolves.toBeDefined();
  });

  it('reconnecting the same account via upsert is allowed and keeps one card', async () => {
    const {id} = await workspace();
    const where = {workspaceId_platform_platformUserId: {workspaceId: id, platform: 'INSTAGRAM', platformUserId: 'ig-a'}};
    await account(id, 'INSTAGRAM', 'ig-a', {username: 'old', position: 3});
    await prisma.socialAccount.upsert({
      where,
      create: {workspaceId: id, platform: 'INSTAGRAM', platformUserId: 'ig-a'},
      update: {username: 'new', status: 'CONNECTED'},
    });
    const rows = await prisma.socialAccount.findMany({where: {workspaceId: id}});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({username: 'new', position: 3});
  });

  it('the same workspace platform identity cannot be stored twice', async () => {
    const {id} = await workspace();
    await account(id, 'INSTAGRAM', 'ig-a');
    await expect(account(id, 'INSTAGRAM', 'ig-a')).rejects.toMatchObject({code: 'P2002'});
  });

  it('a missing platform is left to the database instead of a type error', async () => {
    const {id} = await workspace();
    const attempt = prisma.socialAccount.create({data: {workspaceId: id, platformUserId: 'no-platform'} as never});
    await expect(attempt).rejects.toThrow();
    await expect(attempt).rejects.not.toBeInstanceOf(TypeError);
    expect(await prisma.socialAccount.count({where: {workspaceId: id}})).toBe(0);
  });

  it('an identity cannot be moved onto another card of the same workspace', async () => {
    const {id} = await workspace();
    await account(id, 'INSTAGRAM', 'ig-keep');
    const move = await account(id, 'INSTAGRAM', 'ig-move');
    await expect(prisma.socialAccount.update({where: {id: move.id}, data: {platformUserId: 'ig-keep'}})).rejects.toMatchObject({code: 'P2002'});
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: move.id}})).platformUserId).toBe('ig-move');
  });
});
