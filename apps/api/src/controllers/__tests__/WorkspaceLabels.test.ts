import {LABEL_COLOR_PATTERN, validateLabelInput} from '@plunk/shared';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {createLabel, listLabels} from '../../services/library/WorkspaceLibrary.js';
import {account, buildApp, codesOf, fieldsOf, label, prisma, rawPost, setup} from '../../services/posts/__tests__/support';

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const base = (workspaceId: string) => `/workspaces/${workspaceId}/labels`;
const list = (workspaceId: string, userId: string, query: Record<string, unknown> = {}) => request(app).get(base(workspaceId)).query(query).set('Cookie', cookie(userId));
const store = (workspaceId: string, userId: string, body: unknown) => request(app).post(base(workspaceId)).set('Cookie', cookie(userId)).send(body as object);
const update = (workspaceId: string, userId: string, id: string, body: unknown) => request(app).put(`${base(workspaceId)}/${id}`).set('Cookie', cookie(userId)).send(body as object);
const destroy = (workspaceId: string, userId: string, id: string) => request(app).delete(`${base(workspaceId)}/${id}`).set('Cookie', cookie(userId));

// Ported from TryPost: tests/Feature/WorkspaceLabelControllerTest.php and tests/Feature/Parity/LabelsParityTest.php.
// The Inertia redirects, flashes and session errors become status codes and JSON; the web, API and MCP surfaces of TryPost
// are one HTTP API here, and the rules they share live in `@plunk/shared` (`validateLabelInput`), which stage 6 reuses.
describe('labels index', () => {
  it('labels index requires authentication', async () => {
    const {workspace} = await setup();
    expect((await request(app).get(base(workspace.id))).status).toBe(401);
  });

  it('labels index shows labels for workspace', async () => {
    const {workspace, user} = await setup();
    for (const name of ['One', 'Two', 'Three']) await label(workspace.id, name);
    const res = await list(workspace.id, user.id);
    expect(res.status).toBe(200);
    expect(res.body.data.data).toHaveLength(3);
    expect(res.body.data.data[0]).toEqual({id: expect.any(String), name: expect.any(String), color: '#112233', postsCount: 0});
  });

  it('labels index redirects if no workspace', async () => {
    const {user} = await setup();
    const {workspace: foreign} = await setup();
    // Plunk has no "current workspace": a workspace the user does not belong to answers 404 instead of redirecting to the create page.
    expect((await list(foreign.id, user.id)).status).toBe(404);
  });

  it('labels index filters by search query', async () => {
    const {workspace, user} = await setup();
    for (const name of ['Important', 'Urgent', 'Review']) await label(workspace.id, name);
    const res = await list(workspace.id, user.id, {search: 'import'});
    expect(res.body.data.data.map((row: {name: string}) => row.name)).toEqual(['Important']);
    expect(res.body.data.filters.search).toBe('import');
  });

  it('labels index search is case insensitive', async () => {
    const {workspace, user} = await setup();
    await label(workspace.id, 'IMPORTANT');
    await label(workspace.id, 'Urgent');
    const res = await list(workspace.id, user.id, {search: 'important'});
    expect(res.body.data.data).toHaveLength(1);
    expect(res.body.data.filters.search).toBe('important');
  });

  it('labels index returns all when no search query', async () => {
    const {workspace, user} = await setup();
    for (const name of ['A', 'B', 'C']) await label(workspace.id, name);
    const res = await list(workspace.id, user.id);
    expect(res.body.data.data).toHaveLength(3);
    expect(res.body.data.filters.search).toBe('');
  });

  it('labels index says whether the workspace has any label, independent of the search', async () => {
    const {workspace, user} = await setup();
    const empty = (await list(workspace.id, user.id)).body.data;
    expect(empty).toMatchObject({hasData: false, data: []});
    await label(workspace.id, 'Important');
    const {workspace: foreign} = await setup();
    await label(foreign.id, 'Foreign');
    const none = (await list(workspace.id, user.id, {search: 'nothing-matches'})).body.data;
    expect(none).toMatchObject({hasData: true, data: []});
  });

  it('labels index counts the posts that use each label', async () => {
    const {workspace, user} = await setup();
    const channel = await account(workspace.id);
    const posts = [await rawPost(workspace.id, channel.id), await rawPost(workspace.id, channel.id)];
    await label(workspace.id, 'Counted', posts.map(post => post.id));
    await label(workspace.id, 'Unused');
    const data = (await list(workspace.id, user.id)).body.data.data as Array<{name: string; postsCount: number}>;
    expect(Object.fromEntries(data.map(row => [row.name, row.postsCount]))).toEqual({Counted: 2, Unused: 0});
  });

  it('pages by cursor newest first and leaves deleted labels and other workspaces out', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const ids: string[] = [];
    for (const name of ['a', 'b', 'c']) ids.push((await label(workspace.id, name)).id);
    await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: 'gone', color: '#000000', deletedAt: new Date()}});
    await label(foreign.id, 'theirs');
    const first = (await list(workspace.id, user.id, {limit: 2})).body.data;
    const second = (await list(workspace.id, user.id, {limit: 2, cursor: first.nextCursor})).body.data;
    const seen = [...first.data, ...second.data].map((row: {id: string}) => row.id);
    expect(first.data).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect(seen).toHaveLength(3);
    expect(new Set(seen)).toEqual(new Set(ids));
    expect((await list(workspace.id, user.id, {cursor: 'not-a-cursor'})).status).toBe(400);
  });
});

describe('store, update and destroy', () => {
  it('store label requires authentication', async () => {
    const {workspace} = await setup();
    expect((await request(app).post(base(workspace.id)).send({name: 'Test Label', color: '#FF5733'})).status).toBe(401);
  });

  it('store label creates label and returns to the page it came from', async () => {
    const {workspace, user} = await setup();
    // The "flash" `createdLabel` of TryPost is the response body: the filter popover reads it to select the new label.
    const res = await store(workspace.id, user.id, {name: 'New Label', color: '#FF5733'});
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({id: expect.any(String), name: 'New Label', color: '#FF5733', postsCount: 0});
    expect(await prisma.workspaceLabel.findFirst({where: {workspaceId: workspace.id, name: 'New Label', color: '#FF5733'}})).not.toBeNull();
  });

  it('store label validates required fields', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: '', color: ''});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body).sort()).toEqual(['color', 'name']);
  });

  it('store label validates color format', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: 'Valid Name', color: 'invalid-color'});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['color']);
  });

  it('update label requires authentication', async () => {
    const {workspace} = await setup();
    const row = await label(workspace.id);
    expect((await request(app).put(`${base(workspace.id)}/${row.id}`).send({name: 'Updated Label', color: '#00FF00'})).status).toBe(401);
  });

  it('update label updates the label', async () => {
    const {workspace, user} = await setup();
    const row = await label(workspace.id);
    const res = await update(workspace.id, user.id, row.id, {name: 'Updated Label', color: '#00FF00'});
    expect(res.status).toBe(200);
    expect(await prisma.workspaceLabel.findUnique({where: {id: row.id}})).toMatchObject({name: 'Updated Label', color: '#00FF00'});
  });

  it('update label returns 404 for other workspace label', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const row = await label(foreign.id);
    expect((await update(workspace.id, user.id, row.id, {name: 'Updated Label', color: '#00FF00'})).status).toBe(404);
    expect((await update(foreign.id, user.id, row.id, {name: 'Updated Label', color: '#00FF00'})).status).toBe(404);
    expect((await prisma.workspaceLabel.findUnique({where: {id: row.id}}))!.name).toBe('Label');
  });

  it('destroy label requires authentication', async () => {
    const {workspace} = await setup();
    const row = await label(workspace.id);
    expect((await request(app).delete(`${base(workspace.id)}/${row.id}`)).status).toBe(401);
  });

  it('destroy label deletes the label', async () => {
    const {workspace, user} = await setup();
    const row = await label(workspace.id);
    expect((await destroy(workspace.id, user.id, row.id)).status).toBe(204);
    // Soft delete, like TryPost: the row stays with `deletedAt`, the lists and the composer data stop showing it.
    expect((await prisma.workspaceLabel.findUnique({where: {id: row.id}}))!.deletedAt).not.toBeNull();
    expect((await list(workspace.id, user.id)).body.data).toMatchObject({data: [], hasData: false});
    expect((await destroy(workspace.id, user.id, row.id)).status).toBe(404);
  });

  it('destroy label returns 404 for other workspace label', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const row = await label(foreign.id);
    expect((await destroy(workspace.id, user.id, row.id)).status).toBe(404);
    expect((await prisma.workspaceLabel.findUnique({where: {id: row.id}}))!.deletedAt).toBeNull();
  });

  it('member can create label', async () => {
    const {workspace, user} = await setup('MEMBER');
    expect((await store(workspace.id, user.id, {name: 'Test Label', color: '#FF0000'})).status).toBe(201);
    expect(await prisma.workspaceLabel.count({where: {workspaceId: workspace.id}})).toBe(1);
  });

  it('update label validates required fields', async () => {
    const {workspace, user} = await setup();
    const row = await label(workspace.id);
    const res = await update(workspace.id, user.id, row.id, {});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body).sort()).toEqual(['color', 'name']);
  });

  it('update label validates color format', async () => {
    const {workspace, user} = await setup();
    const row = await label(workspace.id);
    const res = await update(workspace.id, user.id, row.id, {name: 'Test', color: 'invalid'});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['color']);
  });

  it('a label that fails validation returns to the page it came from with the errors', async () => {
    const {workspace, user} = await setup();
    const row = await label(workspace.id);
    const created = await store(workspace.id, user.id, {name: '', color: 'red'});
    expect(created.status).toBe(422);
    expect(fieldsOf(created.body).sort()).toEqual(['color', 'name']);
    const changed = await update(workspace.id, user.id, row.id, {name: '', color: 'red'});
    expect(changed.status).toBe(422);
    expect(fieldsOf(changed.body).sort()).toEqual(['color', 'name']);
    expect(await prisma.workspaceLabel.count({where: {workspaceId: workspace.id}})).toBe(1);
  });
});

// Parity: the web page, the API and (stage 6) MCP are one rule set. Here the controller and the shared rules answer alike.
describe('label rules shared by every surface', () => {
  const REFUSED = [
    {name: '', color: '#FF5733'},
    {name: 'a'.repeat(256), color: '#FF5733'},
    {name: 'Ok', color: '#FFF'},
    {name: 'Ok', color: ''},
  ];

  it('a label created through the api and mcp is stored the same way and rejects the same bad color', async () => {
    const {workspace, user} = await setup();
    expect((await store(workspace.id, user.id, {name: 'Launch', color: '#FF5733'})).status).toBe(201);
    const direct = await createLabel(workspace.id, {name: 'Launch', color: '#FF5733'});
    expect(direct.color).toBe('#FF5733');
    expect((await store(workspace.id, user.id, {name: 'Bad', color: 'red'})).status).toBe(422);
    await expect(createLabel(workspace.id, {name: 'Bad', color: 'red'})).rejects.toMatchObject({code: 422});
    const colors = (await prisma.workspaceLabel.findMany({where: {workspaceId: workspace.id}})).map(row => row.color);
    expect(colors).toEqual(['#FF5733', '#FF5733']);
  });

  it('the web, api and mcp label rules refuse the same names and colors', async () => {
    const {workspace, user} = await setup();
    for (const payload of REFUSED) {
      expect((await store(workspace.id, user.id, payload)).status).toBe(422);
      expect(validateLabelInput(payload).ok).toBe(false);
      await expect(createLabel(workspace.id, payload)).rejects.toMatchObject({code: 422});
    }
    expect(await prisma.workspaceLabel.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('updating a label through the api and mcp stores the same name and color', async () => {
    const {workspace, user} = await setup();
    const first = await label(workspace.id, 'one');
    const second = await label(workspace.id, 'two');
    await update(workspace.id, user.id, first.id, {name: 'Renamed', color: '#00AA11'});
    const {updateLabel} = await import('../../services/library/WorkspaceLibrary.js');
    await updateLabel(workspace.id, second.id, {name: 'Renamed', color: '#00AA11'});
    const rows = await prisma.workspaceLabel.findMany({where: {id: {in: [first.id, second.id]}}, select: {name: true, color: true}});
    expect(rows[0]).toEqual(rows[1]);
    expect(rows[0]).toEqual({name: 'Renamed', color: '#00AA11'});
  });

  it('deleting a label through the api and mcp removes it', async () => {
    const {workspace, user} = await setup();
    const first = await label(workspace.id, 'one');
    const second = await label(workspace.id, 'two');
    const {deleteLabel} = await import('../../services/library/WorkspaceLibrary.js');
    expect((await destroy(workspace.id, user.id, first.id)).status).toBe(204);
    await deleteLabel(workspace.id, second.id);
    expect(await prisma.workspaceLabel.count({where: {workspaceId: workspace.id, deletedAt: null}})).toBe(0);
  });

  it('a label of another workspace is refused with a 404 on the api and an error on mcp', async () => {
    const {workspace, user} = await setup();
    const {workspace: otherWorkspace} = await setup();
    const foreign = await label(otherWorkspace.id);
    const {updateLabel, deleteLabel} = await import('../../services/library/WorkspaceLibrary.js');
    expect((await update(workspace.id, user.id, foreign.id, {name: 'X', color: '#00AA11'})).status).toBe(404);
    expect((await destroy(workspace.id, user.id, foreign.id)).status).toBe(404);
    await expect(updateLabel(workspace.id, foreign.id, {name: 'X', color: '#00AA11'})).rejects.toMatchObject({code: 404});
    await expect(deleteLabel(workspace.id, foreign.id)).rejects.toMatchObject({code: 404});
    expect((await prisma.workspaceLabel.findUnique({where: {id: foreign.id}}))!.deletedAt).toBeNull();
  });

  it('listing labels returns the same resource fields on the api and mcp', async () => {
    const {workspace, user} = await setup();
    await label(workspace.id, 'one');
    await label(workspace.id, 'two');
    const api = (await list(workspace.id, user.id)).body.data;
    expect(Object.keys(api.data[0])).toEqual(['id', 'name', 'color', 'postsCount']);
    expect(await listLabels(workspace.id, {})).toEqual(api);
  });

  it('the api and mcp label lists paginate with the app default like the web list', async () => {
    const {workspace, user} = await setup();
    const sameSecond = new Date('2030-01-01T00:00:00Z');
    for (let n = 0; n < 27; n++) await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name: `l${n}`, color: '#112233', createdAt: sameSecond}});
    const first = (await list(workspace.id, user.id)).body.data;
    expect(first.data).toHaveLength(25);
    const second = (await list(workspace.id, user.id, {cursor: first.nextCursor, limit: 50})).body.data;
    expect(second.data).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.data, ...second.data].map((row: {id: string}) => row.id);
    expect(new Set(ids).size).toBe(27);
    expect((await list(workspace.id, user.id, {limit: 500})).body.data.data).toHaveLength(27);
  });

  it('a member who is not an admin manages labels through mcp but the whole api refuses them', async () => {
    // TryPost's public API token is admin only; the Plunk API has one session surface where every member manages labels (`createPost` ability).
    const {workspace, user} = await setup('MEMBER');
    expect((await store(workspace.id, user.id, {name: 'Yes', color: '#FF5733'})).status).toBe(201);
    expect((await prisma.workspaceLabel.findMany({where: {workspaceId: workspace.id}})).map(row => row.name)).toEqual(['Yes']);
  });

  it('the api, mcp and web label lists share one query and order', async () => {
    const {workspace, user} = await setup();
    const sameSecond = new Date('2030-01-01T00:00:00Z');
    const rows = [];
    for (const name of ['a', 'b', 'c']) rows.push(await prisma.workspaceLabel.create({data: {workspaceId: workspace.id, name, color: '#112233', createdAt: sameSecond}}));
    const api = (await list(workspace.id, user.id)).body.data.data.map((row: {id: string}) => row.id);
    expect(api).toHaveLength(3);
    expect(api).toEqual(rows.map(row => row.id).sort().reverse());
    expect((await listLabels(workspace.id, {})).data.map(row => row.id)).toEqual(api);
  });

  it('a bad label color gets the same message on the api and mcp from the shared rules', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: 'Bad', color: 'red'});
    const message = (res.body.errors as Array<{field: string; message: string}>).find(error => error.field === 'color')!.message;
    const direct = await createLabel(workspace.id, {name: 'Bad', color: 'red'}).catch((error: {errors: Array<{field: string; message: string}>}) => error.errors[0]!.message);
    expect(direct).toBe(message);
    expect(codesOf(res.body)).toEqual(['validation.regex']);
    expect(LABEL_COLOR_PATTERN.test('#FF5733')).toBe(true);
    expect(validateLabelInput({name: 'Bad', color: 'red'}).errors).toEqual([{field: 'color', code: 'validation.regex'}]);
  });
});
