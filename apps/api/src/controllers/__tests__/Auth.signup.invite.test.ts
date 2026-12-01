import type {Request, Response} from 'express';
import {describe, expect, it, vi} from 'vitest';

// DISABLE_SIGNUPS is read when constants.ts is evaluated, so set it before any import.
vi.hoisted(() => {
  process.env.DISABLE_SIGNUPS = 'true';
});

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {Auth} from '../Auth.js';

const prisma = () => getPrismaClient();

interface Outcome {
  body?: {success: boolean; data?: unknown};
  error?: unknown;
}

function signup(body: Record<string, unknown>): Promise<Outcome> {
  return new Promise(resolve => {
    const res = {
      cookie() {
        return res;
      },
      json(b: Outcome['body']) {
        resolve({body: b});
        return res;
      },
    } as unknown as Response;
    const req = {body, ip: 'test-ip', socket: {}} as unknown as Request;
    void new Auth().signup(req, res, (error?: unknown) => resolve({error}));
  });
}

const DISABLED = 'New user signups are currently disabled';
const INVALID = 'This invitation is invalid or has expired';

// A closed install always has at least one user.
async function closedInstall() {
  return factories.createUserWithWorkspace();
}

describe('POST /auth/signup with DISABLE_SIGNUPS=true', () => {
  it('stays closed without an invitation', async () => {
    await closedInstall();
    const out = await signup({email: 'new@x.com', password: 'secret123'});
    expect(out.body).toEqual({success: false, data: DISABLED});
    expect(await prisma().user.count({where: {email: 'new@x.com'}})).toBe(0);
  });

  it('creates account, membership and marks ACCEPTED for a valid invitation (e-mail case-insensitive)', async () => {
    const {workspace} = await closedInstall();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'guest@x.com', role: 'ADMIN'});
    const out = await signup({email: 'Guest@X.com', password: 'secret123', inviteToken: inv.token});
    expect(out.body?.success).toBe(true);
    const user = await prisma().user.findFirst({where: {email: {equals: 'guest@x.com', mode: 'insensitive'}}});
    expect(user).not.toBeNull();
    const membership = await prisma().membership.findUnique({
      where: {userId_workspaceId: {userId: user!.id, workspaceId: workspace.id}},
    });
    expect(membership?.role).toBe('ADMIN');
    const row = await prisma().workspaceInvitation.findUnique({where: {id: inv.id}});
    expect(row?.status).toBe('ACCEPTED');
    expect(row?.acceptedAt).toBeInstanceOf(Date);
  });

  it('blocks a valid invitation used with a different e-mail and keeps it PENDING', async () => {
    const {workspace} = await closedInstall();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'guest@x.com'});
    const out = await signup({email: 'attacker@x.com', password: 'secret123', inviteToken: inv.token});
    expect(out.body?.success).toBe(false);
    expect(await prisma().user.count({where: {email: 'attacker@x.com'}})).toBe(0);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: inv.id}}))?.status).toBe('PENDING');
  });

  it.each(['REVOKED', 'ACCEPTED', 'EXPIRED'] as const)('blocks a %s invitation', async status => {
    const {workspace} = await closedInstall();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'guest@x.com', status});
    const out = await signup({email: 'guest@x.com', password: 'secret123', inviteToken: inv.token});
    expect(out.body?.success).toBe(false);
    expect(await prisma().user.count({where: {email: 'guest@x.com'}})).toBe(0);
  });

  it('blocks an expired PENDING invitation', async () => {
    const {workspace} = await closedInstall();
    const inv = await factories.createWorkspaceInvitation({
      workspaceId: workspace.id,
      email: 'guest@x.com',
      expiresAt: new Date(Date.now() - 1000),
    });
    const out = await signup({email: 'guest@x.com', password: 'secret123', inviteToken: inv.token});
    expect(out.body).toEqual({success: false, data: INVALID});
    expect(await prisma().user.count({where: {email: 'guest@x.com'}})).toBe(0);
  });

  it('blocks an unknown token', async () => {
    await closedInstall();
    const out = await signup({email: 'guest@x.com', password: 'secret123', inviteToken: 'unknownunknownunknown123'});
    expect(out.body).toEqual({success: false, data: INVALID});
  });

  it('does not let an invite holder take over an existing account', async () => {
    const {workspace} = await closedInstall();
    const victim = await factories.createUser({email: 'victim@x.com', password: 'victim-pass'});
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'victim@x.com'});
    const out = await signup({email: 'victim@x.com', password: 'attacker-pass', inviteToken: inv.token});
    expect(out.body?.success).toBe(false);
    const after = await prisma().user.findUnique({where: {id: victim.id}});
    expect(after?.password).toBe(victim.password);
    expect(await prisma().membership.count({where: {userId: victim.id, workspaceId: workspace.id}})).toBe(0);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: inv.id}}))?.status).toBe('PENDING');
  });

  it('lets exactly one of two simultaneous signups with the same token succeed', async () => {
    const {workspace} = await closedInstall();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'guest@x.com'});
    const outs = await Promise.all([
      signup({email: 'guest@x.com', password: 'secret123', inviteToken: inv.token}),
      signup({email: 'GUEST@x.com', password: 'secret123', inviteToken: inv.token}),
    ]);
    expect(outs.filter(o => o.body?.success === true)).toHaveLength(1);
    expect(await prisma().user.count({where: {email: {equals: 'guest@x.com', mode: 'insensitive'}}})).toBe(1);
    expect(await prisma().membership.count({where: {workspaceId: workspace.id}})).toBe(2);
  });

  it('leaves no account behind when the acceptance fails (atomic)', async () => {
    const {workspace} = await closedInstall();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'guest@x.com'});
    // Remove the workspace between validation and the transaction: the membership insert fails.
    const {InvitationService} = await import('../../services/InvitationService.js');
    const original = InvitationService.acceptForNewUser.bind(InvitationService);
    const spy = vi.spyOn(InvitationService, 'acceptForNewUser').mockImplementation(async (...args) => {
      await original(...args);
      throw new Error('boom');
    });
    const out = await signup({email: 'guest@x.com', password: 'secret123', inviteToken: inv.token}).catch(e => ({error: e}));
    spy.mockRestore();
    expect(out.body?.success).not.toBe(true);
    expect(await prisma().user.count({where: {email: 'guest@x.com'}})).toBe(0);
    expect((await prisma().workspaceInvitation.findUnique({where: {id: inv.id}}))?.status).toBe('PENDING');
  });
});
