import {randomUUID} from 'node:crypto';

import {IDEA_MAX_BATCH, ideaFilterValues, validateIdeaIds, validateIdeaInput, validateMoveInput, validateStageIds, validateStageName} from '@plunk/shared';
import request from 'supertest';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {prisma as appPrisma} from '../../database/prisma.js';
import {buildApp, fieldsOf, label, prisma, resetStorage, setup, upload} from '../../services/posts/__tests__/support';
import {idea, ideasApi, stage} from './ideasSupport';

vi.mock('../../services/S3Service.js', async () => (await import('../../services/posts/__tests__/support')).s3Mock);
vi.mock('../../services/media/MediaFileQueue.js', async importOriginal => (await import('../../services/posts/__tests__/support')).mediaQueueMock(importOriginal));

const app = await buildApp();
const {call} = ideasApi(app);
const services = await import('../../services/ideas/Ideas.js');
const stageServices = await import('../../services/ideas/IdeaStages.js');
const {messageFor, violationErrors} = await import('../../services/posts/PostErrors.js');

beforeEach(resetStorage);

// Ported from TryPost: tests/Feature/Parity/IdeasParityTest.php. TryPost has three entry points (web, token API, MCP) that must agree; here the web, the
// future API token and the MCP tools (stage 6) all call the same services and rules, so the comparison is the HTTP controller against those, and the
// rules without a request. The MCP-only cases (tool registration and descriptions) belong to stage 6.
describe('ideas parity', () => {
  it('the idea routes are registered', async () => {
    const id = randomUUID();
    const routes: Array<[string, string]> = [
      ['get', 'ideas'], ['get', `ideas/${id}`], ['post', 'ideas'], ['put', `ideas/${id}`], ['delete', `ideas/${id}`], ['delete', 'ideas'], ['post', `ideas/${id}/duplicate`], ['put', `ideas/${id}/move`],
      ['put', `ideas/${id}/link`], ['get', 'idea-columns/unassigned'], ['post', 'idea-stages'], ['put', 'idea-stages/order'], ['put', `idea-stages/${id}`], ['delete', `idea-stages/${id}`],
    ];
    for (const [method, path] of routes) {
      const res = await (request(app) as unknown as Record<string, (path: string) => request.Test>)[method]!(`/workspaces/${id}/create/${path}`);
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });

  it('the list filters give the gallery query order', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const tag = await label(workspace.id, 'Tag');
    const inStage = await idea(workspace.id, {ideaStageId: group.id, createdAt: new Date(Date.now() - 3 * 86_400_000)});
    const tagged = await idea(workspace.id, {createdAt: new Date(Date.now() - 2 * 86_400_000)});
    await prisma.ideaLabel.create({data: {ideaId: tagged.id, labelId: tag.id}});
    const loose = await idea(workspace.id, {createdAt: new Date(Date.now() - 86_400_000)});
    const {workspace: other} = await setup();
    await idea(other.id);
    const cases: Array<[Record<string, unknown>, string[]]> = [
      [{}, [loose.id, tagged.id, inStage.id]],
      [{stages: [group.id]}, [inStage.id]],
      [{unassigned: true}, [loose.id, tagged.id]],
      [{labels: [tag.id]}, [tagged.id]],
      [{untagged: true}, [loose.id, inStage.id]],
      [{labels: [tag.id], untagged: true}, [loose.id, tagged.id, inStage.id]],
    ];
    for (const [filters, expected] of cases) {
      const res = await call('get', workspace.id, user.id, 'ideas', undefined, {view: 'gallery', ...filters});
      expect(res.body.data.ideas.data.map((card: {id: string}) => card.id)).toEqual(expected);
      expect(ideaFilterValues(filters)).toMatchObject({untagged: Boolean(filters.untagged), unassigned: Boolean(filters.unassigned)});
    }
  });

  it('the labels of a page of ideas load in one query', async () => {
    const {workspace, user} = await setup();
    const tag = await label(workspace.id, 'Tag');
    for (let n = 0; n < 3; n += 1) await prisma.ideaLabel.create({data: {ideaId: (await idea(workspace.id)).id, labelId: tag.id}});
    const spy = vi.spyOn(appPrisma.ideaLabel, 'findMany');
    const res = await call('get', workspace.id, user.id, 'ideas', undefined, {view: 'gallery'});
    expect(res.body.data.ideas.data).toHaveLength(3);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('the gallery paginates by the configured page size and ignores a requested one', async () => {
    const {workspace, user} = await setup();
    for (let n = 0; n < 26; n += 1) await idea(workspace.id);
    const res = await call('get', workspace.id, user.id, 'ideas', undefined, {view: 'gallery', per_page: 50, limit: 3});
    expect(res.body.data.ideas.data).toHaveLength(25);
    expect(res.body.data.ideas.nextCursor).not.toBeNull();
  });

  it('showing an idea returns the same fields as its card and refuses a foreign idea', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const group = await stage(workspace.id);
    const tag = await label(workspace.id, 'Tag');
    const subject = await idea(workspace.id, {ideaStageId: group.id, title: 'Hello', body: 'World'});
    await prisma.ideaLabel.create({data: {ideaId: subject.id, labelId: tag.id}});
    const shown = (await call('get', workspace.id, user.id, `ideas/${subject.id}`)).body.data;
    expect(shown).toMatchObject({id: subject.id, ideaStageId: group.id, title: 'Hello', body: 'World', media: [], labels: [{id: tag.id}]});
    expect(shown).toEqual(expect.objectContaining({createdAt: expect.any(String), updatedAt: expect.any(String)}));
    const card = (await call('get', workspace.id, user.id, 'ideas', undefined, {view: 'gallery'})).body.data.ideas.data[0];
    expect(card).toMatchObject({id: shown.id, title: shown.title, ideaStageId: shown.ideaStageId, labels: shown.labels});
    expect((await call('get', workspace.id, user.id, `ideas/${(await idea(other.id)).id}`)).status).toBe(404);
  });

  it('creating through the controller and through the service stores the same', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const tag = await label(workspace.id, 'Tag');
    const payload = async () => ({title: 'Idea', body: 'Text', idea_stage_id: group.id, label_ids: [tag.id], media_ids: [(await upload(workspace.id)).row.id]});
    const web = (await call('post', workspace.id, user.id, 'ideas', await payload())).body.data;
    const direct = await services.createIdea(workspace.id, user.id, await payload());
    const normalize = (value: {title: string | null; body: string | null; ideaStageId: string | null; media: unknown[]; labelIds: string[]}) => [value.title, value.body, value.ideaStageId, value.media.length, value.labelIds];
    expect(normalize(web)).toEqual(normalize(direct));
    expect(normalize(web)).toEqual(['Idea', 'Text', group.id, 1, [tag.id]]);
    expect((await prisma.idea.findMany({where: {workspaceId: workspace.id}, orderBy: {position: 'asc'}})).map(row => row.position)).toEqual([0, 1]);
  });

  it('creating refuses an empty idea and foreign label, media and stage with the rules messages', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{title: ''}, 'title'],
      [{title: '', body: '', media_ids: []}, 'title'],
      [{title: 'x', label_ids: [(await label(other.id)).id]}, 'label_ids.0'],
      [{title: 'x', idea_stage_id: (await stage(other.id)).id}, 'idea_stage_id'],
      [{title: 'x', media_ids: [(await upload(other.id)).row.id]}, 'media_ids.0'],
    ];
    for (const [payload, key] of cases) {
      const web = await call('post', workspace.id, user.id, 'ideas', payload);
      expect(web.status).toBe(422);
      const direct = await services.createIdea(workspace.id, user.id, payload).catch((error: {errors: Array<{field: string; message: string}>}) => error);
      expect((direct as {errors: Array<{field: string; message: string}>}).errors.find(error => error.field === key)?.message).toBe(web.body.errors.find((error: {field: string}) => error.field === key).message);
    }
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(messageFor('create.ideas.errors.empty')).toBe((await call('post', workspace.id, user.id, 'ideas', {title: ''})).body.errors[0].message);
  });

  it('updating changes only the sent fields and refuses blanking everything', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const subject = await idea(workspace.id, {title: 'One', body: 'Body one'});
    expect((await call('put', workspace.id, user.id, `ideas/${subject.id}`, {title: 'Changed'})).status).toBe(200);
    expect(await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).toMatchObject({title: 'Changed', body: 'Body one', ideaStageId: null});
    expect((await call('put', workspace.id, user.id, `ideas/${subject.id}`, {idea_stage_id: group.id})).status).toBe(200);
    expect(await prisma.idea.findUniqueOrThrow({where: {id: subject.id}})).toMatchObject({title: 'Changed', body: 'Body one', ideaStageId: group.id});
    const blank = await call('put', workspace.id, user.id, `ideas/${subject.id}`, {title: '', body: ''});
    expect(blank.status).toBe(422);
    expect(fieldsOf(blank.body)).toEqual(['title']);
  });

  it('deleting one idea or several matches and skips foreign ids', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const [a, b, c] = [await idea(workspace.id), await idea(workspace.id), await idea(workspace.id)];
    const foreign = await idea(other.id);
    expect((await call('delete', workspace.id, user.id, `ideas/${a.id}`)).status).toBe(204);
    expect(await services.deleteIdeas(workspace.id, {idea_ids: [b.id, foreign.id]})).toBe(1);
    expect((await call('delete', workspace.id, user.id, 'ideas', {idea_ids: [c.id, foreign.id]})).body.data.deleted).toBe(1);
    expect(await prisma.idea.count({where: {workspaceId: workspace.id}})).toBe(0);
    expect(await prisma.idea.count({where: {id: foreign.id}})).toBe(1);
  });

  it('duplicating through the controller and the service inserts the copy after the original', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    const [a, b] = [await idea(workspace.id, {ideaStageId: group.id, position: 0}), await idea(workspace.id, {ideaStageId: group.id, position: 1})];
    const web = (await call('post', workspace.id, user.id, `ideas/${a.id}/duplicate`)).body.data;
    const direct = await services.duplicateIdea(workspace.id, user.id, a.id);
    const order = (await prisma.idea.findMany({where: {ideaStageId: group.id}, orderBy: {position: 'asc'}})).map(row => row.id);
    expect(order).toEqual([a.id, direct.id, web.id, b.id]);
  });

  it('moving through the controller and the service stores the same stage and order, to no stage too, and refuses a foreign stage', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const group = await stage(workspace.id);
    const [a, b, c] = [await idea(workspace.id, {ideaStageId: group.id, position: 0}), await idea(workspace.id, {ideaStageId: group.id, position: 1}), await idea(workspace.id, {ideaStageId: group.id, position: 2})];
    await call('put', workspace.id, user.id, `ideas/${a.id}/move`, {idea_stage_id: group.id, after_idea_id: c.id});
    await services.moveIdea(workspace.id, c.id, {idea_stage_id: group.id, after_idea_id: null});
    expect((await prisma.idea.findMany({where: {ideaStageId: group.id}, orderBy: {position: 'asc'}})).map(row => row.id)).toEqual([c.id, b.id, a.id]);
    await call('put', workspace.id, user.id, `ideas/${b.id}/move`, {idea_stage_id: null, after_idea_id: null});
    expect(await prisma.idea.findUniqueOrThrow({where: {id: b.id}})).toMatchObject({ideaStageId: null, position: 0});
    const foreign = await call('put', workspace.id, user.id, `ideas/${a.id}/move`, {idea_stage_id: (await stage(other.id)).id, after_idea_id: null});
    expect(foreign.status).toBe(422);
    await expect(services.moveIdea(workspace.id, a.id, {idea_stage_id: (await stage(other.id)).id, after_idea_id: null})).rejects.toMatchObject({code: 422});
  });

  it('a member without access gets the not-found error before the body is validated', async () => {
    const {workspace} = await setup();
    const {user: outsider} = await setup();
    for (const [method, path] of [['post', 'ideas'], ['put', 'idea-stages/order'], ['post', 'idea-stages']] as const) {
      expect((await call(method, workspace.id, outsider.id, path, {garbage: true})).status).toBe(404);
    }
  });

  it('the idea rules run without a request or auth and match the refusals', async () => {
    expect(validateIdeaInput({})).toMatchObject({ok: false, errors: [{field: 'title', code: 'create.ideas.errors.empty'}]});
    expect(validateIdeaInput({title: 'x', media_ids: [randomUUID(), 'nope']}).errors).toEqual([{field: 'media_ids.1', code: 'validation.uuid'}]);
    expect(validateIdeaInput({title: null}, {title: 'Only', body: null, mediaCount: 0}).ok).toBe(false);
    expect(validateIdeaInput({title: null}, {title: 'Only', body: 'kept', mediaCount: 0}).ok).toBe(true);
    expect(validateStageName({name: 'a'.repeat(61)}).errors).toEqual([{field: 'name', code: 'validation.max.string', params: {max: 60}}]);
    expect(validateStageIds({stage_ids: ['x']}).errors).toEqual([{field: 'stage_ids.0', code: 'validation.uuid'}]);
    expect(validateIdeaIds({idea_ids: Array.from({length: IDEA_MAX_BATCH + 1}, () => randomUUID())}).errors[0]).toMatchObject({field: 'idea_ids', code: 'validation.max.array'});
    expect(validateMoveInput({idea_stage_id: null, after_idea_id: 'nope'}).errors).toEqual([{field: 'after_idea_id', code: 'create.ideas.errors.stale_idea_order'}]);
    expect(validateMoveInput({idea_stage_id: null, idea_ids: [randomUUID()]}).ok).toBe(true);
    const errors = violationErrors(validateIdeaInput({}).errors);
    expect(errors[0]!.message).toBe(messageFor('create.ideas.errors.empty'));
  });

  it('the stages list in board order with the same ids', async () => {
    const {workspace, user} = await setup();
    const [a, b] = [await stage(workspace.id, 1, 'B'), await stage(workspace.id, 0, 'A')];
    const res = await call('get', workspace.id, user.id, 'ideas');
    expect(res.body.data.stages.map((row: {id: string}) => row.id)).toEqual([b.id, a.id]);
    expect(Object.keys(res.body.data.columns)).toEqual(['unassigned', b.id, a.id]);
  });

  it('creating a stage through the controller and the service stores the same and refuses the same names', async () => {
    const {workspace, user} = await setup();
    const web = (await call('post', workspace.id, user.id, 'idea-stages', {name: 'Web'})).body.data;
    const direct = await stageServices.createStage(workspace.id, {name: 'Direct'});
    expect([web.position, direct.position]).toEqual([0, 1]);
    for (const name of ['', '   ', 'a'.repeat(61)]) {
      const res = await call('post', workspace.id, user.id, 'idea-stages', {name});
      await expect(stageServices.createStage(workspace.id, {name})).rejects.toMatchObject({errors: [{field: 'name', message: res.body.errors[0].message}]});
    }
  });

  it('renaming a stage through the controller and the service stores the same and refuses a foreign stage', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const group = await stage(workspace.id);
    await call('put', workspace.id, user.id, `idea-stages/${group.id}`, {name: 'Web'});
    expect((await prisma.ideaStage.findUniqueOrThrow({where: {id: group.id}})).name).toBe('Web');
    await stageServices.renameStage(workspace.id, group.id, {name: 'Direct'});
    expect((await prisma.ideaStage.findUniqueOrThrow({where: {id: group.id}})).name).toBe('Direct');
    const foreign = await stage(other.id);
    expect((await call('put', workspace.id, user.id, `idea-stages/${foreign.id}`, {name: 'x'})).status).toBe(404);
    await expect(stageServices.renameStage(workspace.id, foreign.id, {name: 'x'})).rejects.toMatchObject({code: 404});
  });

  it('deleting a stage moves its ideas to the unassigned column like the board', async () => {
    const {workspace, user} = await setup();
    const [one, two] = [await stage(workspace.id, 0), await stage(workspace.id, 1)];
    const a = await idea(workspace.id, {ideaStageId: one.id});
    const b = await idea(workspace.id, {ideaStageId: two.id});
    await call('delete', workspace.id, user.id, `idea-stages/${one.id}`);
    await stageServices.deleteStage(workspace.id, two.id);
    const moved = await prisma.idea.findMany({where: {id: {in: [a.id, b.id]}}, orderBy: {position: 'asc'}});
    expect(moved.map(row => [row.ideaStageId, row.position])).toEqual([[null, 0], [null, 1]]);
  });

  it('reordering stages through the controller and the service stores the same order and refuses a stale or foreign list', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const [a, b, c] = [await stage(workspace.id, 0), await stage(workspace.id, 1), await stage(workspace.id, 2)];
    await call('put', workspace.id, user.id, 'idea-stages/order', {stage_ids: [c.id, a.id, b.id]});
    expect((await prisma.ideaStage.findMany({where: {workspaceId: workspace.id}, orderBy: {position: 'asc'}})).map(row => row.id)).toEqual([c.id, a.id, b.id]);
    await stageServices.reorderStages(workspace.id, {stage_ids: [b.id, c.id, a.id]});
    expect((await prisma.ideaStage.findMany({where: {workspaceId: workspace.id}, orderBy: {position: 'asc'}})).map(row => row.id)).toEqual([b.id, c.id, a.id]);
    const foreign = (await stage(other.id)).id;
    for (const ids of [[a.id], [a.id, b.id, c.id, foreign]]) {
      expect((await call('put', workspace.id, user.id, 'idea-stages/order', {stage_ids: ids})).status).toBe(422);
      await expect(stageServices.reorderStages(workspace.id, {stage_ids: ids})).rejects.toMatchObject({code: 422});
    }
  });
});
