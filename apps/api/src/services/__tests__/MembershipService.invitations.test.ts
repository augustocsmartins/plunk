import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {InvitationService} from '../InvitationService.js';
import {MembershipService} from '../MembershipService.js';

const prisma = () => getPrismaClient();

async function setup() {
  const owner = await factories.createUser();
  const workspace = await factories.createWorkspace();
  await prisma().membership.create({data: {userId: owner.id, workspaceId: workspace.id, role: 'OWNER'}});
  const inviter = await factories.createUser();
  await prisma().membership.create({data: {userId: inviter.id, workspaceId: workspace.id, role: 'ADMIN'}});
  const other = await factories.createWorkspace();
  await prisma().membership.create({data: {userId: inviter.id, workspaceId: other.id, role: 'ADMIN'}});
  const mine = await InvitationService.create(workspace.id, inviter.id, 'mine@x.com', 'ADMIN');
  const ownersInvite = await InvitationService.create(workspace.id, owner.id, 'owners@x.com', 'MEMBER');
  const inOtherWorkspace = await InvitationService.create(other.id, inviter.id, 'elsewhere@x.com', 'MEMBER');
  const status = async (id: string) => (await prisma().workspaceInvitation.findUnique({where: {id}}))?.status;
  return {workspace, inviter, mine, ownersInvite, inOtherWorkspace, status};
}

describe('pending invitations follow the inviter', () => {
  it('revokes the pending invitations of a member who is removed, in that workspace only', async () => {
    const {workspace, inviter, mine, ownersInvite, inOtherWorkspace, status} = await setup();
    await MembershipService.removeMember(workspace.id, inviter.id);
    expect(await status(mine.id)).toBe('REVOKED');
    expect(await status(ownersInvite.id)).toBe('PENDING');
    expect(await status(inOtherWorkspace.id)).toBe('PENDING');
  });

  it('revokes them when the member is demoted to MEMBER', async () => {
    const {workspace, inviter, mine, ownersInvite, status} = await setup();
    await MembershipService.updateRole(workspace.id, inviter.id, 'MEMBER');
    expect(await status(mine.id)).toBe('REVOKED');
    expect(await status(ownersInvite.id)).toBe('PENDING');
  });

  it('keeps them when the role stays ADMIN', async () => {
    const {workspace, inviter, mine, status} = await setup();
    await MembershipService.updateRole(workspace.id, inviter.id, 'ADMIN');
    expect(await status(mine.id)).toBe('PENDING');
  });

  it('leaves ACCEPTED invitations alone', async () => {
    const {workspace, inviter, status} = await setup();
    const accepted = await factories.createWorkspaceInvitation({
      workspaceId: workspace.id,
      status: 'ACCEPTED',
      invitedByUserId: inviter.id,
    });
    await MembershipService.removeMember(workspace.id, inviter.id);
    expect(await status(accepted.id)).toBe('ACCEPTED');
  });
});
