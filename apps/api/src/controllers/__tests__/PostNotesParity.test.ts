import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {approvalScene, mailbox, member} from '../../services/posts/__tests__/approvalSupport';
import {buildApp, freeze, prisma, resetStorage, schedulePost, unfreeze} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const as = (userId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`});
const base = (workspaceId: string, postId: string) => `/workspaces/${workspaceId}/posts/${postId}`;
const react = (workspaceId: string, postId: string, noteId: string, userId: string, emoji: unknown, method: 'put' | 'delete' = 'put') =>
  request(app)[method](`${base(workspaceId, postId)}/notes/${noteId}/reaction`).set(as(userId)).send({emoji});

beforeEach(() => {
  resetStorage();
  freeze();
  mailbox();
});
afterEach(unfreeze);

async function scene() {
  const s = await approvalScene();
  const draft = await schedulePost(s.workspace.id, s.owner.id, s.ig.id, {status: 'draft'});
  const note = await prisma.postNote.create({data: {postId: draft.id, userId: s.owner.id, body: 'a note'}});
  return {...s, draft, note};
}

/**
 * Ported from TryPost: tests/Feature/Parity/PostNotesParityTest.php. The web cases run on the session API; the public API and MCP
 * tools (E2, E3) will call the same services in `services/posts/PostNotes.ts`.
 */
describe('post notes parity (session API)', () => {
  it('the author edits and deletes their own note, and only the author may', async () => {
    const {workspace, owner, publisher, draft, note} = await scene();
    expect((await request(app).put(`${base(workspace.id, draft.id)}/notes/${note.id}`).set(as(publisher.id)).send({body: 'x'})).status).toBe(403);
    expect((await request(app).put(`${base(workspace.id, draft.id)}/notes/${note.id}`).set(as(owner.id)).send({body: 'changed'})).body.data.body).toBe('changed');
    expect((await request(app).delete(`${base(workspace.id, draft.id)}/notes/${note.id}`).set(as(owner.id))).status).toBe(204);
  });

  it('a note of another post is not found, for the note and for its reactions', async () => {
    const {workspace, owner, ig, draft, note} = await scene();
    const other = await schedulePost(workspace.id, owner.id, ig.id, {status: 'draft'});
    expect((await request(app).get(`${base(workspace.id, other.id)}/notes/${note.id}`).set(as(owner.id))).status).toBe(404);
    expect((await request(app).put(`${base(workspace.id, other.id)}/notes/${note.id}`).set(as(owner.id)).send({body: 'x'})).status).toBe(404);
    expect((await react(workspace.id, other.id, note.id, owner.id, '👍')).status).toBe(404);
    expect((await react(workspace.id, draft.id, note.id, owner.id, '👍')).status).toBe(200);
  });

  it('a post of another workspace is not found', async () => {
    const {draft, note} = await scene();
    const stranger = await approvalScene();
    expect((await request(app).get(`${base(stranger.workspace.id, draft.id)}/notes/${note.id}`).set(as(stranger.owner.id))).status).toBe(404);
  });

  it('the note bodies that are refused: missing, blank, not text, too long', async () => {
    const {workspace, owner, draft} = await scene();
    for (const body of [undefined, '', '   ', 12, ['a'], 'x'.repeat(2001)]) {
      const res = await request(app).post(`${base(workspace.id, draft.id)}/notes`).set(as(owner.id)).send({body});
      expect(res.status, JSON.stringify(body)?.slice(0, 20)).toBe(422);
      expect(res.body.errors[0].field).toBe('body');
    }
  });

  it('reactions are stored once per member and emoji, added and taken back', async () => {
    const {workspace, owner, publisher, draft, note} = await scene();
    await react(workspace.id, draft.id, note.id, owner.id, '👍');
    await react(workspace.id, draft.id, note.id, owner.id, '👍');
    await react(workspace.id, draft.id, note.id, publisher.id, '👍');
    await react(workspace.id, draft.id, note.id, owner.id, '🎉');
    expect(await prisma.postNoteReaction.count({where: {postNoteId: note.id}})).toBe(3);
    const gone = await react(workspace.id, draft.id, note.id, owner.id, '👍', 'delete');
    expect(gone.body.data.reactions.find((item: {emoji: string}) => item.emoji === '👍').count).toBe(1);
    expect(await prisma.postNoteReaction.count({where: {postNoteId: note.id}})).toBe(2);
  });

  it('refuses a reaction that is not exactly one emoji', async () => {
    const {workspace, owner, draft, note} = await scene();
    for (const emoji of ['', 'a', '👍👍', 'ok 👍', 12, undefined, '👍'.repeat(20)]) {
      const res = await react(workspace.id, draft.id, note.id, owner.id, emoji);
      expect(res.status, String(emoji)).toBe(422);
      expect(res.body.errors[0]).toMatchObject({field: 'emoji', message: 'Pick a single emoji.'});
    }
  });

  it('every kind of emoji is a reaction: tone, flag, keycap, joined family and a plain pictograph', async () => {
    const {workspace, owner, draft, note} = await scene();
    for (const emoji of ['👍🏽', '🇧🇷', '1️⃣', '👨‍👩‍👧', '❤️', '😀']) expect((await react(workspace.id, draft.id, note.id, owner.id, emoji)).status, emoji).toBe(200);
    expect(await prisma.postNoteReaction.count({where: {postNoteId: note.id}})).toBe(6);
  });

  it('taking back a reaction you do not have changes nothing', async () => {
    const {workspace, owner, publisher, draft, note} = await scene();
    await react(workspace.id, draft.id, note.id, owner.id, '👍');
    const res = await react(workspace.id, draft.id, note.id, publisher.id, '👍', 'delete');
    expect(res.status).toBe(200);
    expect(await prisma.postNoteReaction.count({where: {postNoteId: note.id}})).toBe(1);
  });

  it('a member who cannot see a pending request cannot read, react to its notes or list who to mention, while the requester can', async () => {
    const {workspace, requester, publisher, ig} = await scene();
    const other = await member(workspace.id, true);
    const post = await schedulePost(workspace.id, other.id, ig.id, {queue: 'next'});
    const note = await prisma.postNote.create({data: {postId: post.id, userId: publisher.id, body: 'private'}});
    expect((await react(workspace.id, post.id, note.id, requester.id, '👍')).status).toBe(404);
    expect((await request(app).get(`${base(workspace.id, post.id)}/mentionables`).set(as(requester.id))).status).toBe(404);
    expect((await request(app).get(`${base(workspace.id, post.id)}/notes/${note.id}`).set(as(requester.id))).status).toBe(404);
    expect((await react(workspace.id, post.id, note.id, other.id, '👍')).status).toBe(200);
    const audience = await request(app).get(`${base(workspace.id, post.id)}/mentionables`).set(as(other.id));
    expect(audience.body.data.map((person: {id: string}) => person.id)).not.toContain(requester.id);
  });

  it('lists the same people to mention for everyone who sees the post, the viewer included', async () => {
    const {workspace, owner, publisher, requester, draft} = await scene();
    const lists = await Promise.all([owner, publisher, requester].map(async user => (await request(app).get(`${base(workspace.id, draft.id)}/mentionables`).set(as(user.id))).body.data.map((person: {id: string}) => person.id)));
    expect(lists[0]).toEqual(lists[1]);
    expect(lists[1]).toEqual(lists[2]);
    expect(lists[0].sort()).toEqual([owner.id, publisher.id, requester.id].sort());
  });

  it('refuses ids that are not uuids with not found, and a user outside the workspace cannot read or add', async () => {
    const {workspace, owner, draft} = await scene();
    expect((await request(app).get(`${base(workspace.id, draft.id)}/notes/not-a-uuid`).set(as(owner.id))).status).toBe(404);
    expect((await request(app).put(`${base(workspace.id, draft.id)}/notes/not-a-uuid/reaction`).set(as(owner.id)).send({emoji: '👍'})).status).toBe(404);
    const stranger = await approvalScene();
    expect((await request(app).post(`${base(workspace.id, draft.id)}/notes`).set(as(stranger.owner.id)).send({body: 'x'})).status).toBe(404);
  });

  it('stores a mention by its id in lower case, drops one of someone outside, and returns the names', async () => {
    const {workspace, owner, publisher, draft} = await scene();
    const stranger = (await approvalScene()).owner;
    const res = await request(app).post(`${base(workspace.id, draft.id)}/notes`).set(as(owner.id)).send({body: `Hi @[user:${publisher.id.toUpperCase()}] @[user:${stranger.id}]`});
    expect(res.body.data.mentions.map((item: {id: string}) => item.id)).toEqual([publisher.id]);
    expect(res.body.data.parts.map((part: {type: string}) => part.type)).toEqual(['text', 'mention', 'text']);
  });
});
