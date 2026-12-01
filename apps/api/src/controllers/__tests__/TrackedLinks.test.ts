import {Server} from '@overnightjs/core';
import request from 'supertest';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {API_URI} from '../../app/constants.js';
import {prisma as apiPrisma} from '../../database/prisma.js';
import {
  buildInstagramTrackedUrl,
  createInstagramTrackedLinks,
  listInstagramTrackedLinks,
} from '../../services/social/InstagramTrackedLinkService.js';
import {TrackedLinks} from '../TrackedLinks.js';

class TestServer extends Server {
  constructor() {
    super();
    this.addControllers(new TrackedLinks());
  }

  get handler() {
    return this.app;
  }
}

const app = new TestServer().handler;
const prisma = getPrismaClient();

async function scope() {
  const {workspace} = await factories.createUserWithWorkspace();
  const workflow = await prisma.workflow.create({
    data: {workspaceId: workspace.id, name: 'Instagram', triggerType: 'INSTAGRAM'},
  });
  const account = await prisma.socialAccount.create({
    data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '17841400000000001'},
  });
  return {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id};
}

async function version(input: Awaited<ReturnType<typeof scope>>, number: number, urls: string[]) {
  return prisma.$transaction(async tx => {
    const v = await tx.workflowVersion.create({data: {workflowId: input.workflowId, number, entryConfig: {}}});
    const key = {...input, workflowVersionId: v.id};
    const links = await createInstagramTrackedLinks(tx, {
      ...key,
      links: urls.map((url, i) => ({url, label: `Link ${i + 1}`})),
    });
    return {key, links};
  });
}

const path = (link: {slug: string}, recipientId?: string) => {
  const url = new URL(buildInstagramTrackedUrl(link.slug, recipientId));
  return `/r/${link.slug}${url.search}`;
};

describe('Instagram tracked links', () => {
  afterEach(() => vi.restoreAllMocks());

  it('preserves button order with tied timestamps and preserves the old destination on republish', async () => {
    const input = await scope();
    const v1 = await version(input, 1, ['https://example.com/old', 'http://example.org/second']);
    await prisma.trackedLink.updateMany({where: {workflowVersionId: v1.key.workflowVersionId}, data: {createdAt: new Date(0)}});
    const v2 = await version(input, 2, ['https://example.com/new']);

    expect((await listInstagramTrackedLinks(prisma, v1.key)).map(link => link.slug)).toEqual(v1.links.map(link => link.slug));
    expect(v2.links[0]!.slug).not.toBe(v1.links[0]!.slug);
    expect(buildInstagramTrackedUrl(v1.links[0]!.slug)).toBe(`${API_URI.replace(/\/+$/, '')}/r/${v1.links[0]!.slug}`);
    expect((await request(app).get(path(v1.links[0]!))).headers.location).toBe('https://example.com/old');
    expect((await request(app).get(path(v2.links[0]!))).headers.location).toBe('https://example.com/new');
  });

  it.each(['javascript:alert(1)', '//example.com/x', 'not a url', 'https://user:pass@example.com/'])(
    'rolls back publication for invalid destination %s',
    async url => {
      const input = await scope();
      await expect(version(input, 1, ['https://example.com/valid', url])).rejects.toMatchObject({code: 400});
      expect(await prisma.workflowVersion.count({where: {workflowId: input.workflowId}})).toBe(0);
      expect(await prisma.trackedLink.count({where: {workflowId: input.workflowId}})).toBe(0);
    },
  );

  it('returns 404 for an unknown slug', async () => {
    expect((await request(app).get('/r/unknown')).status).toBe(404);
    expect(await prisma.linkClick.count()).toBe(0);
  });

  it('records one click per signed recipient, including concurrent clicks, with an IP fallback', async () => {
    const {links: [link], key} = await version(await scope(), 1, ['https://example.com/']);
    const hit = (recipient?: string) =>
      request(app).get(path(link!, recipient)).set('User-Agent', 'vitest').set('Referer', 'https://instagram.com/some/path?secret=1');
    const results = await Promise.all([hit('1234'), hit('1234'), hit('1234')]);
    for (const result of results) expect(result.status).toBe(302);

    let clicks = await prisma.linkClick.findMany({where: {trackedLinkId: link!.id}});
    expect(clicks).toHaveLength(1);
    expect(clicks[0]).toMatchObject({
      workspaceId: key.workspaceId,
      workflowId: key.workflowId,
      socialAccountId: key.socialAccountId,
      userAgent: 'vitest',
      referrer: 'https://instagram.com',
      recipientHash: expect.any(String),
      ipHash: expect.any(String),
    });
    await Promise.all([hit('5678'), hit(), hit()]);
    clicks = await prisma.linkClick.findMany({where: {trackedLinkId: link!.id}});
    expect(clicks).toHaveLength(3);
    expect(clicks.filter(click => click.recipientHash === null)).toHaveLength(1);
  });

  it('ignores tampered and cross-account tokens and keeps version lookups scoped', async () => {
    const a = await scope();
    const b = await scope();
    const first = await version(a, 1, ['https://example.com/a']);
    const second = await version(b, 1, ['https://example.com/b']);
    const link = first.links[0]!;
    const otherLink = second.links[0]!;
    const recipient = '17841400000000001234567890';
    const token = new URL(buildInstagramTrackedUrl(link.slug, recipient)).searchParams.get('r')!;
    const tampered = (token[0] === 'A' ? 'B' : 'A') + token.slice(1);
    expect(token).not.toContain(recipient);
    expect((await request(app).get(`/r/${link.slug}?r=${tampered}`)).status).toBe(302);
    expect((await request(app).get(`/r/${otherLink.slug}?r=${token}`)).status).toBe(302);
    expect(await listInstagramTrackedLinks(prisma, {...first.key, socialAccountId: b.socialAccountId})).toEqual([]);
    await expect(
      prisma.$transaction(tx =>
        createInstagramTrackedLinks(tx, {...first.key, socialAccountId: b.socialAccountId, links: [{url: 'https://example.com/', label: 'Link'}]}),
      ),
    ).rejects.toMatchObject({code: 404});
    const clicks = await prisma.linkClick.findMany({where: {trackedLinkId: {in: [link.id, otherLink.id]}}});
    expect(clicks).toHaveLength(2);
    expect(clicks.every(click => click.recipientHash === null)).toBe(true);
  });

  it('redirects even when persisting the click fails', async () => {
    const {links: [link]} = await version(await scope(), 1, ['https://example.com/offer']);
    vi.spyOn(apiPrisma, '$transaction').mockRejectedValueOnce(new Error('offline'));
    const response = await request(app).get(path(link!, '1234'));
    expect(response.status).toBe(302);
    expect(response.headers.location).toBe('https://example.com/offer');
    expect(await prisma.linkClick.count({where: {trackedLinkId: link!.id}})).toBe(0);
  });
});
