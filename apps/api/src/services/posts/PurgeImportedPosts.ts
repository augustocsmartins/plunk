import {isUuid} from '@plunk/shared';

import {prisma} from '../../database/prisma.js';

const CHUNK = 500;

/**
 * Removes the posts imported from the networks, all workspaces or one (TryPost `PurgeImportedPostsCommand`). Only `origin = network` rows go;
 * the posts made in Plunk and the publications (results) stay. An imported post owns no media (references only), so there is no file to delete.
 */
export async function purgeImportedPosts(workspaceId?: string): Promise<number> {
  if (workspaceId !== undefined && !isUuid(workspaceId)) throw new Error('The workspace must be a valid id.');
  let total = 0;
  for (;;) {
    const batch = await prisma.post.findMany({where: {origin: 'network', ...(workspaceId ? {workspaceId} : {})}, select: {id: true}, orderBy: {id: 'asc'}, take: CHUNK});
    if (batch.length === 0) return total;
    total += (await prisma.post.deleteMany({where: {id: {in: batch.map(post => post.id)}, origin: 'network'}})).count;
  }
}
