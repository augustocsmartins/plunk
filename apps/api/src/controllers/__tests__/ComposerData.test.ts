import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {account, buildApp, freeze, label, prisma, rawPost, setup, unfreeze} from '../../services/posts/__tests__/support';
import {emptySchedule, scheduleWithTime} from '@plunk/shared';

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const NOW = new Date('2026-10-05T10:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const days = (n: number) => hours(n * 24);

const composer = (workspaceId: string, userId: string, query: Record<string, unknown> = {}) =>
  request(app).get(`/workspaces/${workspaceId}/composer`).query(query).set('Cookie', cookie(userId));
const takenSlots = (workspaceId: string, userId: string, accountId: string, query: Record<string, unknown>) =>
  request(app).get(`/workspaces/${workspaceId}/composer/channels/${accountId}/taken-slots`).query(query).set('Cookie', cookie(userId));

beforeEach(() => freeze(NOW));
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/PostControllerTest.php (composer data, taken slots, channel time zone, opening the composer).
describe('GET composer', () => {
  it('carries each channel posting schedule and tells whether it has posting times', async () => {
    const {workspace, user} = await setup();
    const scheduled = await account(workspace.id, {postingSchedule: scheduleWithTime(emptySchedule(), 1, '09:00') as never});
    const bare = await account(workspace.id, {postingSchedule: null});
    const {accounts} = (await composer(workspace.id, user.id)).body.data.composer;
    expect(accounts[scheduled.id].postingSchedule[1]).toEqual({day: 1, enabled: true, times: ['09:00']});
    expect(accounts[scheduled.id].hasPostingSchedule).toBe(true);
    expect(accounts[bare.id]).toMatchObject({postingSchedule: null, hasPostingSchedule: false});
  });

  it('tells each channel time zone and that only Instagram is live', async () => {
    const {workspace, user} = await setup();
    const tokyo = await account(workspace.id, {timezone: 'Asia/Tokyo'});
    const facebook = await account(workspace.id, {platform: 'FACEBOOK'});
    const {accounts} = (await composer(workspace.id, user.id)).body.data.composer;
    expect(accounts[tokyo.id]).toMatchObject({timezone: 'Asia/Tokyo', live: true});
    expect(accounts[facebook.id].live).toBe(false);
  });

  it('carries the type and limits of each channel', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const {platformConfig} = (await composer(workspace.id, user.id)).body.data.composer.accounts[ig.id];
    expect(platformConfig).toMatchObject({platform: 'INSTAGRAM', maxContentLength: 2200, maxHashtags: 5, missingPermissions: {}});
    expect(platformConfig.contentTypes).toEqual(expect.arrayContaining(['instagram_feed', 'instagram_reel', 'instagram_story']));
  });

  it('carries the labels and signatures of the workspace, leaving deleted ones out', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    await label(workspace.id, 'Beta');
    await label(workspace.id, 'Alpha');
    await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'Gone', color: '#000000', deletedAt: new Date()}});
    await label(foreign.id, 'Theirs');
    const signature = await prisma.workspaceSignature.create({data: {workspaceId: workspace.id, name: 'Sign', content: 'Bye'}});
    await prisma.workspaceSignature.create({data: {workspaceId: workspace.id, name: 'Old', content: 'Old', deletedAt: new Date()}});
    const {labels, signatures} = (await composer(workspace.id, user.id)).body.data.composer;
    expect(labels.map((row: {name: string}) => row.name)).toEqual(['Alpha', 'Beta']);
    expect(signatures).toEqual([{id: signature.id, name: 'Sign', content: 'Bye'}]);
  });

  it('is sent only when the key the client holds is stale and the key moves with channels, labels and signatures', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const first = (await composer(workspace.id, user.id)).body.data;
    expect(first.composer).not.toBeNull();
    expect((await composer(workspace.id, user.id, {key: first.composerKey})).body.data).toEqual({composerKey: first.composerKey, composer: null});
    const afterKey = async (change: () => Promise<unknown>, before: string) => {
      await change();
      const res = (await composer(workspace.id, user.id, {key: before})).body.data;
      expect(res.composer).not.toBeNull();
      expect(res.composerKey).not.toBe(before);
      return res.composerKey as string;
    };
    let key = first.composerKey as string;
    key = await afterKey(() => prisma.socialAccount.update({where: {id: ig.id}, data: {timezone: 'Asia/Tokyo'}}), key);
    key = await afterKey(() => label(workspace.id, 'New'), key);
    key = await afterKey(() => prisma.workspaceSignature.create({data: {workspaceId: workspace.id, name: 'S', content: 'c'}}), key);
    await afterKey(() => prisma.workspaceLabel.updateMany({where: {workspaceId: workspace.id}, data: {deletedAt: new Date()}}), key);
    expect((await composer(workspace.id, user.id, {key: 'x'.repeat(256)})).status).toBe(422);
  });

  it('the key follows the workspace, the scopes the channels were granted and two quick edits of the same label', async () => {
    const {workspace, user} = await setup();
    const {workspace: other, user: otherUser} = await setup();
    const ig = await account(workspace.id, {metaLogin: 'INSTAGRAM', scopes: ['instagram_business_basic', 'instagram_business_content_publish']});
    await account(other.id);
    const key = async () => (await composer(workspace.id, user.id)).body.data.composerKey as string;
    const first = await key();
    expect(first).not.toBe((await composer(other.id, otherUser.id)).body.data.composerKey);
    const before = await composer(workspace.id, user.id);
    expect(before.body.data.composer.accounts[ig.id].platformConfig.missingPermissions).not.toHaveProperty('publish');
    await prisma.socialAccount.update({where: {id: ig.id}, data: {scopes: ['instagram_business_basic']}});
    const narrowed = await composer(workspace.id, user.id, {key: first});
    expect(narrowed.body.data.composerKey).not.toBe(first);
    expect(Object.keys(narrowed.body.data.composer.accounts[ig.id].platformConfig.missingPermissions)).toContain('publish');
    const tag = await label(workspace.id, 'Draft');
    const seen = new Set<string>();
    for (const name of ['One', 'Two', 'Three']) {
      await prisma.workspaceLabel.update({where: {id: tag.id}, data: {name}});
      seen.add(await key());
    }
    expect(seen.size).toBe(3);
  });

  it('never carries another workspace and opening it creates no draft', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const theirs = await account(foreign.id);
    const res = await composer(workspace.id, user.id);
    expect(res.body.data.composer.accounts[theirs.id]).toBeUndefined();
    expect(await prisma.post.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('refuses a user outside the workspace and an anonymous one', async () => {
    const {workspace} = await setup();
    const {user: stranger} = await setup();
    expect((await composer(workspace.id, stranger.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/composer`)).status).toBe(401);
  });
});

describe('GET composer/channels/:accountId/taken-slots', () => {
  it('is loaded on demand for a channel of the workspace', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const res = await takenSlots(workspace.id, user.id, ig.id, {from: NOW.toISOString(), to: days(1).toISOString()});
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({takenSlots: []});
  });

  it('lists the instants already scheduled on each channel and never a draft', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const other = await account(workspace.id);
    const taken = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduledAt: days(2)});
    await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduledAt: days(2)});
    await rawPost(workspace.id, ig.id, {status: 'pending_approval', scheduleMode: 'queue', scheduledAt: hours(50)});
    await rawPost(workspace.id, ig.id, {status: 'pending_approval', scheduleMode: 'custom', scheduledAt: hours(51)});
    await rawPost(workspace.id, ig.id, {status: 'draft', scheduledAt: days(3)});
    const window = {from: days(2).toISOString(), to: days(4).toISOString()};
    expect((await takenSlots(workspace.id, user.id, ig.id, window)).body.data.takenSlots).toEqual([taken.scheduledAt!.toISOString(), hours(50).toISOString()].sort());
    expect((await takenSlots(workspace.id, user.id, other.id, window)).body.data.takenSlots).toEqual([]);
  });

  it('never looks before now', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduledAt: hours(-1)});
    const ahead = await rawPost(workspace.id, ig.id, {status: 'scheduled', scheduledAt: hours(1)});
    const res = await takenSlots(workspace.id, user.id, ig.id, {from: hours(-5).toISOString(), to: hours(5).toISOString()});
    expect(res.body.data.takenSlots).toEqual([ahead.scheduledAt!.toISOString()]);
  });

  it('asks for a window of at most 48 hours and valid dates', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    expect((await takenSlots(workspace.id, user.id, ig.id, {from: NOW.toISOString(), to: hours(48).toISOString()})).status).toBe(200);
    expect((await takenSlots(workspace.id, user.id, ig.id, {from: NOW.toISOString(), to: hours(49).toISOString()})).status).toBe(422);
    expect((await takenSlots(workspace.id, user.id, ig.id, {from: NOW.toISOString(), to: NOW.toISOString()})).status).toBe(422);
    expect((await takenSlots(workspace.id, user.id, ig.id, {from: 'nope', to: NOW.toISOString()})).status).toBe(422);
    expect((await takenSlots(workspace.id, user.id, ig.id, {to: NOW.toISOString()})).status).toBe(422);
  });

  it('refuses a channel of another workspace, a stranger and an anonymous request', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign, user: stranger} = await setup();
    const theirs = await account(foreign.id);
    const mine = await account(workspace.id);
    const window = {from: NOW.toISOString(), to: days(1).toISOString()};
    expect((await takenSlots(workspace.id, user.id, theirs.id, window)).status).toBe(404);
    expect((await takenSlots(workspace.id, stranger.id, mine.id, window)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/composer/channels/${mine.id}/taken-slots`).query(window)).status).toBe(401);
  });
});
