import {prisma} from '../../database/prisma.js';
import {NotAllowed, NotFound} from '../../exceptions/index.js';
import {canDeletePost, postAccessErrors} from './PostApproval.js';

/**
 * The approval limits on one post for one member (TryPost `PostPolicy`): a member who needs approval does not find another
 * member's pending request, and deletes only the posts they wrote or a pending request they made. Everyone else passes untouched.
 */
export async function assertPostAccess(workspaceId: string, postId: string, userId: string, options: {forDelete?: boolean} = {}): Promise<void> {
  const [membership, post] = await Promise.all([
    prisma.membership.findUnique({where: {userId_workspaceId: {userId, workspaceId}}, select: {role: true, requiresApproval: true}}),
    prisma.post.findFirst({where: {id: postId, workspaceId}, select: {status: true, userId: true, approvalRequestedBy: true}}),
  ]);
  if (!membership || !post) return;
  if (postAccessErrors(membership, post, userId) === 'not_found') throw new NotFound('Post');
  if (options.forDelete && !canDeletePost(membership, post, userId)) throw new NotAllowed('You can only delete posts you wrote.');
}
