import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {jwt} from '../../middleware/auth.js';
import {approvalScene, mailbox, member} from '../../services/posts/__tests__/approvalSupport';
import {setPlatformMailer} from '../../services/publishing/PostNotifications.js';
import {buildApp, freeze, prisma, resetStorage, schedulePost, unfreeze} from '../../services/posts/__tests__/support';
import {type PostNoteChange, onPostNoteChange} from '../../services/posts/PostNotes.js';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const as = (userId: string) => ({Cookie: `next_token=${jwt.sign(userId)}`});
const notes = (workspaceId: string, postId: string, path = '') => `/workspaces/${workspaceId}/posts/${postId}/notes${path}`;
const mention = (id: string) => `@[user:${id}]`;
const emailOf = async (id: string) => (await prisma.user.findUniqueOrThrow({where: {id}})).email;
const add = (workspaceId: string, postId: string, userId: string, body: string) => request(app).post(notes(workspaceId, postId)).set(as(userId)).send({body});

let sent: Array<{to: string; subject: string}>;
beforeEach(() => {
  resetStorage();
  freeze();
  sent = mailbox();
});
afterEach(unfreeze);

/** A draft written by the owner, with an owner, a requester and a direct publisher in the workspace. */
async function scene() {
  const base = await approvalScene();
  const draft = await schedulePost(base.workspace.id, base.owner.id, base.ig.id, {status: 'draft'});
  return {...base, draft};
}

// Ported from TryPost: tests/Feature/PostNoteControllerTest.php.
describe('post notes', () => {
  it('lists the notes newest first, a page at a time by cursor', async () => {
    const {workspace, owner, draft} = await scene();
    for (let i = 0; i < 25; i++) await prisma.postNote.create({data: {postId: draft.id, userId: owner.id, body: `note ${i}`, createdAt: new Date(Date.UTC(2030, 0, 1, 0, i))}});
    const first = await request(app).get(notes(workspace.id, draft.id)).set(as(owner.id));
    expect(first.body.data.data.map((note: {body: string}) => note.body)[0]).toBe('note 24');
    expect(first.body.data.data).toHaveLength(20);
    const second = await request(app).get(notes(workspace.id, draft.id)).query({cursor: first.body.data.nextCursor}).set(as(owner.id));
    expect(second.body.data.data.map((note: {body: string}) => note.body)).toEqual(['note 4', 'note 3', 'note 2', 'note 1', 'note 0']);
    expect(second.body.data.nextCursor).toBeNull();
  });

  it('store creates a note, answers 201, and refuses an empty or too long body', async () => {
    const {workspace, owner, draft} = await scene();
    const res = await add(workspace.id, draft.id, owner.id, 'Looks good');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({body: 'Looks good', userId: owner.id, mentions: [], reactions: [], parts: [{type: 'text', text: 'Looks good'}]});
    expect((await add(workspace.id, draft.id, owner.id, '')).status).toBe(422);
    const long = await add(workspace.id, draft.id, owner.id, 'x'.repeat(2001));
    expect(long.status).toBe(422);
    expect(long.body.errors[0]).toMatchObject({field: 'body', message: 'Notes can have up to 2000 characters.'});
    expect((await add(workspace.id, draft.id, owner.id, 'x'.repeat(2000))).status).toBe(201);
  });

  it('every note change is announced for the post and its workspace, naming the note', async () => {
    const {workspace, owner, draft} = await scene();
    const changes: PostNoteChange[] = [];
    const off = onPostNoteChange(change => void changes.push(change));
    const made = (await add(workspace.id, draft.id, owner.id, 'one')).body.data;
    await request(app).put(notes(workspace.id, draft.id, `/${made.id}`)).set(as(owner.id)).send({body: 'two'});
    await request(app).put(notes(workspace.id, draft.id, `/${made.id}/reaction`)).set(as(owner.id)).send({emoji: '👍'});
    await request(app).delete(notes(workspace.id, draft.id, `/${made.id}`)).set(as(owner.id));
    off();
    expect(changes).toEqual(['created', 'updated', 'updated', 'deleted'].map(action => ({postId: draft.id, workspaceId: workspace.id, action, noteId: made.id})));
  });

  it('store emails the post participants, not the rest of the workspace', async () => {
    const {workspace, owner, publisher, requester, draft} = await scene();
    await add(workspace.id, draft.id, publisher.id, 'first');
    sent.length = 0;
    await add(workspace.id, draft.id, requester.id, 'second');
    expect(sent.map(mail => mail.to).sort()).toEqual([await emailOf(owner.id), await emailOf(publisher.id)].sort());
    expect(sent[0]!.subject).toBe(`${await emailOf(requester.id)} added a note to a post`);
  });

  it('a mentioned member gets the mention email instead of the note email', async () => {
    const {workspace, owner, publisher, draft} = await scene();
    await add(workspace.id, draft.id, publisher.id, 'first');
    sent.length = 0;
    await add(workspace.id, draft.id, owner.id, `Ping ${mention(publisher.id)}`);
    expect(sent).toEqual([{to: await emailOf(publisher.id), subject: `${await emailOf(owner.id)} mentioned you in a note`}]);
  });

  it('editing a note emails only the people it mentions for the first time', async () => {
    const {workspace, owner, publisher, requester, draft} = await scene();
    const note = (await add(workspace.id, draft.id, owner.id, `Hi ${mention(publisher.id)}`)).body.data;
    sent.length = 0;
    await request(app).put(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id)).send({body: `Hi ${mention(publisher.id)} and ${mention(requester.id)}`});
    expect(sent.map(mail => mail.to)).toEqual([await emailOf(requester.id)]);
  });

  it('an edit that mentions yourself or someone outside the workspace emails nobody', async () => {
    const {workspace, owner, draft} = await scene();
    const stranger = await factories.createUser();
    const note = (await add(workspace.id, draft.id, owner.id, 'plain')).body.data;
    sent.length = 0;
    const res = await request(app).put(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id)).send({body: `${mention(owner.id)} ${mention(stranger.id)}`});
    expect(sent).toEqual([]);
    expect(res.body.data.mentions.map((item: {id: string}) => item.id)).toEqual([owner.id]);
  });

  it('the member who asked for approval of someone else post is a participant of its notes', async () => {
    const {workspace, owner, publisher, requester, ig} = await scene();
    const post = await schedulePost(workspace.id, publisher.id, ig.id, {scheduled_at: '2030-04-01T10:00:00Z'});
    await request(app).put(`/workspaces/${workspace.id}/posts/${post.id}`).set(as(requester.id)).send({content: 'edit'});
    sent.length = 0;
    await add(workspace.id, post.id, owner.id, 'A question');
    expect(sent.map(mail => mail.to).sort()).toEqual([await emailOf(publisher.id), await emailOf(requester.id)].sort());
  });

  it('everyone who sees a draft is listed, the viewer included, sorted by name ignoring case and accents', async () => {
    const {workspace, owner, draft} = await scene();
    const accented = await factories.createUser({email: 'élan@example.com'});
    const upper = await factories.createUser({email: 'Zed@example.com'});
    for (const user of [accented, upper]) await prisma.membership.create({data: {userId: user.id, workspaceId: workspace.id, role: 'MEMBER'}});
    const res = await request(app).get(`/workspaces/${workspace.id}/posts/${draft.id}/mentionables`).set(as(owner.id));
    const names: string[] = res.body.data.map((person: {name: string}) => person.name);
    expect(names).toHaveLength(5);
    expect(names).toContain(await emailOf(owner.id));
    expect(names.indexOf('élan@example.com')).toBeLessThan(names.indexOf('Zed@example.com'));
    expect(res.body.data[0]).toMatchObject({photoUrl: null, timezone: 'UTC'});
  });

  it('reactions go with their note and with the member who reacted', async () => {
    const {workspace, owner, publisher, draft} = await scene();
    const note = (await add(workspace.id, draft.id, owner.id, 'react')).body.data;
    await request(app).put(notes(workspace.id, draft.id, `/${note.id}/reaction`)).set(as(owner.id)).send({emoji: '👍'});
    const res = await request(app).put(notes(workspace.id, draft.id, `/${note.id}/reaction`)).set(as(publisher.id)).send({emoji: '👍'});
    expect(res.body.data.reactions).toEqual([{emoji: '👍', count: 2, users: [{id: owner.id, name: await emailOf(owner.id)}, {id: publisher.id, name: await emailOf(publisher.id)}]}]);
    const listed = await request(app).get(notes(workspace.id, draft.id)).set(as(owner.id));
    expect(listed.body.data.data[0].reactions[0].count).toBe(2);
  });

  it('@all emails a mention to everyone who sees the post but the author, and no note email', async () => {
    const {workspace, owner, publisher, requester, draft} = await scene();
    await add(workspace.id, draft.id, publisher.id, 'first');
    sent.length = 0;
    await add(workspace.id, draft.id, owner.id, 'Team @[everyone]');
    expect(sent.map(mail => mail.to).sort()).toEqual([await emailOf(publisher.id), await emailOf(requester.id)].sort());
    expect(sent.every(mail => mail.subject.endsWith('mentioned you in a note'))).toBe(true);
  });

  it('@all on a pending request reaches only the approvers and the member who asked', async () => {
    const {workspace, owner, publisher, requester, ig} = await scene();
    const bystander = await member(workspace.id, true);
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    sent.length = 0;
    await add(workspace.id, post.id, publisher.id, 'All @[everyone]');
    expect(sent.map(mail => mail.to).sort()).toEqual([await emailOf(owner.id), await emailOf(requester.id)].sort());
    expect(sent.map(mail => mail.to)).not.toContain(await emailOf(bystander.id));
  });

  it('an edit that adds @all emails only the people it had not mentioned yet', async () => {
    const {workspace, owner, publisher, requester, draft} = await scene();
    const note = (await add(workspace.id, draft.id, owner.id, `Hey ${mention(publisher.id)}`)).body.data;
    sent.length = 0;
    await request(app).put(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id)).send({body: `Hey ${mention(publisher.id)} @[everyone]`});
    expect(sent.map(mail => mail.to)).toEqual([await emailOf(requester.id)]);
  });

  it('a note keeps only the mentions of people who see the post, and shows them with their current name', async () => {
    const {workspace, owner, publisher, requester, ig} = await scene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const bystander = await member(workspace.id, true);
    const res = await add(workspace.id, post.id, owner.id, `${mention(publisher.id)} ${mention(bystander.id)} ${mention(owner.id.toUpperCase())}`);
    expect(res.body.data.body).toBe(`${mention(publisher.id)}  ${mention(owner.id.toUpperCase())}`);
    expect(res.body.data.mentions.map((item: {id: string}) => item.id).sort()).toEqual([owner.id, publisher.id].sort());
    await prisma.user.update({where: {id: publisher.id}, data: {email: 'renamed@example.com'}});
    const listed = await request(app).get(notes(workspace.id, post.id)).set(as(owner.id));
    expect(listed.body.data.data[0].parts.find((part: {type: string; id?: string}) => part.id === publisher.id)).toMatchObject({name: 'renamed@example.com'});
  });

  it('store emails the workspace owner when a member adds a note', async () => {
    const {workspace, owner, requester, draft} = await scene();
    sent.length = 0;
    await add(workspace.id, draft.id, requester.id, 'from a member');
    expect(sent.map(mail => mail.to)).toEqual([await emailOf(owner.id)]);
  });

  it('a note on a pending request emails and mentions only the approvers and the requester', async () => {
    const {workspace, owner, publisher, requester, ig} = await scene();
    const bystander = await member(workspace.id, true);
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    sent.length = 0;
    await add(workspace.id, post.id, owner.id, `Check ${mention(requester.id)} ${mention(bystander.id)}`);
    expect(sent.map(mail => mail.to)).toEqual([await emailOf(requester.id)]);
    sent.length = 0;
    await add(workspace.id, post.id, publisher.id, 'plain');
    expect(sent.map(mail => mail.to).sort()).toEqual([await emailOf(owner.id), await emailOf(requester.id)].sort());
  });

  it('store respects a member who turned note emails off', async () => {
    const {workspace, owner, requester, draft} = await scene();
    await prisma.notificationPreference.create({data: {userId: owner.id, postNoteAdded: false}});
    sent.length = 0;
    await add(workspace.id, draft.id, requester.id, 'quiet');
    expect(sent).toEqual([]);
  });

  it('store sends nothing when the author is the only member', async () => {
    const {user, workspace} = await (await import('../../services/posts/__tests__/support')).setup('OWNER');
    const ig = await (await import('../../services/posts/__tests__/support')).account(workspace.id);
    const draft = await schedulePost(workspace.id, user.id, ig.id, {status: 'draft'});
    await add(workspace.id, draft.id, user.id, 'solo');
    expect(sent).toEqual([]);
  });

  it('update and delete send no email when nothing new is mentioned', async () => {
    const {workspace, owner, publisher, draft} = await scene();
    const note = (await add(workspace.id, draft.id, owner.id, `Hi ${mention(publisher.id)}`)).body.data;
    sent.length = 0;
    await request(app).put(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id)).send({body: `Hello ${mention(publisher.id)}`});
    await request(app).delete(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id));
    expect(sent).toEqual([]);
  });

  it('only the author updates or deletes a note', async () => {
    const {workspace, owner, publisher, draft} = await scene();
    const note = (await add(workspace.id, draft.id, owner.id, 'mine')).body.data;
    const edited = await request(app).put(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id)).send({body: 'still mine'});
    expect(edited.body.data.body).toBe('still mine');
    expect((await request(app).put(notes(workspace.id, draft.id, `/${note.id}`)).set(as(publisher.id)).send({body: 'hijack'})).status).toBe(403);
    expect((await request(app).delete(notes(workspace.id, draft.id, `/${note.id}`)).set(as(publisher.id))).status).toBe(403);
    expect((await request(app).delete(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id))).status).toBe(204);
    expect(await prisma.postNote.count({where: {postId: draft.id}})).toBe(0);
  });

  it('an email about a note deleted before it goes out is dropped instead of failing', async () => {
    const {workspace, owner, publisher, requester, draft} = await scene();
    await add(workspace.id, draft.id, publisher.id, 'first');
    sent.length = 0;
    // The note disappears while its first e-mail is being sent: the second one is dropped, nothing fails.
    setPlatformMailer(async (to, subject) => {
      sent.push({to, subject});
      await prisma.postNote.deleteMany({where: {postId: draft.id, body: 'gone soon'}});
    });
    const res = await add(workspace.id, draft.id, requester.id, 'gone soon');
    expect(res.status).toBe(201);
    expect(sent).toHaveLength(1);
    void owner;
  });

  it('a link with a malformed note or post id opens the thread without a highlight, or is not found', async () => {
    const {workspace, owner, draft} = await scene();
    await add(workspace.id, draft.id, owner.id, 'one');
    const res = await request(app).get(notes(workspace.id, draft.id)).query({note: 'not-a-uuid'}).set(as(owner.id));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({highlightedNoteId: null});
    expect((await request(app).get(notes(workspace.id, 'nope')).set(as(owner.id))).status).toBe(404);
  });

  it('a link to a note that is gone or on another post opens the thread without a highlight, and to an older one loads its pages', async () => {
    const {workspace, owner, ig, draft} = await scene();
    const other = await schedulePost(workspace.id, owner.id, ig.id, {status: 'draft'});
    const foreign = await prisma.postNote.create({data: {postId: other.id, userId: owner.id, body: 'elsewhere'}});
    const none = await request(app).get(notes(workspace.id, draft.id)).query({note: foreign.id}).set(as(owner.id));
    expect(none.body.data.highlightedNoteId).toBeNull();
    const oldest = await prisma.postNote.create({data: {postId: draft.id, userId: owner.id, body: 'oldest', createdAt: new Date(Date.UTC(2029, 0, 1))}});
    for (let i = 0; i < 25; i++) await prisma.postNote.create({data: {postId: draft.id, userId: owner.id, body: `n${i}`, createdAt: new Date(Date.UTC(2030, 0, 1, 0, i))}});
    const found = await request(app).get(notes(workspace.id, draft.id)).query({note: oldest.id}).set(as(owner.id));
    expect(found.body.data.highlightedNoteId).toBe(oldest.id);
    expect(found.body.data.data).toHaveLength(26);
  });

  it('an edit drops the mention of someone who no longer sees the post', async () => {
    const {workspace, owner, publisher, requester, ig} = await scene();
    const post = await schedulePost(workspace.id, requester.id, ig.id, {queue: 'next'});
    const bystander = await member(workspace.id, true);
    const note = await prisma.postNote.create({data: {postId: post.id, userId: owner.id, body: `${mention(publisher.id)} ${mention(bystander.id)}`}});
    await prisma.postNoteMention.createMany({data: [{postNoteId: note.id, userId: publisher.id}, {postNoteId: note.id, userId: bystander.id}]});
    const res = await request(app).put(notes(workspace.id, post.id, `/${note.id}`)).set(as(owner.id)).send({body: `${mention(publisher.id)} ${mention(bystander.id)} again`});
    expect(res.body.data.mentions.map((item: {id: string}) => item.id)).toEqual([publisher.id]);
    expect(await prisma.postNoteMention.count({where: {postNoteId: note.id}})).toBe(1);
  });

  it('deleting a note takes its reactions and mentions with it', async () => {
    const {workspace, owner, publisher, draft} = await scene();
    const note = (await add(workspace.id, draft.id, owner.id, `Hi ${mention(publisher.id)}`)).body.data;
    await request(app).put(notes(workspace.id, draft.id, `/${note.id}/reaction`)).set(as(publisher.id)).send({emoji: '🎉'});
    await request(app).delete(notes(workspace.id, draft.id, `/${note.id}`)).set(as(owner.id));
    expect(await prisma.postNoteMention.count({where: {postNoteId: note.id}})).toBe(0);
    expect(await prisma.postNoteReaction.count({where: {postNoteId: note.id}})).toBe(0);
  });

  it('cannot comment on a post from another workspace, nor outside the workspace', async () => {
    const {workspace, draft, publisher} = await scene();
    const other = await approvalScene();
    expect((await add(other.workspace.id, draft.id, other.owner.id, 'nope')).status).toBe(404);
    expect((await add(workspace.id, draft.id, other.owner.id, 'nope')).status).toBe(404);
    expect((await request(app).get(notes(workspace.id, draft.id)).set(as(other.owner.id))).status).toBe(404);
    expect((await request(app).get(notes(workspace.id, draft.id)).set(as(publisher.id))).status).toBe(200);
  });

  it('notes expose only the author id, name and photo', async () => {
    const {workspace, owner, draft} = await scene();
    const res = await add(workspace.id, draft.id, owner.id, 'fields');
    expect(res.body.data.user).toEqual({id: owner.id, name: await emailOf(owner.id), photoUrl: null});
    expect(JSON.stringify(res.body)).not.toMatch(/password|notificationPreference|role/);
  });

  it('a member who needs approval cannot see the notes of another member pending request, and the requester can', async () => {
    const {workspace, requester, publisher, ig} = await scene();
    const other = await member(workspace.id, true);
    const post = await schedulePost(workspace.id, other.id, ig.id, {queue: 'next'});
    await add(workspace.id, post.id, publisher.id, 'for the requester');
    expect((await request(app).get(notes(workspace.id, post.id)).set(as(requester.id))).status).toBe(404);
    expect((await add(workspace.id, post.id, requester.id, 'nosy')).status).toBe(404);
    expect((await request(app).get(notes(workspace.id, post.id)).set(as(other.id))).body.data.data).toHaveLength(1);
  });
});
