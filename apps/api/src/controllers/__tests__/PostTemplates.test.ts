import {TEMPLATE_BODY_MAX} from '@plunk/shared';
import request from 'supertest';
import {describe, expect, it, vi} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {jwt} from '../../middleware/auth.js';
import {PICKER_PAGE_SIZE} from '../../services/templates/PostTemplates.js';
import {findLibraryTemplate} from '../../services/templates/TemplateLibrary.js';
import {buildApp, fieldsOf, prisma, setup} from '../../services/posts/__tests__/support';

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const picker = (workspaceId: string, userId: string, query: Record<string, unknown> = {}) => request(app).get(`/workspaces/${workspaceId}/post-templates/picker`).query(query).set('Cookie', cookie(userId));
const destroy = (workspaceId: string, userId: string, id: string) => request(app).delete(`/workspaces/${workspaceId}/post-templates/${id}`).set('Cookie', cookie(userId));
const template = (workspaceId: string, visibility: 'team' | 'personal', userId: string | null, overrides: Record<string, unknown> = {}) =>
  prisma.postTemplate.create({data: {workspaceId, visibility, userId, title: 'Template', body: 'Body', ...overrides}});
/** A second member of the same workspace. */
async function teammate(workspaceId: string) {
  const user = await factories.createUser();
  await prisma.membership.create({data: {userId: user.id, workspaceId, role: 'MEMBER'}});
  return user;
}

// Ported from TryPost: tests/Feature/Create/TemplatePickerTest.php, PostTemplateCrudTest.php (destroy), Models/PostTemplateModelTest.php (scopes).
describe('the template picker', () => {
  it('a user outside the workspace is forbidden and a guest is unauthenticated', async () => {
    const {workspace} = await setup();
    const {user: outsider} = await setup();
    expect((await picker(workspace.id, outsider.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/post-templates/picker`)).status).toBe(401);
  });

  it('lists the library, the team templates and the own personal ones with what the panel needs', async () => {
    const {workspace, user} = await setup();
    await template(workspace.id, 'team', user.id, {title: 'Team one', emoji: '🚀'});
    await template(workspace.id, 'personal', user.id, {title: 'Mine'});
    const res = await picker(workspace.id, user.id);
    expect(res.status).toBe(200);
    expect(res.body.data.library).toHaveLength(45);
    expect(Object.keys(res.body.data.library[0]).sort()).toEqual(['audiences', 'body', 'description', 'emoji', 'featured', 'format', 'goal', 'key', 'title', 'type']);
    expect(res.body.data.team[0]).toMatchObject({title: 'Team one', emoji: '🚀', visibility: 'team', canEdit: true, canChangeVisibility: true});
    expect(res.body.data.personal[0]).toMatchObject({title: 'Mine', visibility: 'personal', canEdit: true, canChangeVisibility: true});
    expect(res.body.data.hasMore).toEqual({team: false, personal: false});
  });

  it('each scope is capped at the page size and flags has_more', async () => {
    const {workspace, user} = await setup();
    for (let n = 0; n < PICKER_PAGE_SIZE + 1; n += 1) await template(workspace.id, 'team', user.id, {title: `T${n}`});
    for (let n = 0; n < PICKER_PAGE_SIZE; n += 1) await template(workspace.id, 'personal', user.id, {title: `P${n}`});
    const res = await picker(workspace.id, user.id);
    expect(res.body.data.team).toHaveLength(PICKER_PAGE_SIZE);
    expect(res.body.data.personal).toHaveLength(PICKER_PAGE_SIZE);
    expect(res.body.data.hasMore).toEqual({team: true, personal: false});
  });

  it('a teammate personal template never leaks through the scopes', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    await template(workspace.id, 'personal', user.id, {title: 'Alice only'});
    const res = await picker(workspace.id, bob.id);
    expect(res.body.data.personal).toEqual([]);
    expect(res.body.data.team).toEqual([]);
  });

  it('orphaned personal templates are hidden and team templates survive their creator', async () => {
    const {workspace, user} = await setup();
    const gone = await factories.createUser();
    await prisma.membership.create({data: {userId: gone.id, workspaceId: workspace.id, role: 'MEMBER'}});
    await template(workspace.id, 'team', gone.id, {title: 'Kept'});
    await template(workspace.id, 'personal', gone.id, {title: 'Lost'});
    await prisma.membership.deleteMany({where: {userId: gone.id}});
    await prisma.user.delete({where: {id: gone.id}});
    const res = await picker(workspace.id, user.id);
    expect(res.body.data.team.map((row: {title: string; author: string | null}) => [row.title, row.author])).toEqual([['Kept', null]]);
    expect(res.body.data.personal).toEqual([]);
  });

  it('search filters the library, team and personal lists together', async () => {
    const {workspace, user} = await setup();
    await template(workspace.id, 'team', user.id, {title: 'Zebra launch'});
    await template(workspace.id, 'team', user.id, {title: 'Other'});
    await template(workspace.id, 'personal', user.id, {title: 'My ZEBRA idea'});
    await template(workspace.id, 'personal', user.id, {title: 'Nope'});
    const res = await picker(workspace.id, user.id, {search: 'zebra'});
    expect(res.body.data.library).toHaveLength(0);
    expect(res.body.data.team).toHaveLength(1);
    expect(res.body.data.personal).toHaveLength(1);
    expect((await picker(workspace.id, user.id, {search: 'five-minute'})).body.data.library[0].key).toBe('quick_win');
  });

  it('the library copy follows the language asked for', async () => {
    const {workspace, user} = await setup();
    const res = await picker(workspace.id, user.id, {locale: 'pt-BR', search: 'quinze'});
    const pt = await picker(workspace.id, user.id, {locale: 'pt-BR'});
    const en = await picker(workspace.id, user.id);
    expect(res.status).toBe(200);
    expect(pt.body.data.library[0].title).not.toBe(en.body.data.library[0].title);
    expect(en.body.data.library[0].title).toBe('The five-minute fix');
  });

  it('a search over 100 characters is truncated, not rejected', async () => {
    const {workspace, user} = await setup();
    expect((await picker(workspace.id, user.id, {search: 'a'.repeat(150)})).status).toBe(200);
  });

  it('a teammate team template can be changed by anyone but its visibility only by the creator', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    await template(workspace.id, 'team', user.id);
    const row = (await picker(workspace.id, bob.id)).body.data.team[0];
    expect(row).toMatchObject({canEdit: true, canChangeVisibility: false});
  });
});

describe('deleting a template', () => {
  it('a member can delete a team template but not a teammate personal one', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    const team = await template(workspace.id, 'team', user.id);
    const personal = await template(workspace.id, 'personal', user.id);
    expect((await destroy(workspace.id, bob.id, team.id)).status).toBe(204);
    expect(await prisma.postTemplate.findUnique({where: {id: team.id}})).toBeNull();
    expect((await destroy(workspace.id, bob.id, personal.id)).status).toBe(404);
    expect(await prisma.postTemplate.findUnique({where: {id: personal.id}})).not.toBeNull();
    expect((await destroy(workspace.id, user.id, personal.id)).status).toBe(204);
  });

  it('an orphaned personal template is denied to everyone', async () => {
    const {workspace, user} = await setup();
    const orphan = await template(workspace.id, 'personal', null);
    expect((await destroy(workspace.id, user.id, orphan.id)).status).toBe(404);
  });

  it('a user outside the workspace is forbidden on every write endpoint', async () => {
    const {workspace, user} = await setup();
    const {user: outsider} = await setup();
    const row = await template(workspace.id, 'team', user.id);
    expect((await destroy(workspace.id, outsider.id, row.id)).status).toBe(404);
    expect((await request(app).delete(`/workspaces/${workspace.id}/post-templates/${row.id}`)).status).toBe(401);
    expect(await prisma.postTemplate.findUnique({where: {id: row.id}})).not.toBeNull();
  });

  it('a template from another workspace is forbidden on every endpoint', async () => {
    const {workspace, user} = await setup();
    const {workspace: other, user: otherUser} = await setup();
    const foreign = await template(other.id, 'team', otherUser.id);
    expect((await destroy(workspace.id, user.id, foreign.id)).status).toBe(404);
    expect(await prisma.postTemplate.findUnique({where: {id: foreign.id}})).not.toBeNull();
  });

  it('deleting the workspace cascades to its templates', async () => {
    const {workspace, user} = await setup();
    const row = await template(workspace.id, 'team', user.id);
    await prisma.workspace.delete({where: {id: workspace.id}});
    expect(await prisma.postTemplate.findUnique({where: {id: row.id}})).toBeNull();
  });
});

const http = (method: 'get' | 'post' | 'put' | 'delete', path: string, userId: string, body?: unknown, query?: Record<string, unknown>, headers: Record<string, string> = {}) => {
  const req = request(app)[method](path).set('Cookie', cookie(userId));
  for (const [name, value] of Object.entries(headers)) req.set(name, value);
  if (query) req.query(query);
  return body === undefined ? req : req.send(body as object);
};
const payload = (overrides: Record<string, unknown> = {}) => ({emoji: '🚀', title: 'Launch day', description: 'Announce the launch.', body: '• Hook\n• Proof', visibility: 'personal', ...overrides});
const store = (workspaceId: string, userId: string, body: unknown) => http('post', `/workspaces/${workspaceId}/post-templates`, userId, body);
const edit = (workspaceId: string, userId: string, id: string, body: unknown) => http('put', `/workspaces/${workspaceId}/post-templates/${id}`, userId, body);
const copy = (workspaceId: string, userId: string, id: string, body: unknown, headers: Record<string, string> = {}) => http('post', `/workspaces/${workspaceId}/post-templates/${id}/duplicate`, userId, body, undefined, headers);
const copyLibrary = (workspaceId: string, userId: string, key: string, body: unknown, headers: Record<string, string> = {}) => http('post', `/workspaces/${workspaceId}/post-templates/library/${key}/duplicate`, userId, body, undefined, headers);
const page = (workspaceId: string, userId: string, query: Record<string, unknown> = {}) => http('get', `/workspaces/${workspaceId}/create/templates`, userId, undefined, query);

// Ported from TryPost: tests/Feature/Create/PostTemplateCrudTest.php (create, edit, duplicate; the redirects are the JSON answers here).
describe('template create, edit and duplicate', () => {
  it('storing a personal template stores it for the creator in the workspace', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, payload());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({title: 'Launch day', visibility: 'personal', canChangeVisibility: true, canEdit: true, author: expect.any(String)});
    expect(await prisma.postTemplate.findFirstOrThrow({}).then(row => [row.userId, row.workspaceId, row.visibility])).toEqual([user.id, workspace.id, 'personal']);
  });

  it('store validation rejects missing fields, long bodies and unknown visibilities', async () => {
    const {workspace, user} = await setup();
    expect(fieldsOf((await store(workspace.id, user.id, payload({title: ''}))).body)).toEqual(['title']);
    expect(fieldsOf((await store(workspace.id, user.id, payload({body: ''}))).body)).toEqual(['body']);
    expect(fieldsOf((await store(workspace.id, user.id, payload({body: 'a'.repeat(TEMPLATE_BODY_MAX + 1)}))).body)).toEqual(['body']);
    expect(fieldsOf((await store(workspace.id, user.id, payload({visibility: 'public'}))).body)).toEqual(['visibility']);
    expect(await prisma.postTemplate.count()).toBe(0);
  });

  it('the creator updates every field including visibility', async () => {
    const {workspace, user} = await setup();
    const row = await template(workspace.id, 'personal', user.id);
    const res = await edit(workspace.id, user.id, row.id, payload({visibility: 'team', title: 'Renamed'}));
    expect(res.status).toBe(200);
    expect(await prisma.postTemplate.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({title: 'Renamed', emoji: '🚀', description: 'Announce the launch.', body: '• Hook\n• Proof', visibility: 'team'});
  });

  it('another member can edit a team template', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    const row = await template(workspace.id, 'team', user.id);
    expect((await edit(workspace.id, bob.id, row.id, payload({visibility: 'team', title: 'Edited by Bob'}))).status).toBe(200);
    expect(await prisma.postTemplate.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({title: 'Edited by Bob', userId: user.id});
  });

  it('only the creator changes visibility', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    const row = await template(workspace.id, 'team', user.id, {title: 'Original'});
    const res = await edit(workspace.id, bob.id, row.id, payload({visibility: 'personal'}));
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['visibility']);
    expect(res.body.errors[0].message).toBe('Only the creator can change who can see this template.');
    expect(await prisma.postTemplate.findUniqueOrThrow({where: {id: row.id}})).toMatchObject({visibility: 'team', title: 'Original'});
  });

  it('an update sends only what changes', async () => {
    const {workspace, user} = await setup();
    const row = await template(workspace.id, 'team', user.id, {title: 'Keep', description: 'Desc'});
    const res = await edit(workspace.id, user.id, row.id, {title: 'Changed'});
    expect(res.body.data).toMatchObject({title: 'Changed', description: 'Desc', visibility: 'team'});
    expect(fieldsOf((await edit(workspace.id, user.id, row.id, {title: ''})).body)).toEqual(['title']);
  });

  it('duplicating a custom template adds the copy suffix and puts the copy in the target scope', async () => {
    const {workspace, user} = await setup();
    const source = await template(workspace.id, 'personal', user.id, {title: 'Weekly recap'});
    const res = await copy(workspace.id, user.id, source.id, {visibility: 'team'});
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({title: 'Weekly recap (copy)', visibility: 'team'});
    expect(await prisma.postTemplate.findUniqueOrThrow({where: {id: res.body.data.id}})).toMatchObject({userId: user.id, body: source.body});
  });

  it('duplicating a library template copies the strings of the actor locale', async () => {
    const {workspace, user} = await setup();
    const pt = findLibraryTemplate('origin_story', 'pt-BR')!;
    const res = await copyLibrary(workspace.id, user.id, 'origin_story', {visibility: 'personal'}, {'Accept-Language': 'pt-BR'});
    expect(res.status).toBe(201);
    expect(await prisma.postTemplate.findUniqueOrThrow({where: {id: res.body.data.id}})).toMatchObject({title: `${pt.title} (cópia)`, description: pt.description, body: pt.body, emoji: '🌱', userId: user.id, visibility: 'personal'});
    const english = await copyLibrary(workspace.id, user.id, 'quick_win', {visibility: 'team'});
    expect(english.body.data.title).toBe(`${findLibraryTemplate('quick_win', 'en')!.title} (copy)`);
    expect((await copyLibrary(workspace.id, user.id, 'nope', {visibility: 'team'})).status).toBe(404);
  });

  it('a duplicate needs a known visibility', async () => {
    const {workspace, user} = await setup();
    const source = await template(workspace.id, 'team', user.id);
    expect(fieldsOf((await copy(workspace.id, user.id, source.id, {})).body)).toEqual(['visibility']);
    expect(fieldsOf((await copyLibrary(workspace.id, user.id, 'quick_win', {visibility: 'x'})).body)).toEqual(['visibility']);
  });

  it('a member can duplicate a teammate team template', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    const source = await template(workspace.id, 'team', user.id, {title: 'Shared'});
    const res = await copy(workspace.id, bob.id, source.id, {visibility: 'personal'});
    expect(await prisma.postTemplate.findUniqueOrThrow({where: {id: res.body.data.id}})).toMatchObject({userId: bob.id, visibility: 'personal', title: 'Shared (copy)'});
  });

  it('duplicating a custom template uses the actor locale for the suffix', async () => {
    const {workspace, user} = await setup();
    const source = await template(workspace.id, 'team', user.id, {title: 'Recap'});
    expect((await copy(workspace.id, user.id, source.id, {visibility: 'team'}, {'Accept-Language': 'pt-BR'})).body.data.title).toBe('Recap (cópia)');
    expect((await copy(workspace.id, user.id, source.id, {visibility: 'team', locale: 'pt-BR'})).body.data.title).toBe('Recap (cópia)');
  });

  it('duplicate titles are cut to 120 characters, not width', async () => {
    const {workspace, user} = await setup();
    const title = '日'.repeat(120);
    const source = await template(workspace.id, 'team', user.id, {title});
    const res = await copy(workspace.id, user.id, source.id, {visibility: 'team'});
    expect([...res.body.data.title]).toHaveLength(120);
    expect(res.body.data.title).toBe(title);
  });

  it('the emoji is limited to 16 characters', async () => {
    const {workspace, user} = await setup();
    expect(fieldsOf((await store(workspace.id, user.id, payload({emoji: 'a'.repeat(17)}))).body)).toEqual(['emoji']);
    expect((await store(workspace.id, user.id, payload({emoji: 'a'.repeat(16)}))).status).toBe(201);
  });

  it('the same routes answer JSON with what the page needs and nothing is flashed', async () => {
    const {workspace, user} = await setup();
    const created = await store(workspace.id, user.id, payload());
    expect(Object.keys(created.body.data).sort()).toEqual(['author', 'body', 'canChangeVisibility', 'canEdit', 'createdAt', 'description', 'emoji', 'id', 'title', 'visibility']);
    const id = created.body.data.id as string;
    expect((await edit(workspace.id, user.id, id, payload({title: 'Updated'}))).body.data.title).toBe('Updated');
    expect((await copy(workspace.id, user.id, id, {visibility: 'team'})).body.data.title).toBe('Updated (copy)');
    expect((await copyLibrary(workspace.id, user.id, 'quick_win', {visibility: 'team'})).status).toBe(201);
    expect((await destroy(workspace.id, user.id, id)).status).toBe(204);
    expect(fieldsOf((await store(workspace.id, user.id, payload({title: ''}))).body)).toEqual(['title']);
    const bob = await teammate(workspace.id);
    const aliceOnly = await template(workspace.id, 'personal', user.id);
    expect((await edit(workspace.id, bob.id, aliceOnly.id, payload())).status).toBe(404);
    expect((await destroy(workspace.id, bob.id, aliceOnly.id)).status).toBe(404);
    expect((await copy(workspace.id, bob.id, aliceOnly.id, {visibility: 'team'})).status).toBe(404);
  });

  it('a user outside the workspace is forbidden on every write endpoint', async () => {
    const {workspace, user} = await setup();
    const {user: outsider} = await setup();
    const row = await template(workspace.id, 'team', user.id);
    const responses = await Promise.all([
      store(workspace.id, outsider.id, payload()),
      edit(workspace.id, outsider.id, row.id, payload()),
      destroy(workspace.id, outsider.id, row.id),
      copy(workspace.id, outsider.id, row.id, {visibility: 'team'}),
      copyLibrary(workspace.id, outsider.id, 'quick_win', {visibility: 'team'}),
    ]);
    for (const res of responses) expect(res.status).toBe(404);
    expect(await prisma.postTemplate.count()).toBe(1);
  });

  it('a template from another workspace is forbidden on every endpoint', async () => {
    const {workspace, user} = await setup();
    const {workspace: other, user: stranger} = await setup();
    const foreign = await template(other.id, 'team', stranger.id);
    expect((await edit(workspace.id, user.id, foreign.id, payload({visibility: 'team'}))).status).toBe(404);
    expect((await destroy(workspace.id, user.id, foreign.id)).status).toBe(404);
    expect((await copy(workspace.id, user.id, foreign.id, {visibility: 'team'})).status).toBe(404);
    expect(await prisma.postTemplate.findUnique({where: {id: foreign.id}})).not.toBeNull();
  });
});

// Ported from TryPost: tests/Feature/Create/TemplatesPageTest.php; the infinite scroll is a keyset cursor.
describe('the templates page', () => {
  it('discover is the default view with the featured band and capped rows', async () => {
    const {workspace, user} = await setup();
    await template(workspace.id, 'team', user.id);
    await template(workspace.id, 'team', user.id);
    await template(workspace.id, 'personal', user.id);
    const {data} = (await page(workspace.id, user.id)).body;
    expect(data.view).toBe('discover');
    expect(data.counts).toEqual({discover: 45, team: 2, personal: 1});
    expect(data.library.featured).toHaveLength(3);
    expect(data.library.rows).toHaveLength(8);
    expect(data.library.rows[0]).toMatchObject({type: 'tip', total: 12});
    expect(data.library.rows[0].templates).toHaveLength(10);
    expect(data.library.rows[2]).toMatchObject({type: 'story', total: 17});
    expect(data.library.rows[2].templates).toHaveLength(10);
    expect(data.templates).toBeUndefined();
  });

  it('filters are AND across facets and garbage values are ignored', async () => {
    const {workspace, user} = await setup();
    const res = await page(workspace.id, user.id, {types: ['tip'], goals: ['education']});
    expect(res.body.data.library.results.map((row: {key: string}) => row.key)).toEqual(['quick_win', 'mistake_to_avoid', 'faq_answer', 'beginner_guide', 'shortcut', 'common_setting']);
    expect(res.body.data.filters).toMatchObject({types: ['tip'], goals: ['education']});
    const garbage = (await page(workspace.id, user.id, {types: ['nonsense'], view: 'garbage'})).body.data;
    expect(garbage).toMatchObject({view: 'discover', filters: {types: []}});
    expect(garbage.library.rows).toHaveLength(8);
  });

  it('team view paginates newest first and search narrows it', async () => {
    const {workspace, user} = await setup();
    await template(workspace.id, 'team', user.id, {title: 'Old', createdAt: new Date(Date.now() - 3 * 86_400_000)});
    const launch = await template(workspace.id, 'team', user.id, {title: 'Product Launch', createdAt: new Date(Date.now() - 86_400_000)});
    const fresh = await template(workspace.id, 'team', user.id, {title: 'New', createdAt: new Date()});
    const first = (await page(workspace.id, user.id, {view: 'team', limit: 2})).body.data;
    expect(first.library).toBeUndefined();
    expect(first.templates.data.map((row: {id: string}) => row.id)).toEqual([fresh.id, launch.id]);
    expect(first.templates.nextCursor).toEqual(expect.any(String));
    const next = (await page(workspace.id, user.id, {view: 'team', limit: 2, cursor: first.templates.nextCursor})).body.data;
    expect(next.templates.data.map((row: {title: string}) => row.title)).toEqual(['Old']);
    const found = (await page(workspace.id, user.id, {view: 'team', search: 'LAUNCH'})).body.data;
    expect(found.templates.data.map((row: {id: string}) => row.id)).toEqual([launch.id]);
    expect(found.filters.search).toBe('LAUNCH');
  });

  it('the user template search matches the title and description but not the body', async () => {
    const {workspace, user} = await setup();
    const byTitle = await template(workspace.id, 'team', user.id, {title: 'Zebra tips', description: 'x', body: 'x'});
    const byDescription = await template(workspace.id, 'team', user.id, {title: 'One', description: 'About zebra', body: 'x'});
    await template(workspace.id, 'team', user.id, {title: 'Two', description: 'x', body: 'zebra only in the body'});
    const res = await page(workspace.id, user.id, {view: 'team', search: 'zebra'});
    expect(res.body.data.templates.data.map((row: {id: string}) => row.id).sort()).toEqual([byTitle.id, byDescription.id].sort());
  });

  it('non-array facets and search are ignored instead of failing', async () => {
    const {workspace, user} = await setup();
    const res = await page(workspace.id, user.id, {types: 'tip', search: ['x', 'y']});
    expect(res.status).toBe(200);
    expect(res.body.data.filters).toMatchObject({types: ['tip'], search: null});
    expect(res.body.data.library.results).toBeDefined();
  });

  it('the counts are skipped on partial visits that do not ask for them', async () => {
    const {workspace, user} = await setup();
    expect((await page(workspace.id, user.id)).body.data.counts).toBeDefined();
    expect((await page(workspace.id, user.id, {counts: 0})).body.data.counts).toBeUndefined();
  });

  it('a teammate personal template never appears in the list or the counts', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    await template(workspace.id, 'personal', user.id);
    const bobs = await template(workspace.id, 'personal', bob.id);
    const res = (await page(workspace.id, bob.id, {view: 'personal'})).body.data;
    expect(res.counts.personal).toBe(1);
    expect(res.templates.data.map((row: {id: string}) => row.id)).toEqual([bobs.id]);
  });

  it('the list carries what the detail and editor dialogs need', async () => {
    const {workspace, user} = await setup();
    const bob = await teammate(workspace.id);
    const mine = await template(workspace.id, 'personal', user.id);
    expect((await page(workspace.id, user.id, {view: 'personal'})).body.data.templates.data[0]).toMatchObject({id: mine.id, body: mine.body, canEdit: true, canChangeVisibility: true});
    const team = await template(workspace.id, 'team', user.id);
    expect((await page(workspace.id, bob.id, {view: 'team'})).body.data.templates.data[0]).toMatchObject({id: team.id, canEdit: true, canChangeVisibility: false});
  });

  it('the library cards carry the resolved strings the detail dialog shows', async () => {
    const {workspace, user} = await setup();
    const res = await page(workspace.id, user.id, {}, undefined);
    const featured = res.body.data.library.featured[0];
    const en = findLibraryTemplate(featured.key, 'en')!;
    expect(featured).toMatchObject({title: en.title, body: en.body, description: en.description});
    const pt = (await http('get', `/workspaces/${workspace.id}/create/templates`, user.id, undefined, undefined, {'Accept-Language': 'pt-BR'})).body.data.library.featured[0];
    expect(pt.title).toBe(findLibraryTemplate(pt.key, 'pt-BR')!.title);
  });

  it('a user outside the workspace cannot open the templates page', async () => {
    const {workspace} = await setup();
    const {user: outsider} = await setup();
    expect((await page(workspace.id, outsider.id)).status).toBe(404);
    expect((await request(app).get(`/workspaces/${workspace.id}/create/templates`)).status).toBe(401);
  });

  it('query count does not grow with the number of templates', async () => {
    const {workspace, user} = await setup();
    const {prisma: appPrisma} = await import('../../database/prisma.js');
    const calls = async () => {
      const spy = vi.spyOn(appPrisma.postTemplate, 'findMany');
      await picker(workspace.id, user.id);
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };
    await template(workspace.id, 'team', user.id);
    const few = await calls();
    for (let n = 0; n < 10; n += 1) await template(workspace.id, n % 2 ? 'team' : 'personal', user.id);
    expect(await calls()).toBe(few);
  });
});
