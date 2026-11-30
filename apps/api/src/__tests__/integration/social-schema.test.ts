import {describe, expect, it} from 'vitest';
import {factories, getPrismaClient} from '../../../../../test/helpers';

describe('Social channels schema', () => {
  const prisma = getPrismaClient();

  const account = (workspaceId: string, platformUserId = '17841400000000001') => ({
    workspaceId,
    platform: 'instagram',
    platformUserId,
    accessToken: 'cipher',
  });

  it('applies the documented defaults', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const row = await prisma.socialAccount.create({data: account(workspace.id)});

    expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.status).toBe('CONNECTED');
    expect(row.metaLogin).toBe('INSTAGRAM');
    expect(row.webhookSubscribed).toBe(false);
    expect(row.timezone).toBe('UTC');
    expect(row.position).toBe(0);
    expect(row.connectedAt).toBeInstanceOf(Date);
    expect(row.refreshToken).toBeNull();
  });

  it('allows the same identity in two workspaces', async () => {
    const a = await factories.createUserWithWorkspace();
    const b = await factories.createUserWithWorkspace();

    await prisma.socialAccount.create({data: account(a.workspace.id)});
    await expect(prisma.socialAccount.create({data: account(b.workspace.id)})).resolves.toBeDefined();
  });

  it('rejects the same identity twice in one workspace', async () => {
    const {workspace} = await factories.createUserWithWorkspace();

    await prisma.socialAccount.create({data: account(workspace.id)});
    await expect(prisma.socialAccount.create({data: account(workspace.id)})).rejects.toMatchObject({code: 'P2002'});
  });

  it('accepts null tokens to wipe credentials on disconnect', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const row = await prisma.socialAccount.create({data: account(workspace.id)});

    const updated = await prisma.socialAccount.update({
      where: {id: row.id},
      data: {accessToken: null, refreshToken: null, status: 'DISCONNECTED', disconnectedAt: new Date()},
    });

    expect(updated.accessToken).toBeNull();
    expect(updated.status).toBe('DISCONNECTED');
  });

  it('rejects an unknown status', async () => {
    const {workspace} = await factories.createUserWithWorkspace();

    await expect(
      prisma.socialAccount.create({data: {...account(workspace.id), status: 'BOGUS' as never}}),
    ).rejects.toBeDefined();
  });

  it('removes accounts and deliveries when the workspace is deleted, keeping ingress rows', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const other = await factories.createUserWithWorkspace();

    await prisma.socialAccount.create({data: account(workspace.id)});
    await prisma.webhookEvent.create({
      data: {workspaceId: workspace.id, kind: 'DELIVERY', deliveryKey: 'd:1', payload: {a: 1}},
    });
    await prisma.webhookEvent.create({data: {workspaceId: other.workspace.id, kind: 'DELIVERY', deliveryKey: 'd:2', payload: {}}});
    await prisma.webhookEvent.create({data: {kind: 'INGRESS', deliveryKey: 'i:1', payload: {}}});

    await prisma.workspace.delete({where: {id: workspace.id}});

    expect(await prisma.socialAccount.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.webhookEvent.count({where: {deliveryKey: 'd:1'}})).toBe(0);
    expect(await prisma.webhookEvent.count({where: {deliveryKey: {in: ['d:2', 'i:1']}}})).toBe(2);
  });

  it('makes a repeated delivery key idempotent', async () => {
    const data = {kind: 'INGRESS' as const, deliveryKey: 'ig:entry:123:1', payload: {x: 1}};

    const first = await prisma.webhookEvent.create({data});
    expect(first.status).toBe('PENDING');
    expect(first.workspaceId).toBeNull();

    await expect(prisma.webhookEvent.create({data})).rejects.toMatchObject({code: 'P2002'});

    const again = await prisma.webhookEvent.upsert({
      where: {deliveryKey: data.deliveryKey},
      create: data,
      update: {},
    });
    expect(again.id).toBe(first.id);
    expect(await prisma.webhookEvent.count({where: {deliveryKey: data.deliveryKey}})).toBe(1);
  });
});
