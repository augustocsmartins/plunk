/**
 * OpenReply `__tests__/redirect.test.ts` (3 cases) against the Plunk route. The unknown slug answers 404 here (the existing
 * Plunk contract, kept); OpenReply redirected to its home page.
 */
import {Server} from '@overnightjs/core';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {buildInstagramTrackedUrl} from '../../services/social/InstagramTrackedLinkService.js';
import {TrackedLinks} from '../TrackedLinks.js';

class TestServer extends Server {
  constructor() {
    super();
    this.addControllers(new TrackedLinks());
  }
}
const app = new TestServer().app;
const prisma = getPrismaClient();

async function link(destination = 'https://example.com/offer') {
  const {workspace} = await factories.createUserWithWorkspace();
  const workflow = await prisma.workflow.create({data: {workspaceId: workspace.id, name: 'IG', triggerType: 'INSTAGRAM'}});
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1784'}});
  const row = await prisma.trackedLink.create({data: {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id, slug: 'abc123', destinationUrl: destination}});
  return {workspace, workflow, account, row};
}

describe('tracked link redirect (OpenReply parity)', () => {
  it('logs a workspace-isolated click and redirects to the destination', async () => {
    const {workspace, workflow, account, row} = await link();
    const response = await request(app).get('/r/abc123').set('User-Agent', 'vitest').set('Referer', 'https://instagram.com/').set('X-Forwarded-For', '203.0.113.10');
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('https://example.com/offer');
    const clicks = await prisma.linkClick.findMany();
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id, trackedLinkId: row.id, userAgent: 'vitest', referrer: 'https://instagram.com'});
  });

  it('stores a valid recipient token and ignores a malformed one', async () => {
    await link();
    const token = new URL(buildInstagramTrackedUrl('abc123', 'recipient-1')).searchParams.get('r')!;
    for (const [query, stored] of [[`?r=${token}`, true], ['?r=not-a-token', false], ['', false]] as const) {
      await prisma.linkClick.deleteMany();
      const response = await request(app).get(`/r/abc123${query}`);
      expect(response.headers.location).toBe('https://example.com/offer');
      const [click] = await prisma.linkClick.findMany();
      expect(click!.recipientHash !== null).toBe(stored);
    }
  });

  it('answers an unknown slug without logging a click', async () => {
    await link();
    const response = await request(app).get('/r/missing');
    expect(response.status).toBe(404);
    expect(await prisma.linkClick.count()).toBe(0);
  });
});
