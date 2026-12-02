import request from 'supertest';
import {describe, expect, it, vi} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {wantsEmailFor} from '../../services/NotificationPreferences.js';
import {buildApp, fieldsOf, prisma, setup} from '../../services/posts/__tests__/support';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const show = (userId: string) => request(app).get('/users/@me/notification-preferences').set('Cookie', cookie(userId));
const update = (userId: string, body: unknown) => request(app).patch('/users/@me/notification-preferences').set('Cookie', cookie(userId)).send(body as object);
const row = {postPublished: true, postFailed: true, accountDisconnected: true, postNoteAdded: true, collaboration: true};

// Ported from TryPost: tests/Feature/Settings/NotificationPreferenceTest.php and tests/Unit/Enums/PostAtRiskNotificationPreferenceTest.php.
describe('notification preferences', () => {
  it('require authentication', async () => {
    expect((await request(app).get('/users/@me/notification-preferences')).status).toBe(401);
    expect((await request(app).patch('/users/@me/notification-preferences').send({})).status).toBe(401);
  });

  it('answer every e-mail on for a user who never chose', async () => {
    const {user} = await setup();
    const res = await show(user.id);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({post_published: true, post_failed: true, account_disconnected: true, post_note_added: true, collaboration: true});
  });

  it('let the user update the switches and keep them', async () => {
    const {user} = await setup();
    const res = await update(user.id, {post_published: false, post_failed: true, account_disconnected: false, post_note_added: false, collaboration: false});
    expect(res.status).toBe(200);
    expect(await prisma.notificationPreference.findUniqueOrThrow({where: {userId: user.id}})).toMatchObject({postPublished: false, postFailed: true, accountDisconnected: false, postNoteAdded: false, collaboration: false});
    expect((await show(user.id)).body.data).toMatchObject({post_published: false, account_disconnected: false});
  });

  it('change only the fields received', async () => {
    const {user} = await setup();
    await update(user.id, {post_failed: false});
    await update(user.id, {post_published: false});
    expect(await prisma.notificationPreference.findUniqueOrThrow({where: {userId: user.id}})).toMatchObject({postPublished: false, postFailed: false, accountDisconnected: true});
  });

  it('validate only the fields they receive', async () => {
    const {user} = await setup();
    const res = await update(user.id, {post_published: 'invalid', post_failed: true});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['post_published']);
    expect(await prisma.notificationPreference.findUnique({where: {userId: user.id}})).toBeNull();
  });

  it('belong to one user: another user keeps the defaults', async () => {
    const mine = await setup();
    const other = await setup();
    await update(mine.user.id, {post_published: false});
    expect((await show(other.user.id)).body.data.post_published).toBe(true);
  });

  it('wantsEmailFor respects preferences', () => {
    const preference = {...row, postPublished: false, accountDisconnected: false, postNoteAdded: false};
    expect(wantsEmailFor(preference, 'post_published')).toBe(false);
    expect(wantsEmailFor(preference, 'post_note_added')).toBe(false);
    expect(wantsEmailFor(preference, 'post_failed')).toBe(true);
    expect(wantsEmailFor(preference, 'account_disconnected')).toBe(false);
  });

  it('wantsEmailFor defaults to true when no preferences exist, and never e-mails post ready or mentions', () => {
    for (const type of ['post_published', 'post_failed', 'account_disconnected', 'post_at_risk', 'post_note_added', 'collaboration'] as const) expect(wantsEmailFor(null, type)).toBe(true);
    expect(wantsEmailFor(null, 'post_ready')).toBe(false);
    expect(wantsEmailFor(null, 'mentioned_in_comment')).toBe(false);
  });

  it('PostAtRisk emails follow the account_disconnected preference', () => {
    expect(wantsEmailFor({...row, accountDisconnected: false}, 'post_at_risk')).toBe(false);
    expect(wantsEmailFor({...row, accountDisconnected: true}, 'post_at_risk')).toBe(true);
  });
});
