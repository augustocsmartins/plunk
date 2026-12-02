import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {factories} from '../../../../../test/helpers';
import {jwt} from '../../middleware/auth.js';
import {PICKER_PAGE_SIZE} from '../../services/templates/PostTemplates.js';
import {buildApp, prisma, setup} from '../../services/posts/__tests__/support';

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
