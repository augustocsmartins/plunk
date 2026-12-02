import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {mediaOwnerCount} from '../AuditMedia';

const prisma = getPrismaClient();

const base = {type: 'image' as const, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(10)};
let counter = 0;
const path = () => `ws/own-${++counter}-${Math.random()}.jpg`;

async function seed() {
  const {workspace} = await factories.createUserWithWorkspace();
  const post = await prisma.post.create({data: {workspaceId: workspace.id}});
  const idea = await prisma.idea.create({data: {workspaceId: workspace.id, title: 'i'}});
  return {workspace, post, idea};
}

// Ported from TryPost: tests/Feature/Media/MediaOwnershipModelTest.php and OwnedMediaInvariantTest.php, enforced by the
// database (CHECK and trigger in migration 20261201130000) instead of model events.
describe('Media ownership', () => {
  it('a media row with two owners cannot be saved', async () => {
    const {workspace, post, idea} = await seed();
    await expect(prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, postId: post.id, ideaId: idea.id}})).rejects.toThrow();
    expect(await prisma.media.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('a media row without a workspace cannot be saved, owned or not', async () => {
    const {post} = await seed();
    await expect(prisma.media.create({data: {...base, path: path()}})).rejects.toThrow();
    await expect(prisma.media.create({data: {...base, path: path(), postId: post.id}})).rejects.toThrow();
  });

  it('a workspace-only row (temporary upload or library file) counts one owner; none or two never pass', () => {
    expect(mediaOwnerCount({postId: null, ideaId: null, rssFeedItemId: null, workspaceId: 'w'})).toBe(1);
    expect(mediaOwnerCount({postId: 'p', ideaId: null, rssFeedItemId: null, workspaceId: 'w'})).toBe(1);
    expect(mediaOwnerCount({postId: 'p', ideaId: 'i', rssFeedItemId: null, workspaceId: 'w'})).toBe(2);
    expect(mediaOwnerCount({postId: null, ideaId: null, rssFeedItemId: null, workspaceId: null})).toBe(0);
  });

  it('deleting a post that still owns media fails on the foreign key', async () => {
    const {workspace, post} = await seed();
    await prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, postId: post.id}});
    await expect(prisma.post.delete({where: {id: post.id}})).rejects.toMatchObject({code: 'P2003'});
    expect(await prisma.post.findUnique({where: {id: post.id}})).not.toBeNull();
  });

  it('deleting an idea that still owns media fails on the foreign key', async () => {
    const {workspace, idea} = await seed();
    await prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, ideaId: idea.id}});
    await expect(prisma.idea.delete({where: {id: idea.id}})).rejects.toMatchObject({code: 'P2003'});
  });

  it('owned rows come back in order', async () => {
    const {workspace, post} = await seed();
    await prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, postId: post.id, order: 1, originalFilename: 'second'}});
    await prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, postId: post.id, order: 0, originalFilename: 'first'}});
    const rows = await prisma.media.findMany({where: {postId: post.id}, orderBy: {order: 'asc'}});
    expect(rows.map(media => media.originalFilename)).toEqual(['first', 'second']);
  });

  it('a media row whose workspace differs from its owner cannot be saved', async () => {
    const {post} = await seed();
    const {workspace: foreign} = await factories.createUserWithWorkspace();
    await expect(prisma.media.create({data: {...base, path: path(), workspaceId: foreign.id, postId: post.id}})).rejects.toThrow(/workspace differs/);
  });

  it("moving a row to another workspace's post or idea is rejected", async () => {
    const {workspace, post} = await seed();
    const {workspace: foreign} = await factories.createUserWithWorkspace();
    const foreignPost = await prisma.post.create({data: {workspaceId: foreign.id}});
    const foreignIdea = await prisma.idea.create({data: {workspaceId: foreign.id, title: 'f'}});
    const media = await prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, postId: post.id}});
    await expect(prisma.media.update({where: {id: media.id}, data: {postId: foreignPost.id}})).rejects.toThrow(/workspace differs/);
    await expect(prisma.media.update({where: {id: media.id}, data: {postId: null, ideaId: foreignIdea.id}})).rejects.toThrow(/workspace differs/);
    expect((await prisma.media.findUniqueOrThrow({where: {id: media.id}})).postId).toBe(post.id);
  });

  it('temporary uploads carry an upload token, set once and unique', async () => {
    const {workspace} = await seed();
    const token = '3f2b8a1e-6c1d-4a0e-9d0b-111111111111';
    const media = await prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, uploadToken: token}});
    expect(media.uploadToken).toBe(token);
    await expect(prisma.media.create({data: {...base, path: path(), workspaceId: workspace.id, uploadToken: token}})).rejects.toMatchObject({code: 'P2002'});
  });
});
