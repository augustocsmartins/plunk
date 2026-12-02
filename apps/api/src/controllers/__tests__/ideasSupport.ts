import request from 'supertest';

import {jwt} from '../../middleware/auth.js';
import {buildApp, prisma} from '../../services/posts/__tests__/support';

export const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;

/** The ideas API as the web calls it: `/workspaces/:id/create/...`, signed in as `userId`. */
export function ideasApi(app: Awaited<ReturnType<typeof buildApp>>) {
  const call = (method: 'get' | 'post' | 'put' | 'delete', workspaceId: string, userId: string, path: string, body?: unknown, query?: Record<string, unknown>) => {
    const req = request(app)[method](`/workspaces/${workspaceId}/create/${path}`).set('Cookie', cookie(userId));
    if (query) req.query(query);
    return body === undefined ? req : req.send(body as object);
  };
  return {call};
}

let counter = 0;
export const stage = (workspaceId: string, position = 0, name = `Stage ${++counter}`) => prisma.ideaStage.create({data: {workspaceId, name, position}});
export const idea = (workspaceId: string, data: Record<string, unknown> = {}) => prisma.idea.create({data: {workspaceId, title: `Idea ${++counter}`, position: 0, ...data} as never});

/** The ids of a column in board order. */
export async function column(workspaceId: string, stageId: string | null): Promise<string[]> {
  return (await prisma.idea.findMany({where: {workspaceId, ideaStageId: stageId}, orderBy: [{position: 'asc'}, {createdAt: 'asc'}, {id: 'asc'}], select: {id: true}})).map(row => row.id);
}

/** A media row owned by a post, with a file the storage mock can copy. */
export async function postOwnedMedia(workspaceId: string, postId: string) {
  return prisma.media.create({
    data: {workspaceId, postId, type: 'image', path: `plunk/${workspaceId}/medias/post-${++counter}.jpg`, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(10), meta: {width: 10, height: 10}},
  });
}
