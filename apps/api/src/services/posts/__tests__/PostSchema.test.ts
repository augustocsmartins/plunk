import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {createDefaultIdeaStages, defaultIdeaStageNames} from '../IdeaStages';

// Shape of the publishing tables (mirrors TryPost's posts, medias, labels, signatures, ideas and post_templates)
// and the default idea groups (TryPost SetupWorkspaceDefaultsTest).
describe('Publishing schema', () => {
  const prisma = getPrismaClient();

  const indexes = async (table: string): Promise<string[]> => {
    const rows = await prisma.$queryRaw<Array<{indexdef: string}>>`SELECT indexdef FROM pg_indexes WHERE tablename = ${table}`;
    return rows.map(row => row.indexdef.replace(/^.*USING btree /, '').replace(/"/g, ''));
  };

  it('applies the documented post defaults', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const post = await prisma.post.create({data: {workspaceId: workspace.id}});

    expect(post).toMatchObject({status: 'draft', publishStatus: 'pending', origin: 'plunk', scheduledBeforeMediaChecks: false, content: null, scheduleMode: null, socialAccountId: null});
    expect(post.recurrenceInterval).toBeNull();
    expect(post.approvalRequestedAt).toBeNull();
    expect(post.repurposeItemId).toBeNull();
  });

  it('carries every TryPost index on posts', async () => {
    const found = await indexes('posts');
    for (const columns of [
      '(workspaceId, status, scheduledAt)',
      '(socialAccountId, status, scheduledAt)',
      '(socialAccountId, publishStatus, publishedAt)',
      '(socialAccountId, platformPostId)',
      '(platformPostId)',
      '(publishStatus, lastReconciledAt)',
      '(publishStatus, retryAt)',
      '(workspaceId, publishStatus, publishedAt)',
      '(scheduleMode, status, scheduledAt)',
      '(workspaceId, origin)',
      '(postGroupId)',
      '(status, scheduledAt)',
      '(status, publishedAt)',
    ]) {
      expect(found, columns).toContain(columns);
    }
  });

  it('carries the media, idea, template and pivot indexes and uniqueness', async () => {
    expect(await indexes('medias')).toEqual(expect.arrayContaining(['(groupId)', '(workspaceId)', '(postId)', '(ideaId)', '(collection, createdAt)', '(path)', '(uploadToken)']));
    expect(await indexes('ideas')).toEqual(expect.arrayContaining(['(workspaceId, ideaStageId, position)', '(workspaceId, createdAt)']));
    expect(await indexes('idea_stages')).toContain('(workspaceId, position)');
    expect(await indexes('post_templates')).toEqual(expect.arrayContaining(['(workspaceId, visibility, createdAt)', '(workspaceId, userId)']));
    expect(await indexes('media_source_connections')).toContain('(userId, source)');
    expect(await indexes('post_workspace_label')).toContain('(postId, labelId)');
    expect(await indexes('idea_workspace_label')).toContain('(ideaId, labelId)');
  });

  it('keeps the upload token unique and a label attached once per post', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const token = '2b6f3c8e-5a54-4f8d-9d0a-1f1a4c3e9b10';
    const media = {workspaceId: workspace.id, type: 'image' as const, path: 'a/b.jpg', originalFilename: 'b.jpg', mimeType: 'image/jpeg', size: BigInt(10_000_000_000), uploadToken: token};
    const created = await prisma.media.create({data: media});
    expect(created.size).toBe(BigInt(10_000_000_000));
    expect(created.collection).toBe('default');
    await expect(prisma.media.create({data: {...media, path: 'a/c.jpg'}})).rejects.toMatchObject({code: 'P2002'});

    const post = await prisma.post.create({data: {workspaceId: workspace.id}});
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Launch', color: '#ff0000'}});
    await prisma.postLabel.create({data: {postId: post.id, labelId: label.id}});
    await expect(prisma.postLabel.create({data: {postId: post.id, labelId: label.id}})).rejects.toMatchObject({code: 'P2002'});

    await prisma.mediaSourceConnection.deleteMany({});
    const {user} = await factories.createUserWithWorkspace();
    const connection = {userId: user.id, source: 'canva', accessToken: 'c', refreshToken: 'c', expiresAt: new Date()};
    await prisma.mediaSourceConnection.create({data: connection});
    await expect(prisma.mediaSourceConnection.create({data: connection})).rejects.toMatchObject({code: 'P2002'});
  });

  it('removes a post with its label links once its media is gone, and keeps the post when its channel is removed', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1'}});
    const post = await prisma.post.create({data: {workspaceId: workspace.id, socialAccountId: account.id}});
    const label = await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'L', color: '#000000'}});
    await prisma.postLabel.create({data: {postId: post.id, labelId: label.id}});
    await prisma.media.create({data: {workspaceId: workspace.id, postId: post.id, type: 'video', path: 'v.mp4', originalFilename: 'v.mp4', mimeType: 'video/mp4', size: BigInt(1)}});

    await prisma.socialAccount.delete({where: {id: account.id}});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).socialAccountId).toBeNull();

    // Media restricts its post (TryPost): the rows go first (DeleteMedia), then the post.
    await expect(prisma.post.delete({where: {id: post.id}})).rejects.toMatchObject({code: 'P2003'});
    await prisma.media.deleteMany({where: {postId: post.id}});
    await prisma.post.delete({where: {id: post.id}});
    expect(await prisma.media.count({where: {postId: post.id}})).toBe(0);
    expect(await prisma.postLabel.count({where: {postId: post.id}})).toBe(0);
    expect(await prisma.workspaceLabel.count({where: {id: label.id}})).toBe(1);
  });

  it('removes the publishing data with its workspace, and keeps a post when its author goes', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const post = await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id}});
    await prisma.idea.create({data: {workspaceId: workspace.id, title: 'idea'}});
    await prisma.postTemplate.create({data: {workspaceId: workspace.id, userId: user.id, visibility: 'workspace', title: 't', body: 'b'}});
    await prisma.workspaceSignature.create({data: {workspaceId: workspace.id, name: 's', content: 'c'}});

    await prisma.membership.deleteMany({where: {userId: user.id}});
    await prisma.user.delete({where: {id: user.id}});
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).userId).toBeNull();

    await prisma.workspace.delete({where: {id: workspace.id}});
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.postTemplate.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.workspaceSignature.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('rejects an unknown post status', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    await expect(prisma.post.create({data: {workspaceId: workspace.id, status: 'bogus' as never}})).rejects.toThrow();
  });
});

describe('Default idea stages', () => {
  const prisma = getPrismaClient();
  const stagesOf = async (workspaceId: string) => (await prisma.ideaStage.findMany({where: {workspaceId}, orderBy: {position: 'asc'}})).map(stage => [stage.name, stage.position]);

  it('creates three stages in the workspace language', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    expect(await createDefaultIdeaStages(workspace.id)).toBe(3);
    expect(await stagesOf(workspace.id)).toEqual([['To Do', 0], ['In Progress', 1], ['Done', 2]]);
  });

  it('translates them into Portuguese', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    await prisma.workspace.update({where: {id: workspace.id}, data: {language: 'pt'}});
    await createDefaultIdeaStages(workspace.id);
    expect(await stagesOf(workspace.id)).toEqual([['A fazer', 0], ['Em andamento', 1], ['Concluído', 2]]);
    expect(defaultIdeaStageNames('pt-BR')[0]).toBe('A fazer');
    expect(defaultIdeaStageNames('de')[0]).toBe('To Do');
  });

  it('is idempotent and leaves a workspace that already has a stage alone', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    await createDefaultIdeaStages(workspace.id);
    expect(await createDefaultIdeaStages(workspace.id)).toBe(0);
    expect(await prisma.ideaStage.count({where: {workspaceId: workspace.id}})).toBe(3);

    const other = await factories.createUserWithWorkspace();
    await prisma.ideaStage.create({data: {workspaceId: other.workspace.id, name: 'Mine', position: 0}});
    await createDefaultIdeaStages(other.workspace.id);
    expect(await stagesOf(other.workspace.id)).toEqual([['Mine', 0]]);
  });

  it('does nothing for a workspace that no longer exists', async () => {
    expect(await createDefaultIdeaStages('00000000-0000-0000-0000-000000000000')).toBe(0);
    expect(await prisma.ideaStage.count({where: {workspaceId: '00000000-0000-0000-0000-000000000000'}})).toBe(0);
  });
});
