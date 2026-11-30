import type {Request, Response} from 'express';
import {describe, expect, it, vi} from 'vitest';

vi.hoisted(() => {
  process.env.DISABLE_SIGNUPS = 'false';
});

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {Auth} from '../Auth.js';

function signup(body: Record<string, unknown>): Promise<{success?: boolean; data?: unknown; error?: unknown}> {
  return new Promise(resolve => {
    const res = {
      cookie() {
        return res;
      },
      json(b: {success: boolean; data?: unknown}) {
        resolve(b);
        return res;
      },
    } as unknown as Response;
    void new Auth().signup({body, ip: 'test-ip', socket: {}} as unknown as Request, res, (error?: unknown) =>
      resolve({error}),
    );
  });
}

describe('POST /auth/signup with DISABLE_SIGNUPS=false', () => {
  it('keeps creating accounts without an invitation', async () => {
    await factories.createUserWithWorkspace();
    const out = await signup({email: 'open@x.com', password: 'secret123'});
    expect(out.success).toBe(true);
    expect(await getPrismaClient().user.count({where: {email: 'open@x.com'}})).toBe(1);
  });

  it('still joins the workspace when a valid invitation is supplied', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'open2@x.com'});
    const out = await signup({email: 'open2@x.com', password: 'secret123', inviteToken: inv.token});
    expect(out.success).toBe(true);
    expect(await getPrismaClient().membership.count({where: {workspaceId: workspace.id}})).toBe(2);
  });

  it('refuses a mismatched invitation instead of silently dropping it', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const inv = await factories.createWorkspaceInvitation({workspaceId: workspace.id, email: 'a@x.com'});
    const out = await signup({email: 'b@x.com', password: 'secret123', inviteToken: inv.token});
    expect(out.success).toBe(false);
  });
});
