import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {account, buildApp, freeze, label, prisma, rawPost, setup, unfreeze} from '../../services/posts/__tests__/support';

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const NOW = new Date('2026-10-05T10:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);

const board = (workspaceId: string, userId: string, query: Record<string, unknown> = {}, channelId?: string, column?: string) =>
  request(app)
    .get(`/workspaces/${workspaceId}${channelId ? `/social-channels/${channelId}` : ''}/publish/board${column ? `/columns/${column}` : ''}`)
    .query(query)
    .set('Cookie', cookie(userId));

const boardPost = (workspaceId: string, accountId: string | null, status: string, extra: Record<string, unknown> = {}) =>
  accountId
    ? rawPost(workspaceId, accountId, {status, ...extra})
    : prisma.post.create({data: {workspaceId, status, content: 'x', ...extra} as never});
const idsOf = (column: {posts: {data: Array<{id: string}>}}) => column.posts.data.map(card => card.id);

beforeEach(() => freeze(NOW));
afterEach(unfreeze);

// Ported from TryPost: tests/Feature/Posts/PublishBoardTest.php. TryPost's `approvals` column is not built (approval is stage 6).
describe('GET publish/board', () => {
  it('renders the board on both pages', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const all = await board(workspace.id, user.id);
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({scope: 'all', channel: null, group: 'status', groups: ['status', 'tag', 'channel'], hasChannels: true});
    const channel = await board(workspace.id, user.id, {}, ig.id);
    expect(channel.body.data).toMatchObject({scope: 'channel', channel: {id: ig.id}, group: 'status', groups: ['status', 'tag']});
  });

  it('groups posts by status into the columns, scheduled holding the publishing ones', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const draft = await boardPost(workspace.id, ig.id, 'draft');
    const scheduled = await boardPost(workspace.id, ig.id, 'scheduled', {scheduledAt: hours(5)});
    const publishing = await boardPost(workspace.id, ig.id, 'publishing', {scheduledAt: new Date(NOW.getTime() - 60_000)});
    const published = await boardPost(workspace.id, ig.id, 'published', {publishedAt: hours(-3)});
    const failed = await boardPost(workspace.id, ig.id, 'failed', {scheduledAt: hours(-2)});
    const {data} = (await board(workspace.id, user.id)).body;
    expect(data.boardColumns).toEqual([
      {key: 'draft', type: 'status'},
      {key: 'scheduled', type: 'status'},
      {key: 'published', type: 'status'},
      {key: 'failed', type: 'status'},
    ]);
    expect(data.columns.draft.total).toBe(1);
    expect(data.columns.scheduled.total).toBe(2);
    expect(idsOf(data.columns.draft)).toEqual([draft.id]);
    expect(idsOf(data.columns.scheduled)).toEqual([publishing.id, scheduled.id]);
    expect(idsOf(data.columns.published)).toEqual([published.id]);
    expect(idsOf(data.columns.failed)).toEqual([failed.id]);
  });

  it('lists a post with two labels in both tag columns', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const both = await boardPost(workspace.id, ig.id, 'draft');
    const none = await boardPost(workspace.id, ig.id, 'published', {publishedAt: hours(-1)});
    const alpha = await label(workspace.id, 'Alpha', [both.id]);
    const beta = await label(workspace.id, 'Beta', [both.id]);
    const {data} = (await board(workspace.id, user.id, {group: 'tag'})).body;
    expect(data.group).toBe('tag');
    expect(data.boardColumns).toEqual([
      {key: `label_${alpha.id}`, type: 'label', label: {id: alpha.id, name: 'Alpha', color: '#112233'}},
      {key: `label_${beta.id}`, type: 'label', label: {id: beta.id, name: 'Beta', color: '#112233'}},
      {key: 'untagged', type: 'untagged'},
    ]);
    expect(idsOf(data.columns[`label_${alpha.id}`])).toEqual([both.id]);
    expect(idsOf(data.columns[`label_${beta.id}`])).toEqual([both.id]);
    expect(idsOf(data.columns.untagged)).toEqual([none.id]);
    expect([data.columns[`label_${alpha.id}`].total, data.columns[`label_${beta.id}`].total, data.columns.untagged.total]).toEqual([1, 1, 1]);
  });

  it('applies the label filter to a status column and its total', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const tagged = await boardPost(workspace.id, ig.id, 'draft');
    await boardPost(workspace.id, ig.id, 'draft');
    const tag = await label(workspace.id, 'T', [tagged.id]);
    const {data} = (await board(workspace.id, user.id, {labels: [tag.id]})).body;
    expect(data.columns.draft.total).toBe(1);
    expect(idsOf(data.columns.draft)).toEqual([tagged.id]);
  });

  it('limits tag columns to the label filter', async () => {
    const {workspace, user} = await setup();
    await account(workspace.id);
    const alpha = await label(workspace.id, 'Alpha');
    await label(workspace.id, 'Beta');
    const only = (await board(workspace.id, user.id, {group: 'tag', labels: [alpha.id]})).body.data;
    expect(only.boardColumns).toEqual([{key: `label_${alpha.id}`, type: 'label', label: {id: alpha.id, name: 'Alpha', color: '#112233'}}]);
    expect(only.filters.labels).toEqual([alpha.id]);
    const withUntagged = (await board(workspace.id, user.id, {group: 'tag', labels: [alpha.id], untagged: 1})).body.data;
    expect(withUntagged.boardColumns.map((column: {key: string}) => column.key)).toEqual([`label_${alpha.id}`, 'untagged']);
  });

  it('groups by channel in the sidebar order and leaves drafts without a channel out', async () => {
    const {workspace, user} = await setup();
    const first = await account(workspace.id, {position: 1});
    const second = await account(workspace.id, {position: 0});
    await boardPost(workspace.id, null, 'draft');
    const onFirst = await boardPost(workspace.id, first.id, 'scheduled', {scheduledAt: hours(2)});
    const onSecond = await boardPost(workspace.id, second.id, 'published', {publishedAt: hours(-2)});
    const {data} = (await board(workspace.id, user.id, {group: 'channel'})).body;
    expect(data.boardColumns.map((column: {key: string}) => column.key)).toEqual([`channel_${second.id}`, `channel_${first.id}`]);
    expect(data.boardColumns[0]).toMatchObject({type: 'channel', channel: {id: second.id}});
    expect(idsOf(data.columns[`channel_${second.id}`])).toEqual([onSecond.id]);
    expect(idsOf(data.columns[`channel_${first.id}`])).toEqual([onFirst.id]);
    const filtered = (await board(workspace.id, user.id, {group: 'channel', channels: [second.id]})).body.data;
    expect(filtered.boardColumns.map((column: {key: string}) => column.key)).toEqual([`channel_${second.id}`]);
  });

  it('builds no column for a workspace without channels', async () => {
    const {workspace, user} = await setup();
    await boardPost(workspace.id, null, 'draft');
    const {data} = (await board(workspace.id, user.id, {group: 'channel'})).body;
    expect(data).toMatchObject({hasChannels: false, boardColumns: [], columns: {}});
  });

  it('shows no tag column for a label filter naming no label of the workspace', async () => {
    const {workspace, user} = await setup();
    await account(workspace.id);
    await label(workspace.id);
    const {data} = (await board(workspace.id, user.id, {group: 'tag', labels: [crypto.randomUUID()]})).body;
    expect(data.boardColumns).toEqual([]);
  });

  it('falls back to status for group=channel on a channel page and for an unknown or list group', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const channel = (await board(workspace.id, user.id, {group: 'channel'}, ig.id)).body.data;
    expect(channel.group).toBe('status');
    expect(channel.boardColumns[0].key).toBe('draft');
    expect((await board(workspace.id, user.id, {group: 'unknown'})).body.data.group).toBe('status');
    const list = await request(app).get(`/workspaces/${workspace.id}/publish/board?group=tag&group=status&tz=Asia/Tokyo&tz=UTC`).set('Cookie', cookie(user.id));
    expect(list.status).toBe(200);
    expect(list.body.data).toMatchObject({group: 'status', displayTimezone: 'UTC'});
  });

  it("never shows another workspace's posts, channels or labels", async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const mine = await account(workspace.id);
    const theirs = await account(foreign.id);
    const own = await boardPost(workspace.id, mine.id, 'draft');
    const stolen = await boardPost(foreign.id, theirs.id, 'draft');
    const theirLabel = await label(foreign.id, 'Theirs', [stolen.id]);
    expect(idsOf((await board(workspace.id, user.id)).body.data.columns.draft)).toEqual([own.id]);
    const byLabel = (await board(workspace.id, user.id, {group: 'tag', labels: [theirLabel.id]})).body.data;
    expect(byLabel.boardColumns).toEqual([]);
    expect(byLabel.labels).toEqual([]);
    expect((await board(workspace.id, user.id, {group: 'channel', channels: [theirs.id]})).body.data.boardColumns).toEqual([]);
    expect((await board(workspace.id, user.id, {}, theirs.id)).status).toBe(404);
  });

  it('pages a column by cursor and loads one column on its own', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    const other = await account(workspace.id);
    const oldest = await boardPost(workspace.id, ig.id, 'draft', {createdAt: hours(-3)});
    await boardPost(workspace.id, ig.id, 'draft', {createdAt: hours(-2)});
    await boardPost(workspace.id, ig.id, 'draft', {createdAt: hours(-1)});
    const first = (await board(workspace.id, user.id, {limit: 2})).body.data.columns.draft;
    expect(first.posts.data).toHaveLength(2);
    expect(first.total).toBe(3);
    const next = await board(workspace.id, user.id, {limit: 2, cursor: first.posts.nextCursor}, undefined, 'draft');
    expect(next.body.data.total).toBe(3);
    expect(idsOf(next.body.data)).toEqual([oldest.id]);
    expect(next.body.data.posts.nextCursor).toBeNull();
    await boardPost(workspace.id, other.id, 'draft');
    const channelColumn = await board(workspace.id, user.id, {group: 'channel'}, undefined, `channel_${ig.id}`);
    expect(channelColumn.body.data.posts.data).toHaveLength(3);
  });

  it("a column of another workspace's label or channel, or an unknown key, is not found", async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    await account(workspace.id);
    const theirs = await account(foreign.id);
    const theirLabel = await label(foreign.id);
    expect((await board(workspace.id, user.id, {group: 'tag'}, undefined, `label_${theirLabel.id}`)).status).toBe(404);
    expect((await board(workspace.id, user.id, {group: 'channel'}, undefined, `channel_${theirs.id}`)).status).toBe(404);
    expect((await board(workspace.id, user.id, {}, undefined, 'nope')).status).toBe(404);
    expect((await board(workspace.id, user.id, {cursor: 'garbage'}, undefined, 'draft')).status).toBe(400);
  });

  it('a user outside the workspace is refused', async () => {
    const {workspace} = await setup();
    const {user: stranger} = await setup();
    expect((await board(workspace.id, stranger.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/publish/board`)).status).toBe(401);
  });
});

describe('GET publish/board with e-mail campaigns (decision D8: read-only cards, no TryPost equivalent)', () => {
  const campaign = (workspaceId: string, data: Record<string, unknown>) =>
    prisma.campaign.create({data: {workspaceId, name: 'Newsletter', subject: 'Hello', body: '<p>x</p>', from: 'a@b.co', ...data} as never});

  it('adds campaigns to the draft, scheduled and published columns of the status grouping', async () => {
    const {workspace, user} = await setup();
    await account(workspace.id);
    const draft = await campaign(workspace.id, {status: 'DRAFT'});
    const scheduled = await campaign(workspace.id, {status: 'SCHEDULED', scheduledFor: hours(4)});
    const sending = await campaign(workspace.id, {status: 'SENDING', scheduledFor: hours(-1)});
    const sent = await campaign(workspace.id, {status: 'SENT', sentAt: hours(-5)});
    await campaign(workspace.id, {status: 'CANCELLED'});
    await campaign(workspace.id, {status: 'SENT', sentAt: hours(-6), archived: true});
    const {data} = (await board(workspace.id, user.id)).body;
    const ids = (key: string) => data.columns[key].campaigns.data.map((card: {id: string}) => card.id);
    expect(ids('draft')).toEqual([draft.id]);
    expect(ids('scheduled')).toEqual([sending.id, scheduled.id]);
    expect(ids('published')).toEqual([sent.id]);
    expect(data.columns.failed.campaigns).toBeUndefined();
    expect(data.columns.scheduled.campaigns).toMatchObject({total: 2, nextCursor: null});
    expect(data.columns.published.campaigns.data[0]).toMatchObject({type: 'campaign', status: 'SENT', name: 'Newsletter'});
  });

  it('pages campaigns by their own cursor and honours the type, label, channel and grouping filters', async () => {
    const {workspace, user} = await setup();
    const ig = await account(workspace.id);
    for (const hour of [1, 2, 3]) await campaign(workspace.id, {status: 'DRAFT', createdAt: hours(-hour)});
    const first = (await board(workspace.id, user.id, {limit: 2})).body.data.columns.draft.campaigns;
    expect(first.data).toHaveLength(2);
    const next = (await board(workspace.id, user.id, {limit: 2, campaign_cursor: first.nextCursor}, undefined, 'draft')).body.data;
    expect(next.campaigns.data).toHaveLength(1);
    expect(next.campaigns.total).toBe(3);
    expect((await board(workspace.id, user.id, {type: 'post'})).body.data.columns.draft.campaigns).toBeUndefined();
    expect((await board(workspace.id, user.id, {channels: [ig.id]})).body.data.columns.draft.campaigns).toBeUndefined();
    expect((await board(workspace.id, user.id, {untagged: 1})).body.data.columns.draft.campaigns).toBeUndefined();
    expect((await board(workspace.id, user.id, {}, ig.id)).body.data.columns.draft.campaigns).toBeUndefined();
    expect(Object.values((await board(workspace.id, user.id, {group: 'channel'})).body.data.columns).every(column => (column as {campaigns?: unknown}).campaigns === undefined)).toBe(true);
  });
});
