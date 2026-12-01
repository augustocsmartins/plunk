import {describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {DASHBOARD_URI} from '../../app/constants.js';
import {redis} from '../../database/redis.js';
import {HttpException} from '../../exceptions/index.js';
import {InvitationService} from '../InvitationService.js';
import {Keys} from '../keys.js';

const prisma = () => getPrismaClient();

describe('InvitationService helpers', () => {
  it('normalizes e-mail with trim and lowercase', () => {
    expect(InvitationService.normalizeEmail(' Team@Agency.COM ')).toBe('team@agency.com');
  });

  it('generates 24-char base64url tokens, unique across 100 calls', () => {
    const tokens = new Set(Array.from({length: 100}, () => InvitationService.generateToken()));
    expect(tokens.size).toBe(100);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    }
  });

  it('expires 14 days from now', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    expect(InvitationService.expiry(now).toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });

  it('builds the signup link with the token in the URL fragment, without a double slash', () => {
    const url = InvitationService.buildUrl('abc');
    expect(url).toBe(`${DASHBOARD_URI.replace(/\/+$/, '')}/auth/signup#invite=abc`);
    expect(url.replace('://', '')).not.toContain('//');
  });
});

describe('InvitationService.create', () => {
  it('stores a normalized e-mail, a MEMBER default and a 24-char token', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const invitation = await InvitationService.create(workspace.id, user.id, ' New@Person.com ', 'MEMBER');
    expect(invitation.email).toBe('new@person.com');
    expect(invitation.status).toBe('PENDING');
    expect(invitation.token).toHaveLength(24);
    expect(invitation.invitedByUserId).toBe(user.id);
  });

  it('rejects OWNER even if the schema is bypassed', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await expect(InvitationService.create(workspace.id, user.id, 'a@b.com', 'OWNER' as never)).rejects.toMatchObject({
      code: 400,
    });
  });

  it('reuses the row for the same e-mail and workspace, renewing token, expiry and status', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const first = await InvitationService.create(workspace.id, user.id, 'again@x.com', 'MEMBER');
    await prisma().workspaceInvitation.update({
      where: {id: first.id},
      data: {status: 'REVOKED', expiresAt: new Date(Date.now() - 1000)},
    });
    const second = await InvitationService.create(workspace.id, user.id, 'AGAIN@x.com', 'ADMIN');
    expect(second.id).toBe(first.id);
    expect(second.token).not.toBe(first.token);
    expect(second.status).toBe('PENDING');
    expect(second.role).toBe('ADMIN');
    expect(second.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(await prisma().workspaceInvitation.count({where: {workspaceId: workspace.id}})).toBe(1);
    // the old token no longer works
    expect(await InvitationService.findValid(first.token)).toBeNull();
  });

  it('answers 409 when the e-mail already belongs to a member', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const member = await factories.createUser({email: 'member@x.com'});
    await prisma().membership.create({data: {userId: member.id, workspaceId: workspace.id, role: 'MEMBER'}});
    await expect(InvitationService.create(workspace.id, user.id, 'Member@X.com', 'MEMBER')).rejects.toMatchObject({
      code: 409,
    });
  });
});

describe('InvitationService.list and revoke', () => {
  it('lists only PENDING and unexpired invitations of the workspace, with cursor pagination', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {workspace: other} = await factories.createUserWithWorkspace();
    for (let i = 0; i < 3; i++) {
      await InvitationService.create(workspace.id, user.id, `p${i}@x.com`, 'MEMBER');
    }
    await factories.createWorkspaceInvitation({workspaceId: workspace.id, status: 'REVOKED'});
    await factories.createWorkspaceInvitation({workspaceId: workspace.id, status: 'ACCEPTED'});
    await factories.createWorkspaceInvitation({workspaceId: workspace.id, expiresAt: new Date(Date.now() - 1000)});
    await factories.createWorkspaceInvitation({workspaceId: other.id});

    const page1 = await InvitationService.list(workspace.id, undefined, 2);
    expect(page1.invitations).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    const page2 = await InvitationService.list(workspace.id, page1.cursor, 2);
    expect(page2.invitations).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    const ids = [...page1.invitations, ...page2.invitations].map(i => i.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('revokes a PENDING invitation', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const invitation = await InvitationService.create(workspace.id, user.id, 'r@x.com', 'MEMBER');
    await InvitationService.revoke(workspace.id, invitation.id);
    const row = await prisma().workspaceInvitation.findUnique({where: {id: invitation.id}});
    expect(row?.status).toBe('REVOKED');
    expect(await InvitationService.findValid(invitation.token)).toBeNull();
  });

  it('answers 404 when revoking an invitation of another workspace, leaving it PENDING', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const {workspace: other} = await factories.createUserWithWorkspace();
    const invitation = await InvitationService.create(other.id, user.id, 'r@x.com', 'MEMBER');
    await expect(InvitationService.revoke(workspace.id, invitation.id)).rejects.toMatchObject({code: 404});
    const row = await prisma().workspaceInvitation.findUnique({where: {id: invitation.id}});
    expect(row?.status).toBe('PENDING');
  });
});

describe('InvitationService.findValid', () => {
  it('returns only the preview fields for a valid token', async () => {
    const {workspace} = await factories.createUserWithWorkspace({}, {name: 'Agency X'});
    const invitation = await factories.createWorkspaceInvitation({workspaceId: workspace.id, role: 'ADMIN'});
    const found = await InvitationService.findValid(invitation.token);
    expect(found).toMatchObject({email: invitation.email, workspaceName: 'Agency X', role: 'ADMIN'});
  });

  it('returns null for unknown, revoked, accepted and expired tokens, marking expired ones', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const revoked = await factories.createWorkspaceInvitation({workspaceId: workspace.id, status: 'REVOKED'});
    const accepted = await factories.createWorkspaceInvitation({workspaceId: workspace.id, status: 'ACCEPTED'});
    const expired = await factories.createWorkspaceInvitation({
      workspaceId: workspace.id,
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await InvitationService.findValid('does-not-exist-123456789')).toBeNull();
    expect(await InvitationService.findValid(revoked.token)).toBeNull();
    expect(await InvitationService.findValid(accepted.token)).toBeNull();
    expect(await InvitationService.findValid(expired.token)).toBeNull();
    const row = await prisma().workspaceInvitation.findUnique({where: {id: expired.id}});
    expect(row?.status).toBe('EXPIRED');
  });
});

describe('InvitationService.accept', () => {
  it('answers 403 when the session e-mail differs, leaving the invitation PENDING', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const invitation = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'other@x.com'});
    await expect(InvitationService.accept(invitation.token, user.id, user.email)).rejects.toMatchObject({code: 403});
    const row = await prisma().workspaceInvitation.findUnique({where: {id: invitation.id}});
    expect(row?.status).toBe('PENDING');
    expect(await prisma().membership.count({where: {userId: user.id, workspaceId: workspace.id}})).toBe(0);
  });

  it('creates the membership with the invitation role and marks ACCEPTED, ignoring e-mail case', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser({email: 'Mixed@Case.com'});
    const invitation = await factories.createWorkspaceInvitation({
      workspaceId: workspace.id,
      email: 'mixed@case.com',
      role: 'ADMIN',
    });
    await InvitationService.accept(invitation.token, user.id, user.email);
    const membership = await prisma().membership.findUnique({
      where: {userId_workspaceId: {userId: user.id, workspaceId: workspace.id}},
    });
    expect(membership?.role).toBe('ADMIN');
    const row = await prisma().workspaceInvitation.findUnique({where: {id: invitation.id}});
    expect(row?.status).toBe('ACCEPTED');
    expect(row?.acceptedAt).toBeInstanceOf(Date);
  });

  it('can only be used once', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const invitation = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: user.email});
    await InvitationService.accept(invitation.token, user.id, user.email);
    await expect(InvitationService.accept(invitation.token, user.id, user.email)).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('never changes the role of an existing member, in either direction', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    await prisma().membership.update({
      where: {userId_workspaceId: {userId: user.id, workspaceId: workspace.id}},
      data: {role: 'OWNER'},
    });
    const ownerInvite = await factories.createWorkspaceInvitation({
      workspaceId: workspace.id,
      email: user.email,
      role: 'MEMBER',
    });
    await InvitationService.accept(ownerInvite.token, user.id, user.email);

    const admin = await factories.createUser();
    await prisma().membership.create({data: {userId: admin.id, workspaceId: workspace.id, role: 'ADMIN'}});
    const demote = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: admin.email, role: 'MEMBER'});
    const demoted = await InvitationService.accept(demote.token, admin.id, admin.email);

    const member = await factories.createUser();
    await prisma().membership.create({data: {userId: member.id, workspaceId: workspace.id, role: 'MEMBER'}});
    const promote = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: member.email, role: 'ADMIN'});
    const promoted = await InvitationService.accept(promote.token, member.id, member.email);

    const roleOf = async (userId: string) =>
      (await prisma().membership.findUnique({where: {userId_workspaceId: {userId, workspaceId: workspace.id}}}))?.role;
    expect(await roleOf(user.id)).toBe('OWNER');
    expect(await roleOf(admin.id)).toBe('ADMIN');
    expect(await roleOf(member.id)).toBe('MEMBER');
    // The response reports the role the person really has, and the invitation is still consumed
    expect(demoted.role).toBe('ADMIN');
    expect(promoted.role).toBe('MEMBER');
    expect((await prisma().workspaceInvitation.findUnique({where: {id: promote.id}}))?.status).toBe('ACCEPTED');
  });

  it('never grants OWNER even when the stored role is OWNER', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const invitation = await factories.createWorkspaceInvitation({
      workspaceId: workspace.id,
      email: user.email,
      role: 'OWNER',
    });
    await InvitationService.accept(invitation.token, user.id, user.email);
    const membership = await prisma().membership.findUnique({
      where: {userId_workspaceId: {userId: user.id, workspaceId: workspace.id}},
    });
    expect(membership?.role).toBe('MEMBER');
  });

  it('invalidates the cached access of the user', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const key = Keys.Membership.access(user.id, workspace.id);
    await redis.set(key, 'false', 'EX', 60);
    const invitation = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: user.email});
    await InvitationService.accept(invitation.token, user.id, user.email);
    expect(await redis.get(key)).toBeNull();
  });

  it('lets exactly one of two concurrent acceptances win', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const user = await factories.createUser();
    const invitation = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: user.email});
    const results = await Promise.allSettled([
      InvitationService.accept(invitation.token, user.id, user.email),
      InvitationService.accept(invitation.token, user.id, user.email),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
  });
});

describe('InvitationService hardening', () => {
  it('refuses a claim whose token was rotated after the invitation was read', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace();
    const guest = await factories.createUser();
    const invitation = await InvitationService.create(workspace.id, user.id, guest.email, 'MEMBER');
    const realFindValid = InvitationService.findValid.bind(InvitationService);
    const spy = vi.spyOn(InvitationService, 'findValid').mockImplementation(async token => {
      const found = await realFindValid(token);
      // The admin renews the link between the read and the claim
      await InvitationService.create(workspace.id, user.id, guest.email, 'MEMBER');
      return found;
    });
    try {
      await expect(InvitationService.accept(invitation.token, guest.id, guest.email)).rejects.toMatchObject({code: 404});
    } finally {
      spy.mockRestore();
    }
    expect(await prisma().membership.count({where: {userId: guest.id, workspaceId: workspace.id}})).toBe(0);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: invitation.id}}))?.status).toBe('PENDING');
  });

  it('refuses to create an invitation in a disabled workspace', async () => {
    const {user, workspace} = await factories.createUserWithWorkspace({}, {disabled: true});
    await expect(InvitationService.create(workspace.id, user.id, 'a@b.com', 'MEMBER')).rejects.toMatchObject({code: 403});
    expect(await prisma().workspaceInvitation.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('treats invitations of a disabled workspace as invalid for lookup, accept and signup', async () => {
    const {workspace} = await factories.createUserWithWorkspace({}, {disabled: true});
    const user = await factories.createUser();
    const invitation = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: user.email});
    expect(await InvitationService.findValid(invitation.token)).toBeNull();
    await expect(InvitationService.accept(invitation.token, user.id, user.email)).rejects.toMatchObject({code: 404});
    await expect(
      prisma().$transaction(tx => InvitationService.acceptForNewUser(tx, invitation.token, user.id, user.email)),
    ).rejects.toMatchObject({code: 404});
    expect(await prisma().membership.count({where: {userId: user.id, workspaceId: workspace.id}})).toBe(0);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: invitation.id}}))?.status).toBe('PENDING');
  });
});
