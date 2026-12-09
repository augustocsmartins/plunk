/** TryPost `RepurposeApiTest`, `ActionsTest`, `SourceInvariantsTest`, `RepurposePolicyTest`, `RepurposeModelTest` through the REST routes. */
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {SocialRepurposes} from '../../../controllers/SocialRepurposes.js';
import {appWith, asUser} from '../../rss/__tests__/support';
import {dependsOn} from '../Repurposes.js';
import {channel, makeRepurpose, prisma, reel, scene} from './support';

const app = appWith(new SocialRepurposes());
type S = Awaited<ReturnType<typeof scene>>;
const call = (s: S, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => request(app)[method](`/social/repurposes${path}`).set(asUser(s.user.id, s.workspace.id)).send(body);

async function ready(s: S, over: Record<string, unknown> = {}) {
  const source = await channel(s.workspace.id);
  const target = await channel(s.workspace.id);
  const created = await call(s, 'post', '', {source_social_account_id: source.id, destinations: [reel(target.id)], ...over});
  return {source, target, created};
}

describe('create, read, update, delete', () => {
  it('creates a draft with its source, round-trips destination meta, lists and shows it', async () => {
    const s = await scene();
    const meta = {instagram: {share_to_feed: true}};
    const dest = await channel(s.workspace.id);
    const res = await call(s, 'post', '', {source_social_account_id: (await channel(s.workspace.id)).id, source_format: 'video', publish_mode: 'draft', destinations: [reel(dest.id, {meta})]});
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({status: 'draft', source_format: 'video', publish_mode: 'draft', activated_at: null, destinations: [{social_account_id: dest.id, content_type: 'instagram_reel', meta}]});
    const shown = await call(s, 'get', `/${res.body.data.id}`);
    expect(shown.body.data.destinations[0].meta).toEqual(meta);
    expect((await call(s, 'get', '')).body.data).toHaveLength(1);
  });

  it('defaults to publishing reels; updates replace the destinations and the format; deletes', async () => {
    const s = await scene();
    const {created} = await ready(s);
    expect(created.body.data).toMatchObject({source_format: 'reel', publish_mode: 'publish'});
    const other = await channel(s.workspace.id);
    const updated = await call(s, 'put', `/${created.body.data.id}`, {source_format: 'story', publish_mode: 'draft', destinations: [reel(other.id)]});
    expect(updated.body.data).toMatchObject({source_format: 'story', publish_mode: 'draft'});
    expect(updated.body.data.destinations.map((d: {social_account_id: string}) => d.social_account_id)).toEqual([other.id]);
    expect((await call(s, 'delete', `/${created.body.data.id}`)).status).toBe(204);
    expect((await call(s, 'get', `/${created.body.data.id}`)).status).toBe(404);
  });

  it('the index pages instead of returning everything; items are paginated at the documented size', async () => {
    const s = await scene();
    const source = await channel(s.workspace.id);
    for (const format of ['reel', 'video', 'story']) await makeRepurpose(s.workspace.id, s.user.id, source.id, {sourceFormat: format});
    const first = await call(s, 'get', '?limit=2');
    expect(first.body.data).toHaveLength(2);
    expect((await call(s, 'get', `?limit=2&cursor=${first.body.nextCursor}`)).body.data).toHaveLength(1);
    const rep = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id)).id);
    await prisma.repurposeItem.createMany({data: Array.from({length: 25}, (_v, n) => ({repurposeId: rep.id, sourceMediaId: `m${n}`, status: 'published'}))});
    const items = await call(s, 'get', `/${rep.id}/items`);
    expect(items.body.data).toHaveLength(20);
    expect((await call(s, 'get', `/${rep.id}/items?cursor=${items.body.nextCursor}`)).body.data).toHaveLength(5);
  });

  it('the items carry why a video was skipped, why it failed and each replicated post status', async () => {
    const s = await scene();
    const rep = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id)).id);
    const skipped = await prisma.repurposeItem.create({data: {repurposeId: rep.id, sourceMediaId: 'a', status: 'skipped', reason: 'published_via_plunk'}});
    const done = await prisma.repurposeItem.create({data: {repurposeId: rep.id, sourceMediaId: 'b', status: 'published', sourcePermalink: 'https://ig/p'}});
    const account = await channel(s.workspace.id);
    await prisma.post.create({data: {workspaceId: s.workspace.id, socialAccountId: account.id, status: 'scheduled', repurposeItemId: done.id}});
    const items = (await call(s, 'get', `/${rep.id}/items`)).body.data as Array<{id: string; reason: string | null; posts: Array<{status: string}>; source_permalink: string | null}>;
    expect(items.find(i => i.id === skipped.id)).toMatchObject({reason: 'published_via_plunk', posts: []});
    expect(items.find(i => i.id === done.id)).toMatchObject({source_permalink: 'https://ig/p', posts: [{status: 'scheduled'}]});
  });

  it('lists the source formats a repurpose can watch', async () => {
    const s = await scene();
    const res = await call(s, 'get', '/source-formats');
    expect(res.body.data.map((f: {value: string}) => f.value)).toEqual(['reel', 'video', 'story']);
  });

  it('deleting a repurpose removes its items but keeps the posts it created', async () => {
    const s = await scene();
    const rep = await makeRepurpose(s.workspace.id, s.user.id, (await channel(s.workspace.id)).id);
    const item = await prisma.repurposeItem.create({data: {repurposeId: rep.id, sourceMediaId: 'a', status: 'published'}});
    const post = await prisma.post.create({data: {workspaceId: s.workspace.id, status: 'published', repurposeItemId: item.id}});
    await call(s, 'delete', `/${rep.id}`);
    expect(await prisma.repurposeItem.count({where: {repurposeId: rep.id}})).toBe(0);
    expect((await prisma.post.findUniqueOrThrow({where: {id: post.id}})).repurposeItemId).toBeNull();
  });
});

describe('validation and isolation', () => {
  it('a second repurpose for the same source and format is refused on create and update; another format or account is fine; keeping the pair is not a clash', async () => {
    const s = await scene();
    const {source, created} = await ready(s);
    const again = await call(s, 'post', '', {source_social_account_id: source.id});
    expect(again.status).toBe(422);
    expect(again.body.errors[0].code).toBe('source_already_used');
    const video = await call(s, 'post', '', {source_social_account_id: source.id, source_format: 'video'});
    expect(video.status).toBe(201);
    expect((await call(s, 'put', `/${video.body.data.id}`, {source_format: 'reel'})).status).toBe(422);
    expect((await call(s, 'put', `/${created.body.data.id}`, {source_social_account_id: source.id, source_format: 'reel'})).status).toBe(200);
    const second = await call(s, 'post', '', {source_social_account_id: (await channel(s.workspace.id)).id});
    expect(second.status).toBe(201);
  });

  it('the database refuses a duplicate source and format, and the same media id cannot be logged twice', async () => {
    const s = await scene();
    const source = await channel(s.workspace.id);
    const rep = await makeRepurpose(s.workspace.id, s.user.id, source.id);
    await expect(makeRepurpose(s.workspace.id, s.user.id, source.id)).rejects.toThrow();
    await prisma.repurposeItem.create({data: {repurposeId: rep.id, sourceMediaId: 'x', status: 'pending'}});
    await expect(prisma.repurposeItem.create({data: {repurposeId: rep.id, sourceMediaId: 'x', status: 'pending'}})).rejects.toThrow();
    expect(dependsOn(rep, source.id)).toBe(true);
    expect(dependsOn(rep, 'other')).toBe(false);
  });

  it('the source cannot be a destination of itself', async () => {
    const s = await scene();
    const source = await channel(s.workspace.id);
    const res = await call(s, 'post', '', {source_social_account_id: source.id, destinations: [reel(source.id)]});
    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({field: 'destinations.0.social_account_id', code: 'destination_is_source'});
  });

  it('refuses accounts of another workspace, a network we cannot read, a content type of another network, a format that cannot carry a video', async () => {
    const s = await scene();
    const other = await scene();
    const mine = await channel(s.workspace.id);
    const foreign = await channel(other.workspace.id);
    const tiktok = await channel(s.workspace.id, 'TIKTOK');
    expect((await call(s, 'post', '', {source_social_account_id: foreign.id})).body.errors[0].code).toBe('source_unavailable');
    expect((await call(s, 'post', '', {source_social_account_id: tiktok.id})).body.errors[0].code).toBe('source_unavailable');
    expect((await call(s, 'post', '', {source_social_account_id: mine.id, destinations: [reel(foreign.id)]})).body.errors[0].code).toBe('destination_unavailable');
    const dest = await channel(s.workspace.id);
    expect((await call(s, 'post', '', {source_social_account_id: mine.id, destinations: [reel(dest.id, {content_type: 'tiktok_video'})]})).status).toBe(422);
    const poll = await channel(s.workspace.id, 'THREADS');
    expect((await call(s, 'post', '', {source_social_account_id: mine.id, destinations: [reel(poll.id, {content_type: 'threads_poll'})]})).body.errors[0].code).toBe('destination_needs_video');
    expect((await call(s, 'post', '', {source_social_account_id: mine.id, source_format: 'nope'})).status).toBe(422);
  });

  it('a repurpose of another workspace is not found, and updating it is not found before any validation', async () => {
    const s = await scene();
    const other = await scene();
    const rep = await makeRepurpose(other.workspace.id, other.user.id, (await channel(other.workspace.id)).id);
    expect((await call(s, 'get', `/${rep.id}`)).status).toBe(404);
    expect((await call(s, 'put', `/${rep.id}`, {source_format: 'nope'})).status).toBe(404);
    expect((await call(s, 'post', `/${rep.id}/activate`)).status).toBe(404);
    expect((await call(s, 'get', '')).body.data.map((r: {id: string}) => r.id)).not.toContain(rep.id);
  });

  it('owners, admins and members can manage repurposes; a member who needs approval cannot', async () => {
    for (const role of ['OWNER', 'ADMIN', 'MEMBER'] as const) expect((await call(await scene(role), 'get', '')).status).toBe(200);
    const s = await scene('MEMBER');
    await prisma.membership.updateMany({where: {userId: s.user.id, workspaceId: s.workspace.id}, data: {requiresApproval: true}});
    expect((await call(s, 'get', '')).status).toBe(403);
  });
});

describe('the lifecycle', () => {
  it('activation requires a source, a connected source, a destination and the meta a destination needs; a draft may miss the meta', async () => {
    const s = await scene();
    const source = await channel(s.workspace.id);
    const empty = await call(s, 'post', '', {source_social_account_id: source.id});
    expect((await call(s, 'post', `/${empty.body.data.id}/activate`)).body.errors[0].code).toBe('destinations_required');
    const youtube = await channel(s.workspace.id, 'PINTEREST');
    const draft = await call(s, 'post', '', {source_social_account_id: (await channel(s.workspace.id)).id, destinations: [reel(youtube.id, {content_type: 'pinterest_video_pin'})]});
    expect(draft.status).toBe(201);
    const blocked = await call(s, 'post', `/${draft.body.data.id}/activate`);
    expect(blocked.status).toBe(422);
    expect(blocked.body.errors[0].field).toBe('destinations');
    const ok = await call(s, 'put', `/${draft.body.data.id}`, {destinations: [reel(youtube.id, {content_type: 'pinterest_video_pin', meta: {board_id: 'b1'}})]});
    expect(ok.status).toBe(200);
    expect((await call(s, 'post', `/${draft.body.data.id}/activate`)).body.data.status).toBe('active');
    await prisma.socialAccount.update({where: {id: source.id}, data: {status: 'TOKEN_EXPIRED'}});
    expect((await call(s, 'post', `/${empty.body.data.id}/activate`)).body.errors[0].code).toBe('source_unusable');
  });

  it('activation stamps the watermark; pausing keeps it and resuming does not move it; disabling clears it; re-activation starts fresh', async () => {
    const s = await scene();
    const {created} = await ready(s);
    const id = created.body.data.id;
    const active = (await call(s, 'post', `/${id}/activate`)).body.data;
    expect(active).toMatchObject({status: 'active', paused_reason: null});
    const stamp = active.activated_at;
    expect(stamp).not.toBeNull();
    expect((await call(s, 'post', `/${id}/pause`)).body.data).toMatchObject({status: 'paused', activated_at: stamp});
    expect((await call(s, 'post', `/${id}/resume`)).body.data).toMatchObject({status: 'active', activated_at: stamp});
    expect((await call(s, 'post', `/${id}/disable`)).body.data).toMatchObject({status: 'disabled', activated_at: null});
    expect((await call(s, 'post', `/${id}/activate`)).body.data.activated_at).not.toBeNull();
  });

  it('the api refuses a transition the interface would never offer', async () => {
    const s = await scene();
    const {created} = await ready(s);
    const id = created.body.data.id;
    for (const action of ['pause', 'resume', 'disable']) {
      const res = await call(s, 'post', `/${id}/${action}`);
      expect(res.status).toBe(422);
      expect(res.body.errors[0].field).toBe('status');
    }
    await call(s, 'post', `/${id}/activate`);
    expect((await call(s, 'post', `/${id}/activate`)).status).toBe(422);
    expect((await call(s, 'post', `/${id}/resume`)).status).toBe(422);
  });

  it('changing the watched format or the source resets the watermark of an active repurpose; repeating them leaves it alone; a never activated one invents none', async () => {
    const s = await scene();
    const {created, source} = await ready(s);
    const id = created.body.data.id;
    expect((await call(s, 'put', `/${id}`, {source_format: 'video'})).body.data.activated_at).toBeNull();
    await call(s, 'put', `/${id}`, {source_format: 'reel'});
    const stamp = (await call(s, 'post', `/${id}/activate`)).body.data.activated_at;
    await prisma.repurpose.update({where: {id}, data: {activatedAt: new Date('2026-01-01T00:00:00Z')}});
    expect((await call(s, 'put', `/${id}`, {source_format: 'reel', source_social_account_id: source.id})).body.data.activated_at).toBe('2026-01-01T00:00:00.000Z');
    expect((await call(s, 'put', `/${id}`, {source_format: 'story'})).body.data.activated_at).not.toBe('2026-01-01T00:00:00.000Z');
    void stamp;
  });

  it('an active repurpose cannot be updated into a state it could not run in, and the stored destinations stay untouched', async () => {
    const s = await scene();
    const {created, target} = await ready(s);
    const id = created.body.data.id;
    await call(s, 'post', `/${id}/activate`);
    expect((await call(s, 'put', `/${id}`, {destinations: []})).status).toBe(422);
    const youtube = await channel(s.workspace.id, 'PINTEREST');
    expect((await call(s, 'put', `/${id}`, {destinations: [reel(youtube.id, {content_type: 'pinterest_video_pin'})]})).status).toBe(422);
    const stored = await prisma.repurpose.findUniqueOrThrow({where: {id}});
    expect((stored.destinations as Array<{social_account_id: string}>)[0]!.social_account_id).toBe(target.id);
    await prisma.socialAccount.update({where: {id: created.body.data.source_social_account_id}, data: {status: 'TOKEN_EXPIRED'}});
    expect((await call(s, 'put', `/${id}`, {publish_mode: 'draft'})).status).toBe(422);
  });

  it('resuming a system pause starts from now and clears the reason; a user pause keeps the watermark; resume is refused while the source is unusable', async () => {
    const s = await scene();
    const {created, source} = await ready(s);
    const id = created.body.data.id;
    await call(s, 'post', `/${id}/activate`);
    await prisma.repurpose.update({where: {id}, data: {status: 'paused', pausedReason: 'source_unavailable', activatedAt: new Date('2026-01-01T00:00:00Z')}});
    await prisma.socialAccount.update({where: {id: source.id}, data: {status: 'TOKEN_EXPIRED'}});
    expect((await call(s, 'post', `/${id}/resume`)).status).toBe(422);
    await prisma.socialAccount.update({where: {id: source.id}, data: {status: 'CONNECTED'}});
    const resumed = (await call(s, 'post', `/${id}/resume`)).body.data;
    expect(resumed).toMatchObject({status: 'active', paused_reason: null});
    expect(new Date(resumed.activated_at).getTime()).toBeGreaterThan(new Date('2026-01-02').getTime());
  });

  it('a transition reads the stored status, not the copy the caller holds', async () => {
    const s = await scene();
    const {created} = await ready(s);
    const id = created.body.data.id;
    await call(s, 'post', `/${id}/activate`);
    await prisma.repurpose.update({where: {id}, data: {status: 'disabled'}});
    expect((await call(s, 'post', `/${id}/pause`)).status).toBe(422);
  });
});
