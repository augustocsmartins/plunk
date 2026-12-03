import {factories} from '../../../../../../test/helpers';
import {setPlatformMailer} from '../../publishing/PostNotifications.js';
import {account, prisma, setup} from './support';

/** A member of the workspace (`requiresApproval` makes them a requester) with the role asked for. */
export async function member(workspaceId: string, requiresApproval: boolean, role: 'OWNER' | 'ADMIN' | 'MEMBER' = 'MEMBER') {
  const user = await factories.createUser();
  await prisma.membership.create({data: {userId: user.id, workspaceId, role, requiresApproval}});
  return user;
}

/** Collects the platform e-mails instead of sending them. */
export function mailbox(): Array<{to: string; subject: string}> {
  const sent: Array<{to: string; subject: string}> = [];
  setPlatformMailer(async (to, subject) => void sent.push({to, subject}));
  return sent;
}

/** An owner, a requester (needs approval), a direct publisher and a channel with posting times. */
export async function approvalScene() {
  const {workspace, user: owner} = await setup('OWNER');
  const requester = await member(workspace.id, true);
  const publisher = await member(workspace.id, false);
  const ig = await account(workspace.id);
  return {workspace, owner, requester, publisher, ig};
}

export const fresh = (id: string) => prisma.post.findUniqueOrThrow({where: {id}});
export const refused = async (promise: Promise<unknown>) => promise.then(() => null, (error: {code: number; message: string; errors?: Array<{field: string; code: string; message: string}>}) => error);
