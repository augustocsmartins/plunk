import {Readable} from 'node:stream';
import request from 'supertest';
import {describe, expect, it, vi} from 'vitest';

import {upload} from '../../services/posts/__tests__/support';
import {buildAiApp, prisma, provider, reply, setupMember, systemOf, useProvider, userOf} from '../../services/ai/__tests__/support';

vi.mock('../../services/S3Service.js', () => ({
  publicUrlFor: (key: string) => `https://midia.example.com/${key}`,
  readObject: async () => ({body: Readable.from([Buffer.from('img')]), contentType: 'image/jpeg', size: 3}),
}));

const {jwt} = await import('../../middleware/auth.js');
const app = await buildAiApp();
useProvider();

const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const generate = (workspaceId: string, userId: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  request(app).post(`/workspaces/${workspaceId}/create/ideas/generate`).set('Cookie', cookie(userId)).set(headers).send(body);
const assist = (workspaceId: string, userId: string, body: Record<string, unknown>) =>
  request(app).post(`/workspaces/${workspaceId}/posts/ai/assist`).set('Cookie', cookie(userId)).send(body);
const altText = (workspaceId: string, userId: string, body: Record<string, unknown>) =>
  request(app).post(`/workspaces/${workspaceId}/posts/ai/alt-text`).set('Cookie', cookie(userId)).send(body);

const PAYLOAD = {business: 'Handmade ceramics studio', audience: 'Home decor lovers'};
const IDEA = {title: 'Behind the kiln', body: 'Show the firing process.'};
const fields = (body: {errors?: Array<{field: string}>}) => (body.errors ?? []).map(error => error.field);

// Ported from TryPost: tests/Feature/Create/GenerateIdeaTest.php and the AI cases of tests/Feature/Create/IdeasAiFlowTest.php.
describe('POST create/ideas/generate', () => {
  it('returns one generated idea without storing it', async () => {
    const {workspace, user} = await setupMember();
    reply(IDEA);
    const res = await generate(workspace.id, user.id, PAYLOAD);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({success: true, data: IDEA});
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('prompts the model exactly once per request, with the answers in the instructions and a fixed request as the user message', async () => {
    const {workspace, user} = await setupMember();
    reply(IDEA);
    await generate(workspace.id, user.id, PAYLOAD);
    expect(provider.calls).toHaveLength(1);
    expect(userOf(provider.calls[0])).toBe('Suggest one content idea.');
    expect(provider.calls[0]?.body.temperature).toBe(0.8);
  });

  it('reads the idea out of a fenced answer', async () => {
    const {workspace, user} = await setupMember();
    reply('```json\n{"title":"Behind the kiln","body":"Show the firing process."}\n```');
    expect((await generate(workspace.id, user.id, PAYLOAD)).body.data).toEqual(IDEA);
  });

  it('stops a disabled workspace before the model is called (402) and an unconfigured server (503)', async () => {
    const {workspace, user} = await setupMember();
    await prisma.workspace.update({where: {id: workspace.id}, data: {disabled: true}});
    expect((await generate(workspace.id, user.id, PAYLOAD)).status).toBe(402);
    vi.stubEnv('WAVESPEED_API_KEY', '');
    expect((await generate(workspace.id, user.id, PAYLOAD)).status).toBe(503);
    expect(provider.calls).toHaveLength(0);
    expect(await prisma.idea.count()).toBe(0);
  });

  it.each(['business', 'audience'])('requires the %s', async field => {
    const {workspace, user} = await setupMember();
    for (const value of [null, '', '   ']) {
      const res = await generate(workspace.id, user.id, {...PAYLOAD, [field]: value});
      expect(res.status).toBe(422);
      expect(fields(res.body)).toEqual([field]);
    }
    expect((await generate(workspace.id, user.id, {...PAYLOAD, [field]: 'x'.repeat(1001)})).status).toBe(422);
    expect(provider.calls).toHaveLength(0);
  });

  it('takes optional notes of up to 10000 characters', async () => {
    const {workspace, user} = await setupMember();
    const tooLong = await generate(workspace.id, user.id, {...PAYLOAD, notes: 'a'.repeat(10_001)});
    expect(tooLong.status).toBe(422);
    expect(fields(tooLong.body)).toEqual(['notes']);
    expect(provider.calls).toHaveLength(0);
    reply(IDEA, IDEA);
    expect((await generate(workspace.id, user.id, PAYLOAD)).status).toBe(200);
    expect((await generate(workspace.id, user.id, {...PAYLOAD, notes: 'Launch next week'})).status).toBe(200);
    expect(systemOf(provider.calls[0])).not.toContain('Notes:');
    expect(systemOf(provider.calls[1])).toContain('Launch next week');
  });

  it('uses the language of the requester and only their answers', async () => {
    const {workspace, user} = await setupMember();
    reply(IDEA);
    await generate(workspace.id, user.id, {...PAYLOAD, locale: 'pt-BR'});
    const instructions = systemOf(provider.calls[0]);
    expect(instructions).toContain('Brazilian Portuguese (pt-BR)');
    expect(instructions).toContain('Handmade ceramics studio');
    expect(instructions).toContain('Home decor lovers');
    const sent = JSON.stringify(provider.calls[0]);
    for (const secret of [user.email, user.id, workspace.id, workspace.name]) expect(sent).not.toContain(String(secret));
  });

  it('refuses a user outside the workspace and an anonymous one without calling the model', async () => {
    const {workspace} = await setupMember();
    const {user: outsider} = await setupMember();
    expect((await generate(workspace.id, outsider.id, PAYLOAD)).status).toBe(404);
    expect((await request(app).post(`/workspaces/${workspace.id}/create/ideas/generate`).send(PAYLOAD)).status).toBe(401);
    expect(provider.calls).toHaveLength(0);
  });

  it('sends user data to the model unescaped', async () => {
    const {workspace, user} = await setupMember();
    reply(IDEA);
    await generate(workspace.id, user.id, {business: "Joe's R&D <lab>", audience: 'Q&A "fans"', notes: "Don't use &"});
    const instructions = systemOf(provider.calls[0]);
    for (const text of ["Joe's R&D <lab>", 'Q&A "fans"', "Don't use &"]) expect(instructions).toContain(text);
  });

  it('bounds what the model answers', async () => {
    const {workspace, user} = await setupMember();
    reply({title: 'x'.repeat(400), body: 'y'.repeat(12_000)});
    const {title, body} = (await generate(workspace.id, user.id, PAYLOAD)).body.data;
    expect(Array.from(title)).toHaveLength(255);
    expect(Array.from(body)).toHaveLength(10_000);
  });

  it.each([
    ['an empty title', {title: '   ', body: 'b'}],
    ['no title', {body: 'b'}],
    ['an answer that is not JSON', 'Sorry, no idea.'],
  ])('fails with a message on %s', async (_name, answer) => {
    const {workspace, user} = await setupMember();
    reply(answer);
    const res = await generate(workspace.id, user.id, PAYLOAD);
    expect(res.status).toBe(502);
    expect(res.body.message).toBe('Could not generate ideas. Try again.');
    expect(await prisma.idea.count()).toBe(0);
  });

  it.each([
    ['overloaded', {status: 529}],
    ['connection', new TypeError('fetch failed')],
  ])('answers a translated bad gateway when the provider fails: %s', async (_name, failure) => {
    const {workspace, user} = await setupMember();
    reply(failure);
    const res = await generate(workspace.id, user.id, PAYLOAD);
    expect(res.status).toBe(502);
    expect(res.body.message).toBe('Could not generate ideas. Try again.');
  });
});

describe('AI of every role', () => {
  it.each(['OWNER', 'ADMIN', 'MEMBER'] as const)('a %s can use the idea generator, the alt text and the assistant', async role => {
    const {workspace, user} = await setupMember(role);
    const {row} = await upload(workspace.id);
    reply(IDEA, 'A photo.', 'Better caption');
    expect((await generate(workspace.id, user.id, {business: 'a', audience: 'b'})).status).toBe(200);
    expect((await altText(workspace.id, user.id, {media_id: row.id})).body.data.alt_text).toBe('A photo.');
    expect((await assist(workspace.id, user.id, {mode: 'rephrase', current_content: 'Olá mundo'})).body.data.content).toBe('Better caption');
  });

  it('a user outside the workspace gets no AI of any kind', async () => {
    const {workspace} = await setupMember();
    const {user: outsider} = await setupMember();
    const {row} = await upload(workspace.id);
    expect((await assist(workspace.id, outsider.id, {mode: 'rephrase', current_content: 'Hello'})).status).toBe(404);
    expect((await altText(workspace.id, outsider.id, {media_id: row.id})).status).toBe(404);
    expect((await generate(workspace.id, outsider.id, {business: 'a', audience: 'b'})).status).toBe(404);
    expect(provider.calls).toHaveLength(0);
  });

  it('a disabled workspace stops the alt text before the model is called', async () => {
    const {workspace, user} = await setupMember();
    const {row} = await upload(workspace.id);
    await prisma.workspace.update({where: {id: workspace.id}, data: {disabled: true}});
    expect((await altText(workspace.id, user.id, {media_id: row.id})).status).toBe(402);
    expect(provider.calls).toHaveLength(0);
  });

  it.each(['ideas', 'alt-text'])('the %s endpoint keeps its rate limit of ten a minute', async endpoint => {
    const {workspace, user} = await setupMember();
    const {row} = await upload(workspace.id);
    const call = () => (endpoint === 'ideas' ? generate(workspace.id, user.id, {business: 'a', audience: 'b'}) : altText(workspace.id, user.id, {media_id: row.id}));
    reply(...Array.from({length: 10}, () => (endpoint === 'ideas' ? IDEA : 'A photo.')));
    for (let i = 0; i < 10; i++) expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
  });

  it('each endpoint has a budget of its own', async () => {
    const {workspace, user} = await setupMember();
    reply(...Array.from({length: 11}, () => IDEA));
    for (let i = 0; i < 10; i++) await generate(workspace.id, user.id, {business: 'a', audience: 'b'});
    reply('ok');
    expect((await assist(workspace.id, user.id, {mode: 'generate', prompt: 'announce our summer launch today'})).status).toBe(200);
  });
});
