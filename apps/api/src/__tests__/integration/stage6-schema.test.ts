import {describe, expect, it} from 'vitest';
import {factories, getPrismaClient} from '../../../../../test/helpers';

describe('Stage 6 schema', () => {
  const prisma = getPrismaClient();

  async function scope() {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'instagram', platformUserId: '1784'}});
    const post = await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id}});
    return {user, workspace, account, post};
  }

  const publication = (workspaceId: string, accountId: string | null, remoteId = 'r1', postId?: string) => ({
    workspaceId,
    socialAccountId: accountId,
    socialAccountKey: accountId ?? 'gone',
    postId,
    network: 'INSTAGRAM',
    platformUserId: '1784',
    platform: 'instagram',
    remoteId,
    providerPublishedAt: new Date('2026-12-01T10:00:00Z'),
    origin: 'plunk',
    contentType: 'post',
    availability: 'available',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
  });

  it('adds the defaults that other blocks rely on', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    expect(workspace).toMatchObject({timezone: 'UTC'});
    const membership = await prisma.membership.findFirstOrThrow({where: {userId: user.id, workspaceId: workspace.id}});
    expect(membership.requiresApproval).toBe(false);
    const workflow = await prisma.workflow.create({data: {workspaceId: workspace.id, name: 'W', triggerType: 'INSTAGRAM'}});
    expect(workflow.reportShareSlug).toBeNull();
    expect(workflow.reportShareEnabled).toBe(true);
  });

  it('keeps one report slug per workflow', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const data = {workspaceId: workspace.id, triggerType: 'INSTAGRAM' as const, reportShareSlug: 'slug-1'};
    await prisma.workflow.create({data: {...data, name: 'A'}});
    await expect(prisma.workflow.create({data: {...data, name: 'B'}})).rejects.toMatchObject({code: 'P2002'});
  });

  it('stores one publication per remote post and one snapshot per publication per day', async () => {
    const {workspace, account} = await scope();
    const row = await prisma.analyticsPublication.create({data: publication(workspace.id, account.id)});
    await expect(prisma.analyticsPublication.create({data: publication(workspace.id, account.id)})).rejects.toMatchObject({code: 'P2002'});
    const snap = {publicationId: row.id, date: new Date('2026-12-02'), collectedAt: new Date(), viewsCount: 10n};
    await prisma.analyticsPublicationDailySnapshot.create({data: snap});
    await expect(prisma.analyticsPublicationDailySnapshot.create({data: snap})).rejects.toMatchObject({code: 'P2002'});
  });

  it('keeps publications and their history when the channel or the post goes away', async () => {
    const {workspace, account, post} = await scope();
    const row = await prisma.analyticsPublication.create({data: publication(workspace.id, account.id, 'r2', post.id)});
    await prisma.analyticsPublicationDailySnapshot.create({data: {publicationId: row.id, date: new Date('2026-12-02'), collectedAt: new Date()}});

    await prisma.post.delete({where: {id: post.id}});
    await prisma.socialAccount.delete({where: {id: account.id}});

    const kept = await prisma.analyticsPublication.findUniqueOrThrow({where: {id: row.id}, include: {snapshots: true}});
    expect(kept.postId).toBeNull();
    expect(kept.socialAccountId).toBeNull();
    expect(kept.socialAccountKey).toBe(account.id);
    expect(kept.snapshots).toHaveLength(1);
    await prisma.workspace.delete({where: {id: workspace.id}});
    expect(await prisma.analyticsPublicationDailySnapshot.count()).toBe(0);
  });

  it('allows one account snapshot per account per day and one sync state per collector', async () => {
    const {workspace, account} = await scope();
    const snapshot = {workspaceId: workspace.id, socialAccountId: account.id, socialAccountKey: account.id, network: 'INSTAGRAM', platformUserId: '1784', platform: 'instagram', date: new Date('2026-12-02'), provenance: 'provider', precision: 'exact', collectedAt: new Date()};
    await prisma.analyticsAccountDailySnapshot.create({data: snapshot});
    await expect(prisma.analyticsAccountDailySnapshot.create({data: snapshot})).rejects.toMatchObject({code: 'P2002'});
    const state = {socialAccountId: account.id, workspaceId: workspace.id, identityKey: 'k1', collector: 'followers', status: 'pending'};
    await prisma.analyticsSyncState.create({data: state});
    await expect(prisma.analyticsSyncState.create({data: {...state, identityKey: 'k2'}})).rejects.toMatchObject({code: 'P2002'});
  });

  it('keeps notes with their mentions and one reaction per user and emoji', async () => {
    const {user, post} = await scope();
    const note = await prisma.postNote.create({data: {postId: post.id, userId: user.id, body: 'hi @you'}});
    await prisma.postNoteMention.create({data: {postNoteId: note.id, userId: user.id}});
    await expect(prisma.postNoteMention.create({data: {postNoteId: note.id, userId: user.id}})).rejects.toMatchObject({code: 'P2002'});
    const reaction = {postNoteId: note.id, userId: user.id, emoji: '👍'};
    await prisma.postNoteReaction.create({data: reaction});
    await expect(prisma.postNoteReaction.create({data: reaction})).rejects.toMatchObject({code: 'P2002'});
    await expect(prisma.postNoteReaction.create({data: {...reaction, emoji: '👎'}})).resolves.toBeDefined();
    await prisma.post.delete({where: {id: post.id}});
    expect(await prisma.postNote.count()).toBe(0);
    expect(await prisma.postNoteReaction.count()).toBe(0);
  });

  it('links RSS items to library images and keeps the file when the feed goes', async () => {
    const {workspace} = await scope();
    const feed = await prisma.rssFeed.create({data: {workspaceId: workspace.id, url: 'https://e.com/feed', urlHash: 'a'.repeat(64), format: 'rss', title: 'Feed'}});
    await expect(prisma.rssFeed.create({data: {workspaceId: workspace.id, url: 'https://e.com/feed', urlHash: 'a'.repeat(64), format: 'rss', title: 'Again'}})).rejects.toMatchObject({code: 'P2002'});
    const item = await prisma.rssFeedItem.create({data: {feedId: feed.id, guidHash: 'b'.repeat(64), title: 'Item', publishedAt: new Date()}});
    const media = await prisma.media.create({data: {workspaceId: workspace.id, rssFeedItemId: item.id, type: 'image', path: 'p.png', originalFilename: 'p.png', mimeType: 'image/png', size: 1n}});
    await prisma.rssFeed.delete({where: {id: feed.id}});
    expect((await prisma.media.findUniqueOrThrow({where: {id: media.id}})).rssFeedItemId).toBeNull();
  });

  it('keeps repurposes unique per source and format and clears the post link when an item goes', async () => {
    const {workspace, account, post} = await scope();
    const base = {workspaceId: workspace.id, sourceSocialAccountId: account.id, destinations: [], status: 'active'};
    const repurpose = await prisma.repurpose.create({data: base});
    expect(repurpose).toMatchObject({sourceFormat: 'reel', publishMode: 'publish'});
    await expect(prisma.repurpose.create({data: base})).rejects.toMatchObject({code: 'P2002'});
    const item = await prisma.repurposeItem.create({data: {repurposeId: repurpose.id, sourceMediaId: 'm1', status: 'created'}});
    await prisma.post.update({where: {id: post.id}, data: {repurposeItemId: item.id}});
    await prisma.repurposeItem.delete({where: {id: item.id}});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).repurposeItemId).toBeNull();
  });

  it('stores webhooks with their logs, API keys by hash and in-app notifications', async () => {
    const {user, workspace} = await scope();
    const hook = await prisma.outboundWebhook.create({data: {workspaceId: workspace.id, endpoint: 'https://e.com/h', events: ['post.published'], status: 'active', signingSecret: 'enc'}});
    await prisma.outboundWebhookLog.create({data: {webhookId: hook.id, eventType: 'post.published'}});
    await prisma.outboundWebhook.delete({where: {id: hook.id}});
    expect(await prisma.outboundWebhookLog.count()).toBe(0);

    const key = {workspaceId: workspace.id, userId: user.id, name: 'CI', prefix: 'pk_abc', hash: 'c'.repeat(64)};
    await prisma.apiKey.create({data: key});
    await expect(prisma.apiKey.create({data: key})).rejects.toMatchObject({code: 'P2002'});

    const note = await prisma.inAppNotification.create({data: {userId: user.id, workspaceId: workspace.id, type: 'post_published', data: {postId: 'x'}}});
    expect(note.readAt).toBeNull();
  });
});
