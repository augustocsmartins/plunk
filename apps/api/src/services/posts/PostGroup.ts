import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {POST_WITH_LABELS, type PostWithLabels} from './PostDto.js';

/** A group never has more posts than the workspace has channels; the cap keeps a malformed group from loading unbounded rows. */
export const POST_GROUP_LIMIT = 500;

/**
 * The posts created together from one composer save (`post_group_id`), sorted as the post group sheet shows them:
 * dated posts first by time, then by channel order; a post without a group is its own group.
 */
export async function postGroup(workspaceId: string, postId: string): Promise<PostWithLabels[]> {
  const post = await prisma.post.findFirst({where: {id: postId, workspaceId}, select: {id: true, postGroupId: true}});
  if (!post) throw new NotFound('Post');
  const posts = await prisma.post.findMany({
    where: {workspaceId, ...(post.postGroupId ? {postGroupId: post.postGroupId} : {id: post.id})},
    include: {...POST_WITH_LABELS, socialAccount: {select: {position: true}}},
    take: POST_GROUP_LIMIT,
  });
  return posts
    .sort((a, b) => {
      const keyA = [a.scheduledAt === null ? 1 : 0, a.scheduledAt?.getTime() ?? 0, a.socialAccount?.position ?? Number.MAX_SAFE_INTEGER];
      const keyB = [b.scheduledAt === null ? 1 : 0, b.scheduledAt?.getTime() ?? 0, b.socialAccount?.position ?? Number.MAX_SAFE_INTEGER];
      return keyA[0]! - keyB[0]! || keyA[1]! - keyB[1]! || keyA[2]! - keyB[2]! || (a.id < b.id ? -1 : 1);
    })
    .map(({socialAccount: _socialAccount, ...post}) => post);
}

/** Replaces the labels of a post without touching its status or timestamps (`SyncPostLabels`). */
export async function setPostLabels(workspaceId: string, postId: string, labelIds: string[]): Promise<PostWithLabels> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "posts" WHERE "id" = ${postId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    const post = await tx.post.findFirst({where: {id: postId, workspaceId}, select: {id: true}});
    if (!post) throw new NotFound('Post');
    await tx.postLabel.deleteMany({where: {postId, ...(labelIds.length ? {labelId: {notIn: labelIds}} : {})}});
    if (labelIds.length > 0) await tx.postLabel.createMany({data: labelIds.map(labelId => ({postId, labelId})), skipDuplicates: true});
    return tx.post.findUniqueOrThrow({where: {id: postId}, include: POST_WITH_LABELS});
  });
}
