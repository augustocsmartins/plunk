import request from 'supertest';
import {describe, expect, it, vi} from 'vitest';

import {resolveAccountKey, upsertPublication, writePublicationSnapshot} from '../../services/analytics/AnalyticsStorage.js';
import {factories} from '../../../../../test/helpers';
import {buildAiApp, prisma, provider, reply, setupMember, systemOf, useProvider, userOf} from '../../services/ai/__tests__/support';

// Wraps the report queries so a test can see whether the AI request ran them (they are the aggregation of the results screens).
vi.mock('../../services/analytics/InsightsQueries.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/analytics/InsightsQueries.js')>();
  return {...original, totalsByAccount: vi.fn(original.totalsByAccount), postsByDay: vi.fn(original.postsByDay), topPublications: vi.fn(original.topPublications)};
});
const queries = await import('../../services/analytics/InsightsQueries.js');

const {jwt} = await import('../../middleware/auth.js');
const app = await buildAiApp();
useProvider();

const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const post = (path: string, userId: string, body: Record<string, unknown> = {}) => request(app).post(path).set('Cookie', cookie(userId)).send(body);
const summary = (workspaceId: string, userId: string, query = '?range=7d', body: Record<string, unknown> = {}) => post(`/workspaces/${workspaceId}/insights/ai/summary${query}`, userId, body);
const caption = (workspaceId: string, userId: string, body: Record<string, unknown>) => post(`/workspaces/${workspaceId}/posts/ai/caption`, userId, body);
/** What the results screen does before the AI button can be used: it loads (and so caches) the report of the period. */
const warm = (workspaceId: string, userId: string, query = '?range=7d') => request(app).get(`/workspaces/${workspaceId}/insights${query}`).set('Cookie', cookie(userId));
const byKey = (path: string, key: string, body: Record<string, unknown> = {}) => request(app).post(path).set('Authorization', `Bearer ${key}`).send(body);

const ANSWER = {summary: 'Reactions are up.', ideas: [{title: 'Behind the scenes', body: 'Show how it is made.'}]};

async function withResults() {
  const member = await setupMember();
  const account = await prisma.socialAccount.create({data: {workspaceId: member.workspace.id, platform: 'INSTAGRAM', platformUserId: 'u1', username: 'acme_private_handle', displayName: 'Acme Private Name', createdAt: new Date('2020-01-01')}});
  const key = await resolveAccountKey(account);
  const publication = await upsertPublication({account, accountKey: key, discovered: {remoteId: 'm1', publishedAt: new Date(Date.now() - 2 * 86_400_000), contentType: 'image', excerpt: 'Hello from the launch'}, origin: 'external'});
  await writePublicationSnapshot(publication.id, new Date().toISOString().slice(0, 10), {metrics: {reactions: {value: 5, unit: 'count', timeBasis: 'lifetime', precision: 'exact', availability: 'available', providerMetric: 'likes'}}});
  await factories.createContact({workspaceId: member.workspace.id, email: 'contact.private@example.com'});
  return {...member, account, publication};
}

// Written from scratch (no TryPost counterpart): decision D3 and design 5.2.
describe('POST insights/ai/summary', () => {
  it('summarizes the period the report shows, sending aggregated numbers only, and stores nothing', async () => {
    const s = await withResults();
    reply(ANSWER);
    const res = await summary(s.workspace.id, s.user.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({success: true, data: ANSWER});
    expect(provider.calls).toHaveLength(1);
    const sent = `${systemOf(provider.calls[0])}\n${String(userOf(provider.calls[0]))}`;
    expect(sent).toContain(s.publication.id);
    expect(sent).toContain('Hello from the launch');
    expect(sent).not.toMatch(/acme_private_handle|Acme Private Name|contact\.private|instagram\.com|@example/i);
    expect(await prisma.idea.count({where: {workspaceId: s.workspace.id}})).toBe(0);
  });

  it('answers in the language the person sent', async () => {
    const s = await withResults();
    reply(ANSWER);
    await summary(s.workspace.id, s.user.id, '?range=7d', {locale: 'pt-BR'});
    expect(systemOf(provider.calls[0])).toContain('(pt-BR)');
  });

  it('refuses without a key (503), for a disabled workspace (402), for a stranger and without a session, never calling the provider', async () => {
    const s = await withResults();
    const outsider = await setupMember();
    expect((await summary(s.workspace.id, outsider.user.id)).status).toBe(404);
    expect((await request(app).post(`/workspaces/${s.workspace.id}/insights/ai/summary`)).status).toBe(401);
    await prisma.workspace.update({where: {id: s.workspace.id}, data: {disabled: true}});
    expect((await summary(s.workspace.id, s.user.id)).status).toBe(402);
    await prisma.workspace.update({where: {id: s.workspace.id}, data: {disabled: false}});
    const {vi} = await import('vitest');
    vi.stubEnv('WAVESPEED_API_KEY', '');
    expect((await summary(s.workspace.id, s.user.id)).status).toBe(503);
    expect(provider.calls).toHaveLength(0);
  });

  it('validates the period like the results screens, and refuses a period without results', async () => {
    const s = await withResults();
    for (const query of ['?range=bogus', '?range=custom', '?channels=nope']) expect((await summary(s.workspace.id, s.user.id, query)).status).toBe(422);
    const empty = await setupMember();
    const none = await summary(empty.workspace.id, empty.user.id);
    expect(none.status).toBe(422);
    expect(none.body.message).toBe('There are no results in this period to summarize.');
    expect(provider.calls).toHaveLength(0);
  });

  it('a provider failure is a 502', async () => {
    const s = await withResults();
    reply({status: 500});
    const res = await summary(s.workspace.id, s.user.id);
    expect(res.status).toBe(502);
    expect(res.body.message).toBe('Could not summarize the results. Please try again.');
  });
});

describe('the results the summary reads', () => {
  it('a cold cache still gets a summary (the report is computed by the loader the screens use), and a second request within the TTL reuses the cache', async () => {
    const s = await withResults();
    vi.mocked(queries.totalsByAccount).mockClear();
    vi.mocked(queries.postsByDay).mockClear();
    reply(ANSWER, ANSWER);
    const first = await summary(s.workspace.id, s.user.id);
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual(ANSWER);
    expect(queries.totalsByAccount).toHaveBeenCalledTimes(1);
    expect(queries.postsByDay).toHaveBeenCalledTimes(1);
    expect((await summary(s.workspace.id, s.user.id)).status).toBe(200);
    expect(queries.totalsByAccount).toHaveBeenCalledTimes(1);
    expect(queries.postsByDay).toHaveBeenCalledTimes(1);
    // The screen asking for the same period reads what the summary cached.
    expect((await warm(s.workspace.id, s.user.id)).status).toBe(200);
    expect(queries.totalsByAccount).toHaveBeenCalledTimes(1);
  });
});

describe('REST: the same functions through an API key', () => {
  it('summarizes through /analytics/social/ai/summary and refuses a missing or public key', async () => {
    const s = await withResults();
    const workspace = (await prisma.workspace.findUnique({where: {id: s.workspace.id}}))!;
    reply(ANSWER);
    const ok = await byKey('/analytics/social/ai/summary?range=7d', workspace.secret);
    expect(ok.status).toBe(200);
    expect(ok.body.data).toEqual(ANSWER);
    expect((await request(app).post('/analytics/social/ai/summary')).status).toBe(401);
    expect((await byKey('/analytics/social/ai/summary', workspace.public)).status).toBe(401);
    expect((await byKey('/analytics/social/ai/summary?range=bogus', workspace.secret)).status).toBe(422);
  });

  it('answers 503 without an AI key, like every other AI endpoint', async () => {
    const s = await withResults();
    const workspace = (await prisma.workspace.findUnique({where: {id: s.workspace.id}}))!;
    const {vi} = await import('vitest');
    vi.stubEnv('WAVESPEED_API_KEY', '');
    expect((await byKey('/analytics/social/ai/summary', workspace.secret)).status).toBe(503);
    // The caption keeps working without AI: it is cut at a word (see AiForAgents.test.ts).
    expect((await byKey('/social/ai/caption', workspace.secret, {caption: 'x', platform: 'THREADS'})).status).toBe(200);
  });
});

describe('POST posts/ai/caption and POST /social/ai/caption', () => {
  const LONG = 'palavra '.repeat(200);

  it('returns a caption that fits untouched without calling the provider', async () => {
    const s = await setupMember();
    const res = await caption(s.workspace.id, s.user.id, {caption: 'Short and sweet', platform: 'THREADS'});
    expect(res.status).toBe(200);
    expect(res.body).toEqual({success: true, data: {content: 'Short and sweet'}});
    expect(provider.calls).toHaveLength(0);
  });

  it('shortens a long caption with the model, and cuts it at a word when the answer still overflows', async () => {
    const s = await setupMember();
    reply('A tight caption that fits.', LONG);
    expect((await caption(s.workspace.id, s.user.id, {caption: LONG, platform: 'threads'})).body.data.content).toBe('A tight caption that fits.');
    const cut = (await caption(s.workspace.id, s.user.id, {caption: LONG, platform: 'THREADS'})).body.data.content as string;
    expect(Array.from(cut).length).toBeLessThanOrEqual(500);
    expect(cut.endsWith('palavra')).toBe(true);
  });

  it('honours a tighter limit and keeps an Instagram caption to five hashtags', async () => {
    const s = await setupMember();
    reply('Short one.');
    expect((await caption(s.workspace.id, s.user.id, {caption: LONG, platform: 'THREADS', limit: 100})).body.data.content).toBe('Short one.');
    expect((await caption(s.workspace.id, s.user.id, {caption: 'New #a #b #c #d #e #f', platform: 'INSTAGRAM'})).body.data.content).toBe('New #a #b #c #d #e');
  });

  it('validates the request', async () => {
    const s = await setupMember();
    const fields = async (body: Record<string, unknown>) => ((await caption(s.workspace.id, s.user.id, body)).body.errors as Array<{field: string}>).map(error => error.field);
    expect(await fields({platform: 'THREADS'})).toEqual(['caption']);
    expect(await fields({caption: 'x'})).toEqual(['platform']);
    expect(await fields({caption: 'x', platform: 'MYSPACE'})).toEqual(['platform']);
    expect(await fields({caption: 'x', platform: 'THREADS', limit: 5000})).toEqual(['limit']);
    expect(await fields({caption: 'x', platform: 'THREADS', limit: 'ten'})).toEqual(['limit']);
    expect(await fields({caption: 12, platform: 'THREADS'})).toEqual(['caption']);
    expect(provider.calls).toHaveLength(0);
  });

  it('refuses a stranger and a disabled workspace', async () => {
    const s = await setupMember();
    const outsider = await setupMember();
    expect((await caption(s.workspace.id, outsider.user.id, {caption: 'x', platform: 'THREADS'})).status).toBe(404);
    await prisma.workspace.update({where: {id: s.workspace.id}, data: {disabled: true}});
    expect((await caption(s.workspace.id, s.user.id, {caption: 'x', platform: 'THREADS'})).status).toBe(402);
  });

  it('adapts through the key route', async () => {
    const s = await setupMember();
    const workspace = (await prisma.workspace.findUnique({where: {id: s.workspace.id}}))!;
    reply('A tight caption that fits.');
    const res = await byKey('/social/ai/caption', workspace.secret, {caption: LONG, platform: 'THREADS'});
    expect(res.status).toBe(200);
    expect(res.body.data.content).toBe('A tight caption that fits.');
    expect((await request(app).post('/social/ai/caption').send({caption: 'x', platform: 'THREADS'})).status).toBe(401);
  });
});
