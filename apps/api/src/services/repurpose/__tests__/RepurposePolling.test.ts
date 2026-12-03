/** TryPost `PollingTest` and `AccountHealthTest`: what the poll records, skips and backs off from; the sweep; the account reconcile. */
import {describe, expect, it} from 'vitest';

import {REPURPOSE_BACKOFF_MINUTES, REPURPOSE_POLL_INTERVAL_MINUTES} from '../../../app/constants.js';
import {registerRepurposeHandlers, resetRepurposeHandlers} from '../../../jobs/repurpose-processor.js';
import {processStage6Job} from '../../../jobs/stage6-processors.js';
import {stage6Schedules} from '../../Stage6Queues.js';
import {pollSource, pollSweep} from '../RepurposeJobs.js';
import {reconcileRepurposes} from '../RepurposeAccountSync.js';
import {SourceFetchError, type SourceMedia} from '../SourceFetchers.js';
import {channel, makeRepurpose, prisma, recordRepurposeQueue, reel, scene} from './support';

const NOW = new Date('2026-12-03T12:00:00Z');
const minutes = (date: Date | null) => Math.round((date!.getTime() - NOW.getTime()) / 60_000);
const media = (id: string, over: Partial<SourceMedia> = {}): SourceMedia => ({id, format: 'reel', downloadUrl: `https://cdn.example.com/${id}.mp4`, caption: `caption ${id}`, permalink: `https://ig/${id}`, createdAt: new Date('2026-12-03T11:00:00Z'), ...over});
const deps = (rows: SourceMedia[] | Error) => ({now: () => NOW, fetcher: () => ({fetch: async () => { if (rows instanceof Error) throw rows; return rows; }})});

async function active(over: Record<string, unknown> = {}, sourceOver: Record<string, unknown> = {}) {
  const s = await scene();
  const source = await channel(s.workspace.id, 'INSTAGRAM', sourceOver);
  const target = await channel(s.workspace.id);
  const rep = await makeRepurpose(s.workspace.id, s.user.id, source.id, {status: 'active', activatedAt: new Date('2026-12-03T00:00:00Z'), destinations: [reel(target.id)], ...over});
  return {s, source, target, rep};
}

describe('pollSource', () => {
  it('a new video of the watched format creates a pending item and queues processing; polling twice logs and queues it once', async () => {
    const queued = recordRepurposeQueue();
    const {source, rep} = await active();
    await pollSource(source.id, deps([media('m1')]));
    await pollSource(source.id, deps([media('m1')]));
    const items = await prisma.repurposeItem.findMany({where: {repurposeId: rep.id}});
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({sourceMediaId: 'm1', status: 'pending', sourcePermalink: 'https://ig/m1'});
    const jobs = queued.filter(job => job.name === 'process-item');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toMatchObject({itemId: items[0]!.id, downloadUrl: 'https://cdn.example.com/m1.mp4', caption: 'caption m1'});
    expect(jobs[0]!.opts.jobId).toBe(`repurpose-item-${items[0]!.id}`);
    const after = await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}});
    expect(after).toMatchObject({lastError: null});
    expect(minutes(after.nextPollAt)).toBe(REPURPOSE_POLL_INTERVAL_MINUTES);
  });

  it('ignores a format it does not watch, videos before the watermark, and videos without a url are skipped with the reason', async () => {
    const queued = recordRepurposeQueue();
    const {source, rep} = await active();
    await pollSource(source.id, deps([media('v', {format: 'video'}), media('old', {createdAt: new Date('2026-12-02T00:00:00Z')}), media('nourl', {downloadUrl: null}), media('img', {format: null})]));
    const items = await prisma.repurposeItem.findMany({where: {repurposeId: rep.id}});
    expect(items.map(i => [i.sourceMediaId, i.status, i.reason])).toEqual([['nourl', 'skipped', 'media_url_missing']]);
    expect(queued).toHaveLength(0);
  });

  it('two repurposes on one account share one round of calls', async () => {
    recordRepurposeQueue();
    const {s, source, target} = await active();
    await makeRepurpose(s.workspace.id, s.user.id, source.id, {sourceFormat: 'video', status: 'active', activatedAt: new Date('2026-12-03T00:00:00Z'), destinations: [reel(target.id)]});
    let calls = 0;
    const seen: unknown[] = [];
    await pollSource(source.id, {now: () => NOW, fetcher: () => ({fetch: async (_a, since, formats) => { calls += 1; seen.push(since, [...formats].sort()); return [media('a'), media('b', {format: 'video'})]; }})});
    expect(calls).toBe(1);
    expect(seen[1]).toEqual(['reel', 'video']);
    expect(await prisma.repurposeItem.count({where: {repurpose: {sourceSocialAccountId: source.id}}})).toBe(2);
  });

  it('media Plunk published itself is skipped (no loop), but another workspace publishing the same id does not skip ours; a post imported from the network does not count', async () => {
    const queued = recordRepurposeQueue();
    const {s, source, rep} = await active();
    const other = await scene();
    await prisma.post.create({data: {workspaceId: s.workspace.id, status: 'published', origin: 'plunk', platformPostId: 'ours'}});
    await prisma.post.create({data: {workspaceId: other.workspace.id, status: 'published', origin: 'plunk', platformPostId: 'theirs'}});
    await prisma.post.create({data: {workspaceId: s.workspace.id, status: 'published', origin: 'network', platformPostId: 'imported'}});
    await pollSource(source.id, deps([media('ours'), media('theirs'), media('imported')]));
    const items = await prisma.repurposeItem.findMany({where: {repurposeId: rep.id}, orderBy: {sourceMediaId: 'asc'}});
    expect(items.map(i => [i.sourceMediaId, i.status, i.reason])).toEqual([['imported', 'pending', null], ['ours', 'skipped', 'published_via_plunk'], ['theirs', 'pending', null]]);
    expect(queued).toHaveLength(2);
  });

  it('an api error is recorded on every repurpose of the account; a rate limited source backs off instead of retrying next tick; tokens never land in the error', async () => {
    recordRepurposeQueue();
    const {s, source, target, rep} = await active();
    const second = await makeRepurpose(s.workspace.id, s.user.id, source.id, {sourceFormat: 'story', status: 'active', activatedAt: new Date(), destinations: [reel(target.id)]});
    await pollSource(source.id, deps(new SourceFetchError('Graph answered 500 access_token=EAAB123secret', false)));
    for (const id of [rep.id, second.id]) {
      const row = await prisma.repurpose.findUniqueOrThrow({where: {id}});
      expect(row.lastError).toContain('Graph answered 500');
      expect(row.lastError).not.toContain('EAAB123secret');
      expect(minutes(row.nextPollAt)).toBe(REPURPOSE_POLL_INTERVAL_MINUTES);
    }
    await pollSource(source.id, deps(new SourceFetchError('limit', true)));
    expect(minutes((await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).nextPollAt)).toBe(REPURPOSE_BACKOFF_MINUTES);
  });

  it('a disconnected source is not polled and the poll reschedules without erasing the recorded error', async () => {
    const {source, rep} = await active({lastError: 'earlier'}, {status: 'TOKEN_EXPIRED'});
    let called = false;
    await pollSource(source.id, {now: () => NOW, fetcher: () => ({fetch: async () => { called = true; return []; }})});
    expect(called).toBe(false);
    const row = await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}});
    expect(row.lastError).toBe('earlier');
    expect(minutes(row.nextPollAt)).toBe(REPURPOSE_POLL_INTERVAL_MINUTES);
  });

  it('a story file is looked up only for a new story; one confirmed gone is skipped; a rate limited lookup backs off and keeps the story for the next poll', async () => {
    const queued = recordRepurposeQueue();
    const {source, rep} = await active({sourceFormat: 'story'});
    let lookups = 0;
    const story = (id: string, url: string | null | Error): SourceMedia => media(id, {format: 'story', downloadUrl: null, resolveDownloadUrl: async () => { lookups += 1; if (url instanceof Error) throw url; return url; }});
    await pollSource(source.id, deps([story('s1', 'https://cdn.example.com/s1.mp4'), story('s2', null)]));
    expect((await prisma.repurposeItem.findMany({where: {repurposeId: rep.id}, orderBy: {sourceMediaId: 'asc'}})).map(i => [i.sourceMediaId, i.status, i.reason])).toEqual([['s1', 'pending', null], ['s2', 'skipped', 'media_url_missing']]);
    expect(queued).toHaveLength(1);
    lookups = 0;
    await pollSource(source.id, deps([story('s1', 'x'), story('s2', 'x')]));
    expect(lookups).toBe(0);
    await pollSource(source.id, deps([story('s3', new SourceFetchError('rate', true))]));
    expect(await prisma.repurposeItem.count({where: {repurposeId: rep.id, sourceMediaId: 's3'}})).toBe(0);
    expect(minutes((await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).nextPollAt)).toBe(REPURPOSE_BACKOFF_MINUTES);
  });

  it('an item left pending by a lost job is queued again after 30 minutes; one just queued is not', async () => {
    const queued = recordRepurposeQueue();
    const {source, rep} = await active();
    await pollSource(source.id, deps([media('m1')]));
    queued.length = 0;
    await pollSource(source.id, deps([media('m1')]));
    expect(queued).toHaveLength(0);
    await prisma.repurposeItem.updateMany({where: {repurposeId: rep.id}, data: {createdAt: new Date(NOW.getTime() - 31 * 60_000)}});
    await pollSource(source.id, deps([media('m1')]));
    expect(queued).toHaveLength(1);
  });
});

describe('the sweep', () => {
  it('queues one job per due source account, not per repurpose; not one that is not due, orphaned, or not active', async () => {
    const queued = recordRepurposeQueue();
    const {s, source, target} = await active({nextPollAt: null});
    await makeRepurpose(s.workspace.id, s.user.id, source.id, {sourceFormat: 'video', status: 'active', destinations: [reel(target.id)]});
    const later = await channel(s.workspace.id);
    await makeRepurpose(s.workspace.id, s.user.id, later.id, {status: 'active', nextPollAt: new Date(Date.now() + 3_600_000)});
    await makeRepurpose(s.workspace.id, s.user.id, null, {status: 'active'});
    await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id)).id, {status: 'paused'});
    await pollSweep();
    const mine = queued.filter(job => job.data.socialAccountId === source.id);
    expect(mine).toHaveLength(1);
    expect(queued.some(job => job.data.socialAccountId === later.id)).toBe(false);
    expect(mine[0]!.opts.jobId).toBe(`repurpose-poll-${source.id}`);
  });

  it('runs every five minutes on the repurpose queue through the registered handlers', async () => {
    expect(stage6Schedules().find(sch => sch.jobId === 'repurpose-poll-repeatable')).toMatchObject({pattern: '*/5 * * * *'});
    resetRepurposeHandlers();
    registerRepurposeHandlers();
    const queued = recordRepurposeQueue();
    const {source} = await active({nextPollAt: null});
    await processStage6Job('repurpose', {data: {kind: 'poll-sweep'}} as never);
    expect(queued.some(job => job.data.socialAccountId === source.id)).toBe(true);
  });
});

describe('account health (reconcile)', () => {
  it('a source going away or not connected pauses an active repurpose; a draft or a user pause is left alone', async () => {
    const {s, source, rep, target} = await active();
    const draft = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id, 'INSTAGRAM', {status: 'TOKEN_EXPIRED'})).id, {destinations: [reel(target.id)]});
    const userPaused = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id, 'INSTAGRAM', {status: 'TOKEN_EXPIRED'})).id, {status: 'paused', destinations: [reel(target.id)]});
    await prisma.socialAccount.update({where: {id: source.id}, data: {status: 'TOKEN_EXPIRED'}});
    await reconcileRepurposes();
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).toMatchObject({status: 'paused', pausedReason: 'source_unavailable'});
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: draft.id}})).toMatchObject({status: 'draft', pausedReason: null});
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: userPaused.id}})).toMatchObject({status: 'paused', pausedReason: null});
  });

  it('deleting the source keeps the repurpose and its history, and pauses it as source removed; picking a new source and resuming starts from now', async () => {
    const {s, source, rep} = await active();
    await prisma.repurposeItem.create({data: {repurposeId: rep.id, sourceMediaId: 'h', status: 'published'}});
    await prisma.socialAccount.delete({where: {id: source.id}});
    await reconcileRepurposes();
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).toMatchObject({status: 'paused', pausedReason: 'source_removed', sourceSocialAccountId: null});
    expect(await prisma.repurposeItem.count({where: {repurposeId: rep.id}})).toBe(1);
    const {resumeRepurpose, updateRepurpose} = await import('../Repurposes.js');
    await expect(resumeRepurpose(s.workspace.id, rep.id)).rejects.toThrow();
    const fresh = await channel(s.workspace.id);
    await updateRepurpose(s.workspace.id, rep.id, {source_social_account_id: fresh.id});
    expect((await resumeRepurpose(s.workspace.id, rep.id)).status).toBe('active');
  });

  it('a source that is connected again resumes a system pause from now; a repurpose with no destinations left is not resumed', async () => {
    const {source, rep, target, s} = await active();
    await prisma.socialAccount.update({where: {id: source.id}, data: {status: 'TOKEN_EXPIRED'}});
    await reconcileRepurposes();
    await prisma.socialAccount.update({where: {id: source.id}, data: {status: 'CONNECTED'}});
    await reconcileRepurposes();
    const resumed = await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}});
    expect(resumed).toMatchObject({status: 'active', pausedReason: null});
    expect(resumed.activatedAt!.getTime()).toBeGreaterThan(new Date('2026-12-03T00:00:00Z').getTime());
    const lone = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id)).id, {status: 'paused', pausedReason: 'source_unavailable', destinations: []});
    await reconcileRepurposes();
    expect((await prisma.repurpose.findUniqueOrThrow({where: {id: lone.id}})).status).toBe('paused');
    void target;
  });

  it('deleting a destination prunes it; the last one going pauses an active repurpose, a draft is not paused', async () => {
    const {s, rep, target} = await active();
    const extra = await channel(s.workspace.id);
    await prisma.repurpose.update({where: {id: rep.id}, data: {destinations: [reel(target.id), reel(extra.id)]}});
    const draft = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id)).id, {destinations: [reel(extra.id)]});
    await prisma.socialAccount.delete({where: {id: extra.id}});
    await reconcileRepurposes();
    expect(((await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).destinations as unknown[]).length).toBe(1);
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).toMatchObject({status: 'active'});
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: draft.id}})).toMatchObject({status: 'draft', destinations: []});
    await prisma.socialAccount.delete({where: {id: target.id}});
    await reconcileRepurposes();
    expect(await prisma.repurpose.findUniqueOrThrow({where: {id: rep.id}})).toMatchObject({status: 'paused', pausedReason: 'no_destinations', destinations: []});
  });
});
