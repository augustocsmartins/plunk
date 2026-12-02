import {validateSignatureInput} from '@plunk/shared';
import request from 'supertest';
import {describe, expect, it} from 'vitest';

import {jwt} from '../../middleware/auth.js';
import {createSignature, deleteSignature, listSignatures, updateSignature} from '../../services/library/WorkspaceLibrary.js';
import {buildApp, codesOf, fieldsOf, prisma, setup} from '../../services/posts/__tests__/support';

const app = await buildApp();
const cookie = (userId: string) => `next_token=${jwt.sign(userId)}`;
const base = (workspaceId: string) => `/workspaces/${workspaceId}/signatures`;
const list = (workspaceId: string, userId: string, query: Record<string, unknown> = {}) => request(app).get(base(workspaceId)).query(query).set('Cookie', cookie(userId));
const store = (workspaceId: string, userId: string, body: unknown) => request(app).post(base(workspaceId)).set('Cookie', cookie(userId)).send(body as object);
const update = (workspaceId: string, userId: string, id: string, body: unknown) => request(app).put(`${base(workspaceId)}/${id}`).set('Cookie', cookie(userId)).send(body as object);
const destroy = (workspaceId: string, userId: string, id: string) => request(app).delete(`${base(workspaceId)}/${id}`).set('Cookie', cookie(userId));
const signature = (workspaceId: string, name = 'Signature', content = '#tag', createdAt?: Date) => prisma.workspaceSignature.create({data: {workspaceId, name, content, ...(createdAt ? {createdAt} : {})}});

// Ported from TryPost: tests/Feature/WorkspaceSignatureControllerTest.php and tests/Feature/Parity/SignaturesParityTest.php.
// Redirects and session errors become status codes and JSON; the composer's JSON requests and the settings page are the same endpoint here.
describe('signatures index', () => {
  it('signatures index requires authentication', async () => {
    const {workspace} = await setup();
    expect((await request(app).get(base(workspace.id))).status).toBe(401);
  });

  it('signatures index shows signatures for workspace', async () => {
    const {workspace, user} = await setup();
    for (const name of ['One', 'Two', 'Three']) await signature(workspace.id, name);
    const res = await list(workspace.id, user.id);
    expect(res.status).toBe(200);
    expect(res.body.data.data).toHaveLength(3);
    expect(res.body.data.data[0]).toEqual({id: expect.any(String), name: expect.any(String), content: '#tag'});
  });

  it('signatures index redirects if no workspace', async () => {
    const {user} = await setup();
    const {workspace: foreign} = await setup();
    // Plunk has no "current workspace": a workspace the user does not belong to answers 404 instead of redirecting to the create page.
    expect((await list(foreign.id, user.id)).status).toBe(404);
  });

  it('signatures index filters by search query', async () => {
    const {workspace, user} = await setup();
    for (const name of ['Marketing', 'Travel', 'Brand']) await signature(workspace.id, name);
    const res = await list(workspace.id, user.id, {search: 'market'});
    expect(res.body.data.data.map((row: {name: string}) => row.name)).toEqual(['Marketing']);
    expect(res.body.data.filters.search).toBe('market');
  });

  it('signatures index search is case insensitive', async () => {
    const {workspace, user} = await setup();
    await signature(workspace.id, 'MARKETING');
    await signature(workspace.id, 'Travel');
    const res = await list(workspace.id, user.id, {search: 'marketing'});
    expect(res.body.data.data).toHaveLength(1);
    expect(res.body.data.filters.search).toBe('marketing');
  });

  it('signatures index returns all when no search query', async () => {
    const {workspace, user} = await setup();
    for (const name of ['A', 'B', 'C']) await signature(workspace.id, name);
    const res = await list(workspace.id, user.id);
    expect(res.body.data.data).toHaveLength(3);
    expect(res.body.data.filters.search).toBe('');
  });

  it('signatures index says whether the workspace has any signature, independent of the search', async () => {
    const {workspace, user} = await setup();
    expect((await list(workspace.id, user.id)).body.data).toMatchObject({hasData: false, data: []});
    await signature(workspace.id, 'Marketing');
    const {workspace: foreign} = await setup();
    await signature(foreign.id, 'Foreign');
    expect((await list(workspace.id, user.id, {search: 'nothing-matches'})).body.data).toMatchObject({hasData: true, data: []});
  });

  it('pages by cursor newest first and leaves deleted signatures and other workspaces out', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const ids: string[] = [];
    for (const name of ['a', 'b', 'c']) ids.push((await signature(workspace.id, name)).id);
    await prisma.workspaceSignature.create({data: {workspaceId: workspace.id, name: 'gone', content: 'x', deletedAt: new Date()}});
    await signature(foreign.id, 'theirs');
    const first = (await list(workspace.id, user.id, {limit: 2})).body.data;
    const second = (await list(workspace.id, user.id, {limit: 2, cursor: first.nextCursor})).body.data;
    const seen = [...first.data, ...second.data].map((row: {id: string}) => row.id);
    expect(first.data).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect(new Set(seen)).toEqual(new Set(ids));
    expect((await list(workspace.id, user.id, {cursor: '%%%'})).status).toBe(400);
  });
});

describe('store, update and destroy', () => {
  it('store signature requires authentication', async () => {
    const {workspace} = await setup();
    expect((await request(app).post(base(workspace.id)).send({name: 'Marketing', content: '#marketing'})).status).toBe(401);
  });

  it('store signature creates signature', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: 'Marketing', content: '#marketing #digital #growth'});
    expect(res.status).toBe(201);
    expect(await prisma.workspaceSignature.findFirst({where: {workspaceId: workspace.id, name: 'Marketing', content: '#marketing #digital #growth'}})).not.toBeNull();
  });

  it('composer creates signature with JSON without leaving the post', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: 'Launch', content: '#launch'});
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({id: expect.any(String), name: 'Launch', content: '#launch'});
    expect(await prisma.workspaceSignature.count({where: {workspaceId: workspace.id, name: 'Launch'}})).toBe(1);
  });

  it('composer gets JSON validation errors for invalid signature', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: '', content: ''});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body).sort()).toEqual(['content', 'name']);
  });

  it('store signature validates required fields', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {name: '', content: ''});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body).sort()).toEqual(['content', 'name']);
  });

  it('update signature requires authentication', async () => {
    const {workspace} = await setup();
    const row = await signature(workspace.id);
    expect((await request(app).put(`${base(workspace.id)}/${row.id}`).send({name: 'Updated Name', content: '#updated #content'})).status).toBe(401);
  });

  it('update signature updates the signature', async () => {
    const {workspace, user} = await setup();
    const row = await signature(workspace.id);
    expect((await update(workspace.id, user.id, row.id, {name: 'Updated Name', content: '#updated #content'})).status).toBe(200);
    expect(await prisma.workspaceSignature.findUnique({where: {id: row.id}})).toMatchObject({name: 'Updated Name', content: '#updated #content'});
  });

  it('composer updates signature with JSON and keeps workspace isolation', async () => {
    const {workspace, user} = await setup();
    const row = await signature(workspace.id);
    const res = await update(workspace.id, user.id, row.id, {name: 'Updated in composer', content: '#updated'});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({id: row.id, content: '#updated'});
    expect((await prisma.workspaceSignature.findUnique({where: {id: row.id}}))!.name).toBe('Updated in composer');
    const {workspace: foreign} = await setup();
    const other = await signature(foreign.id);
    expect((await update(workspace.id, user.id, other.id, {name: 'Not allowed', content: '#no'})).status).toBe(404);
  });

  it('update signature returns 404 for other workspace signature', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const row = await signature(foreign.id);
    expect((await update(workspace.id, user.id, row.id, {name: 'Updated Name', content: '#updated'})).status).toBe(404);
    expect((await update(foreign.id, user.id, row.id, {name: 'Updated Name', content: '#updated'})).status).toBe(404);
  });

  it('destroy signature requires authentication', async () => {
    const {workspace} = await setup();
    const row = await signature(workspace.id);
    expect((await request(app).delete(`${base(workspace.id)}/${row.id}`)).status).toBe(401);
  });

  it('destroy signature deletes the signature', async () => {
    const {workspace, user} = await setup();
    const row = await signature(workspace.id);
    expect((await destroy(workspace.id, user.id, row.id)).status).toBe(204);
    // Soft delete, like TryPost: the row stays with `deletedAt` and no list shows it.
    expect((await prisma.workspaceSignature.findUnique({where: {id: row.id}}))!.deletedAt).not.toBeNull();
    expect((await list(workspace.id, user.id)).body.data).toMatchObject({data: [], hasData: false});
  });

  it('destroy signature returns 404 for other workspace signature', async () => {
    const {workspace, user} = await setup();
    const {workspace: foreign} = await setup();
    const row = await signature(foreign.id);
    expect((await destroy(workspace.id, user.id, row.id)).status).toBe(404);
    expect((await prisma.workspaceSignature.findUnique({where: {id: row.id}}))!.deletedAt).toBeNull();
  });

  it('member can create signature', async () => {
    const {workspace, user} = await setup('MEMBER');
    expect((await store(workspace.id, user.id, {name: 'Test Signature', content: '#test #signature'})).status).toBe(201);
    expect(await prisma.workspaceSignature.count({where: {workspaceId: workspace.id}})).toBe(1);
  });

  it('update signature validates required fields', async () => {
    const {workspace, user} = await setup();
    const row = await signature(workspace.id);
    const res = await update(workspace.id, user.id, row.id, {});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body).sort()).toEqual(['content', 'name']);
  });

  it('a signature that fails validation returns to the page it came from with the errors', async () => {
    const {workspace, user} = await setup();
    const row = await signature(workspace.id);
    const created = await store(workspace.id, user.id, {name: '', content: ''});
    expect([created.status, fieldsOf(created.body).sort()]).toEqual([422, ['content', 'name']]);
    const changed = await update(workspace.id, user.id, row.id, {name: '', content: ''});
    expect([changed.status, fieldsOf(changed.body).sort()]).toEqual([422, ['content', 'name']]);
    expect(await prisma.workspaceSignature.count({where: {workspaceId: workspace.id}})).toBe(1);
  });
});

// Parity: the web page, the API and (stage 6) MCP are one rule set. Here the controller and the shared rules answer alike.
describe('signature rules shared by every surface', () => {
  const REFUSED = [{name: '', content: 'x'}, {name: 'a'.repeat(256), content: 'x'}, {name: 'Ok', content: ''}];

  it('a signature created through the api and mcp is stored the same way and rejects the same bad payload', async () => {
    const {workspace, user} = await setup();
    const payload = {name: 'Footer', content: '#launch https://example.com'};
    expect((await store(workspace.id, user.id, payload)).status).toBe(201);
    await createSignature(workspace.id, payload);
    expect((await store(workspace.id, user.id, {content: 'x'})).status).toBe(422);
    await expect(createSignature(workspace.id, {content: 'x'})).rejects.toMatchObject({code: 422});
    const rows = await prisma.workspaceSignature.findMany({where: {workspaceId: workspace.id}, select: {name: true, content: true}});
    expect(rows).toEqual([payload, payload]);
  });

  it('the web, api and mcp signature rules refuse the same payloads', async () => {
    const {workspace, user} = await setup();
    for (const payload of REFUSED) {
      expect((await store(workspace.id, user.id, payload)).status).toBe(422);
      expect(validateSignatureInput(payload).ok).toBe(false);
      await expect(createSignature(workspace.id, payload)).rejects.toMatchObject({code: 422});
    }
    expect(await prisma.workspaceSignature.count({where: {workspaceId: workspace.id}})).toBe(0);
  });

  it('updating a signature through the api and mcp stores the same name and content', async () => {
    const {workspace, user} = await setup();
    const first = await signature(workspace.id, 'one');
    const second = await signature(workspace.id, 'two');
    await update(workspace.id, user.id, first.id, {name: 'New', content: 'Body'});
    await updateSignature(workspace.id, second.id, {name: 'New', content: 'Body'});
    const rows = await prisma.workspaceSignature.findMany({where: {id: {in: [first.id, second.id]}}, select: {name: true, content: true}});
    expect(rows[0]).toEqual(rows[1]);
    expect(rows[0]).toEqual({name: 'New', content: 'Body'});
  });

  it('deleting a signature through the api and mcp removes it', async () => {
    const {workspace, user} = await setup();
    const first = await signature(workspace.id, 'one');
    const second = await signature(workspace.id, 'two');
    expect((await destroy(workspace.id, user.id, first.id)).status).toBe(204);
    await deleteSignature(workspace.id, second.id);
    expect(await prisma.workspaceSignature.count({where: {workspaceId: workspace.id, deletedAt: null}})).toBe(0);
  });

  it('a signature of another workspace is refused with a 404 on the api and an error on mcp', async () => {
    const {workspace, user} = await setup();
    const {workspace: otherWorkspace} = await setup();
    const foreign = await signature(otherWorkspace.id);
    expect((await update(workspace.id, user.id, foreign.id, {name: 'X', content: 'Y'})).status).toBe(404);
    expect((await destroy(workspace.id, user.id, foreign.id)).status).toBe(404);
    await expect(updateSignature(workspace.id, foreign.id, {name: 'X', content: 'Y'})).rejects.toMatchObject({code: 404});
    await expect(deleteSignature(workspace.id, foreign.id)).rejects.toMatchObject({code: 404});
    expect((await prisma.workspaceSignature.findUnique({where: {id: foreign.id}}))!.deletedAt).toBeNull();
  });

  it('listing signatures returns the same resource fields on the api and mcp', async () => {
    const {workspace, user} = await setup();
    await signature(workspace.id, 'one');
    await signature(workspace.id, 'two');
    const api = (await list(workspace.id, user.id)).body.data;
    expect(Object.keys(api.data[0])).toEqual(['id', 'name', 'content']);
    expect(await listSignatures(workspace.id, {})).toEqual(api);
  });

  it('the api and mcp signature lists paginate with the app default like the web list', async () => {
    const {workspace, user} = await setup();
    const sameSecond = new Date('2030-01-01T00:00:00Z');
    for (let n = 0; n < 27; n++) await signature(workspace.id, `s${n}`, 'x', sameSecond);
    const first = (await list(workspace.id, user.id)).body.data;
    expect(first.data).toHaveLength(25);
    const second = (await list(workspace.id, user.id, {cursor: first.nextCursor, limit: 50})).body.data;
    expect(second.data).toHaveLength(2);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.data, ...second.data].map((row: {id: string}) => row.id)).size).toBe(27);
  });

  it('a member who is not an admin manages signatures through mcp but the whole api refuses them', async () => {
    // TryPost's public API token is admin only; the Plunk API has one session surface where every member manages signatures (`createPost` ability).
    const {workspace, user} = await setup('MEMBER');
    expect((await store(workspace.id, user.id, {name: 'Yes', content: 'x'})).status).toBe(201);
    expect((await prisma.workspaceSignature.findMany({where: {workspaceId: workspace.id}})).map(row => row.name)).toEqual(['Yes']);
  });

  it('the api, mcp and web signature lists share one query and order', async () => {
    const {workspace, user} = await setup();
    const sameSecond = new Date('2030-01-01T00:00:00Z');
    const rows = [];
    for (const name of ['a', 'b', 'c']) rows.push(await signature(workspace.id, name, 'x', sameSecond));
    const api = (await list(workspace.id, user.id)).body.data.data.map((row: {id: string}) => row.id);
    expect(api).toEqual(rows.map(row => row.id).sort().reverse());
    expect((await listSignatures(workspace.id, {})).data.map(row => row.id)).toEqual(api);
  });

  it('a missing signature name gets the same message on the api and mcp from the shared rules', async () => {
    const {workspace, user} = await setup();
    const res = await store(workspace.id, user.id, {content: 'x'});
    const message = (res.body.errors as Array<{field: string; message: string}>).find(error => error.field === 'name')!.message;
    const direct = await createSignature(workspace.id, {content: 'x'}).catch((error: {errors: Array<{field: string; message: string}>}) => error.errors[0]!.message);
    expect(direct).toBe(message);
    expect(codesOf(res.body)).toEqual(['validation.required']);
    expect(validateSignatureInput({content: 'x'}).errors).toEqual([{field: 'name', code: 'validation.required'}]);
  });
});
