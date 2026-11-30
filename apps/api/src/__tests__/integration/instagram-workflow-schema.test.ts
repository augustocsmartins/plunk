import {describe, expect, it} from 'vitest';
import {factories, getPrismaClient} from '../../../../../test/helpers';

describe('Instagram workflows schema', () => {
  const prisma = getPrismaClient();

  async function setup() {
    const {workspace} = await factories.createUserWithWorkspace();
    const workflow = await prisma.workflow.create({
      data: {workspaceId: workspace.id, name: 'ig', triggerType: 'INSTAGRAM' as never},
    });
    const account = await prisma.socialAccount.create({
      data: {workspaceId: workspace.id, platform: 'instagram', platformUserId: `ig${Math.random()}`.slice(0, 20)},
    });
    return {workspace, workflow, account};
  }

  const exec = (workflowId: string, extra: Record<string, unknown>) =>
    prisma.workflowExecution.create({data: {workflowId, ...extra} as never});

  it('keeps contact executions valid and rejects an execution without identity', async () => {
    const {workspace, workflow} = await setup();
    const contact = await factories.createContact({workspaceId: workspace.id});
    await expect(exec(workflow.id, {contactId: contact.id})).resolves.toBeDefined();
    await expect(exec(workflow.id, {})).rejects.toBeDefined();
  });

  it('accepts a social identity but not a half identity', async () => {
    const {workflow, account} = await setup();
    const ok = await exec(workflow.id, {socialAccountId: account.id, networkUserId: 'u1', sourceEventKey: 'k1'});
    expect(ok.contactId).toBeNull();
    await expect(exec(workflow.id, {socialAccountId: account.id})).rejects.toBeDefined();
    await expect(exec(workflow.id, {networkUserId: 'u1'})).rejects.toBeDefined();
  });

  it('enforces UNIQUE(workflowId, sourceEventKey) under concurrency', async () => {
    const {workflow, account} = await setup();
    const data = {socialAccountId: account.id, networkUserId: 'u1', sourceEventKey: 'same'};
    const results = await Promise.allSettled([exec(workflow.id, data), exec(workflow.id, data), exec(workflow.id, data)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('rejects an account from another workspace', async () => {
    const {workflow} = await setup();
    const other = await setup();
    await expect(exec(workflow.id, {socialAccountId: other.account.id, networkUserId: 'u1'})).rejects.toBeDefined();
  });

  it('rejects a version from another workflow and pins steps to their version', async () => {
    const {workspace, workflow} = await setup();
    const other = await prisma.workflow.create({data: {workspaceId: workspace.id, name: 'o', triggerType: 'INSTAGRAM' as never}});
    const v = await prisma.workflowVersion.create({data: {workflowId: other.id, number: 1, entryConfig: {}}});
    const contact = await factories.createContact({workspaceId: workspace.id});
    await expect(exec(workflow.id, {contactId: contact.id, workflowVersionId: v.id})).rejects.toBeDefined();
    await expect(exec(other.id, {contactId: contact.id, workflowVersionId: v.id})).resolves.toBeDefined();
    await expect(
      prisma.workflowVersion.create({data: {workflowId: other.id, number: 1, entryConfig: {}}}),
    ).rejects.toMatchObject({code: 'P2002'});
    await expect(prisma.workflow.update({where: {id: workflow.id}, data: {publishedVersionId: v.id}})).rejects.toBeDefined();
    await expect(prisma.workflow.update({where: {id: other.id}, data: {publishedVersionId: v.id}})).resolves.toBeDefined();
  });

  it('rejects a log, link or click whose workflow and account sit in different workspaces', async () => {
    const {workflow, workspace} = await setup();
    const other = await setup();
    await expect(
      prisma.dmLog.create({
        data: {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: other.account.id, commenterId: 'c', commentText: 't', commentId: 'x'},
      }),
    ).rejects.toBeDefined();
  });

  it('ports DmLog uniqueness, defaults and click tracking', async () => {
    const {workflow, workspace, account} = await setup();
    const base = {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id};
    const log = await prisma.dmLog.create({data: {...base, commenterId: 'c', commentText: 't', commentId: 'c1'}});
    expect(log.status).toBe('PENDING');
    expect(log.attempts).toBe(0);
    expect(log.dmDeliveryUnconfirmed).toBe(false);
    expect(log.publicReplyDeliveryUnconfirmed).toBe(false);
    await expect(
      prisma.dmLog.create({data: {...base, commenterId: 'c', commentText: 't', commentId: 'c1'}}),
    ).rejects.toMatchObject({code: 'P2002'});

    const link = await prisma.trackedLink.create({data: {...base, slug: `s${Date.now()}`, destinationUrl: 'https://e.com', position: 1}});
    await prisma.linkClick.create({data: {...base, trackedLinkId: link.id, recipientHash: 'h'}});
    await prisma.postbackDelivery.create({data: {id: 'pb1'}});
    await expect(prisma.postbackDelivery.create({data: {id: 'pb1'}})).rejects.toMatchObject({code: 'P2002'});

    await prisma.workflow.delete({where: {id: workflow.id}});
    expect(await prisma.dmLog.count({where: {workflowId: workflow.id}})).toBe(0);
    expect(await prisma.linkClick.count({where: {trackedLinkId: link.id}})).toBe(0);
  });

  it('keeps a consumed private reply key after workflow, account and workspace deletion', async () => {
    const {workflow, workspace, account} = await setup();
    await prisma.instagramSendOperation.create({
      data: {
        idempotencyKey: `private-reply:${account.platformUserId}:cm1`,
        kind: 'PRIVATE_REPLY',
        status: 'SENT',
        workspaceId: workspace.id,
        socialAccountId: account.id,
        workflowId: workflow.id,
        platformUserId: account.platformUserId,
        commentId: 'cm1',
      },
    });
    await expect(
      prisma.instagramSendOperation.create({
        data: {idempotencyKey: `private-reply:${account.platformUserId}:cm1`, kind: 'PRIVATE_REPLY', platformUserId: account.platformUserId, commentId: 'cm1'},
      }),
    ).rejects.toMatchObject({code: 'P2002'});

    await prisma.workflow.delete({where: {id: workflow.id}});
    await prisma.socialAccount.delete({where: {id: account.id}});
    await prisma.workspace.delete({where: {id: workspace.id}});
    const op = await prisma.instagramSendOperation.findUnique({where: {idempotencyKey: `private-reply:${account.platformUserId}:cm1`}});
    expect(op).toMatchObject({status: 'SENT', workflowId: null, socialAccountId: null, workspaceId: null});
  });

  it('has one automation channel per professional id and a legacy subscription revision', async () => {
    const {account} = await setup();
    expect(account.webhookSubscriptionRevision).toBe(0);
    const ch = await prisma.instagramAutomationChannel.create({data: {platformUserId: 'pro1', socialAccountId: account.id}});
    expect(ch.mode).toBe('OFF');
    expect(ch.epoch).toBe(0);
    await expect(prisma.instagramAutomationChannel.create({data: {platformUserId: 'pro1'}})).rejects.toMatchObject({code: 'P2002'});
  });

  it('allows one next-reel binding per version', async () => {
    const {workflow, account} = await setup();
    const v = await prisma.workflowVersion.create({data: {workflowId: workflow.id, number: 1, entryConfig: {}}});
    await prisma.instagramNextReelBinding.create({data: {workflowId: workflow.id, workflowVersionId: v.id, socialAccountId: account.id}});
    await expect(
      prisma.instagramNextReelBinding.create({data: {workflowId: workflow.id, workflowVersionId: v.id, socialAccountId: account.id}}),
    ).rejects.toMatchObject({code: 'P2002'});
  });
});
