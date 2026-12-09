/** OpenReply `__tests__/reports.test.ts` (3 cases) plus the share-link rules (task B2). */
import {describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {buildReportUrl, generateReportShareSlug, getReportBySlug, isReportBranded, updateReportShare} from '../ReportPage.js';

const prisma = getPrismaClient();
const now = new Date('2026-12-15T15:00:00Z');

async function scene() {
  const {workspace} = await factories.createUserWithWorkspace();
  await prisma.workspace.update({where: {id: workspace.id}, data: {name: 'Acme Studio'}});
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform: 'INSTAGRAM', platformUserId: '1784', username: 'acme'}});
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: workspace.id,
      name: 'Product Link Drop',
      description: 'Product link request',
      triggerType: 'INSTAGRAM',
      enabled: true,
      triggerConfig: {socialAccountId: account.id, sources: ['COMMENT'], commentScope: {type: 'POST', mediaId: '123'}, match: {mode: 'WHOLE_WORD', keywords: ['LINK', 'SHOP']}},
      reportShareSlug: 'report_123',
    },
  });
  const link = await prisma.trackedLink.create({data: {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id, slug: 'tracked_123', destinationUrl: 'https://www.example.com/product'}});
  let n = 0;
  const log = (status: string, keyword: string | null, createdAt = now) =>
    prisma.dmLog.create({data: {workspaceId: workspace.id, workflowId: workflow.id, socialAccountId: account.id, commenterId: `private-${n}`, commenterName: 'secret_user', commentText: 'private comment', commentId: `c${n++}`, status: status as never, matchedKeyword: keyword, errorMessage: 'private error', createdAt}});
  return {workspace, account, workflow, link, log};
}

describe('campaign reports', () => {
  it('builds an unbranded report without private log data', async () => {
    const s = await scene();
    for (let i = 0; i < 14; i++) await s.log('SENT', 'LINK');
    for (let i = 0; i < 6; i++) await s.log('SENT', 'SHOP');
    await s.log('FAILED', null);
    await s.log('SKIPPED_RATE_LIMIT', null);
    await s.log('SKIPPED_DEDUP', null);
    for (let i = 0; i < 10; i++) await prisma.linkClick.create({data: {workspaceId: s.workspace.id, workflowId: s.workflow.id, socialAccountId: s.account.id, trackedLinkId: s.link.id, recipientHash: `recipient_${i}`, ipHash: `ip_${i}`, createdAt: now}});
    await prisma.linkClick.create({data: {workspaceId: s.workspace.id, workflowId: s.workflow.id, socialAccountId: s.account.id, trackedLinkId: s.link.id, recipientHash: 'recipient_0', ipHash: 'other', createdAt: now}});
    for (const ip of ['ip_legacy_a', 'ip_legacy_b']) await prisma.linkClick.create({data: {workspaceId: s.workspace.id, workflowId: s.workflow.id, socialAccountId: s.account.id, trackedLinkId: s.link.id, ipHash: ip, createdAt: now}});

    const report = await getReportBySlug('report_123', {now, timeZone: 'UTC'});
    expect(report).toMatchObject({
      shareSlug: 'report_123',
      branded: false,
      workspace: {name: 'Acme Studio'},
      campaign: {name: 'Product Link Drop', instagramUsername: 'acme', keywords: ['LINK', 'SHOP'], isActive: true},
      metrics: {sent: 20, skipped: 2, failed: 1, clicks: 12, ctr: 60},
      topKeywords: [{keyword: 'LINK', count: 14}, {keyword: 'SHOP', count: 6}],
      trackedLinks: [{destinationHost: 'example.com', clicks: 12}],
    });
    expect(report!.daily).toHaveLength(7);
    expect(report!.daily.at(-1)!.clicks).toBe(12);
    const text = JSON.stringify(report);
    for (const secret of ['private', 'secret_user', 'tracked_123', 'https://www.example.com/product']) expect(text).not.toContain(secret);
    expect('dmMessage' in report!.campaign).toBe(false);
  });

  it('returns null when a report slug is missing or disabled', async () => {
    const s = await scene();
    expect(await getReportBySlug('missing')).toBeNull();
    await prisma.workflow.update({where: {id: s.workflow.id}, data: {reportShareEnabled: false}});
    expect(await getReportBySlug('report_123')).toBeNull();
  });

  it('builds report URLs and branding flags', () => {
    expect(buildReportUrl('abc123', 'https://app.example.com/')).toBe('https://app.example.com/reports/abc123');
    expect(isReportBranded()).toBe(false);
    expect(generateReportShareSlug()).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(generateReportShareSlug()).not.toBe(generateReportShareSlug());
  });
});

describe('report sharing', () => {
  it('creates the slug on demand, keeps it, turns the link off and rotates it', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    const workflow = await prisma.workflow.create({data: {workspaceId: workspace.id, name: 'W', triggerType: 'INSTAGRAM'}});
    const first = await updateReportShare(workspace.id, workflow.id, {enabled: true});
    expect(first.reportShareSlug).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(first.reportShareEnabled).toBe(true);
    expect((await updateReportShare(workspace.id, workflow.id, {enabled: true})).reportShareSlug).toBe(first.reportShareSlug);
    expect((await updateReportShare(workspace.id, workflow.id, {enabled: false})).reportShareEnabled).toBe(false);
    expect(await getReportBySlug(first.reportShareSlug!)).toBeNull();
    const rotated = await updateReportShare(workspace.id, workflow.id, {enabled: true, regenerate: true});
    expect(rotated.reportShareSlug).not.toBe(first.reportShareSlug);
  });

  it('refuses another workspace, and a workflow that is not an Instagram automation', async () => {
    const a = await factories.createUserWithWorkspace();
    const b = await factories.createUserWithWorkspace();
    const wf = await prisma.workflow.create({data: {workspaceId: a.workspace.id, name: 'W', triggerType: 'INSTAGRAM'}});
    const email = await prisma.workflow.create({data: {workspaceId: a.workspace.id, name: 'E', triggerType: 'EVENT'}});
    await expect(updateReportShare(b.workspace.id, wf.id, {enabled: true})).rejects.toMatchObject({code: 404});
    await expect(updateReportShare(a.workspace.id, email.id, {enabled: true})).rejects.toMatchObject({code: 404});
  });
});
