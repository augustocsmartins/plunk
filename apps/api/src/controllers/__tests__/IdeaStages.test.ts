import {randomUUID} from 'node:crypto';

import {describe, expect, it} from 'vitest';

import {buildApp, fieldsOf, prisma, setup} from '../../services/posts/__tests__/support';
import {idea, ideasApi, stage} from './ideasSupport';

const app = await buildApp();
const {call} = ideasApi(app);
const stageIds = async (workspaceId: string) => (await prisma.ideaStage.findMany({where: {workspaceId}, orderBy: {position: 'asc'}, select: {id: true}})).map(row => row.id);

// Ported from TryPost: tests/Feature/Create/IdeaStageTest.php.
describe('idea stages', () => {
  it('store appends a stage at the end and validates the name', async () => {
    const {workspace, user} = await setup();
    await stage(workspace.id, 0);
    await stage(workspace.id, 4);
    const res = await call('post', workspace.id, user.id, 'idea-stages', {name: 'Backlog'});
    expect(res.status).toBe(201);
    expect((await prisma.ideaStage.findFirstOrThrow({where: {name: 'Backlog'}})).position).toBe(5);
    const long = await call('post', workspace.id, user.id, 'idea-stages', {name: 'a'.repeat(61)});
    expect(long.status).toBe(422);
    expect(fieldsOf(long.body)).toEqual(['name']);
    expect(fieldsOf((await call('post', workspace.id, user.id, 'idea-stages', {name: ' '})).body)).toEqual(['name']);
  });

  it('update renames a stage', async () => {
    const {workspace, user} = await setup();
    const group = await stage(workspace.id);
    expect((await call('put', workspace.id, user.id, `idea-stages/${group.id}`, {name: 'Renamed'})).status).toBe(200);
    expect((await prisma.ideaStage.findUniqueOrThrow({where: {id: group.id}})).name).toBe('Renamed');
  });

  it('deleting a stage appends its ideas to Unassigned in order and compacts positions', async () => {
    const {workspace, user} = await setup();
    const first = await stage(workspace.id, 0);
    const doomed = await stage(workspace.id, 1);
    const last = await stage(workspace.id, 2);
    const u1 = await idea(workspace.id, {position: 0});
    const u2 = await idea(workspace.id, {position: 1});
    const g2 = await idea(workspace.id, {ideaStageId: doomed.id, position: 1});
    const g1 = await idea(workspace.id, {ideaStageId: doomed.id, position: 0});
    expect((await call('delete', workspace.id, user.id, `idea-stages/${doomed.id}`)).status).toBe(204);
    expect(await prisma.ideaStage.findUnique({where: {id: doomed.id}})).toBeNull();
    const unassigned = await prisma.idea.findMany({where: {workspaceId: workspace.id, ideaStageId: null}, orderBy: {position: 'asc'}});
    expect(unassigned.map(row => row.id)).toEqual([u1.id, u2.id, g1.id, g2.id]);
    expect(unassigned.map(row => row.position)).toEqual([0, 1, 2, 3]);
    expect(await stageIds(workspace.id)).toEqual([first.id, last.id]);
    expect((await prisma.ideaStage.findMany({where: {workspaceId: workspace.id}, orderBy: {position: 'asc'}})).map(row => row.position)).toEqual([0, 1]);
  });

  it('deleting a stage with an empty Unassigned starts at position zero and spares other workspaces', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const doomed = await stage(workspace.id, 0);
    const g1 = await idea(workspace.id, {ideaStageId: doomed.id, position: 5});
    const g2 = await idea(workspace.id, {ideaStageId: doomed.id, position: 9});
    const foreign = await idea(other.id, {position: 7});
    await call('delete', workspace.id, user.id, `idea-stages/${doomed.id}`);
    expect(await prisma.idea.findUniqueOrThrow({where: {id: g1.id}})).toMatchObject({position: 0, ideaStageId: null});
    expect((await prisma.idea.findUniqueOrThrow({where: {id: g2.id}})).position).toBe(1);
    expect((await prisma.idea.findUniqueOrThrow({where: {id: foreign.id}})).position).toBe(7);
  });

  it('reorder rewrites positions', async () => {
    const {workspace, user} = await setup();
    const [a, b, c] = [await stage(workspace.id, 0), await stage(workspace.id, 1), await stage(workspace.id, 2)];
    expect((await call('put', workspace.id, user.id, 'idea-stages/order', {stage_ids: [c.id, b.id, a.id]})).status).toBe(204);
    expect(await stageIds(workspace.id)).toEqual([c.id, b.id, a.id]);
  });

  it.each(['missing', 'extra', 'foreign', 'duplicate'])('reorder rejects a stale id list and changes nothing: %s', async kind => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const a = await stage(workspace.id, 0);
    const b = await stage(workspace.id, 1);
    const foreign = await stage(other.id);
    const ids = {missing: [b.id], extra: [b.id, a.id, foreign.id], foreign: [b.id, foreign.id], duplicate: [a.id, a.id]}[kind]!;
    const res = await call('put', workspace.id, user.id, 'idea-stages/order', {stage_ids: ids});
    expect(res.status).toBe(422);
    expect(fieldsOf(res.body)).toEqual(['stage_ids']);
    expect(await stageIds(workspace.id)).toEqual([a.id, b.id]);
    expect(randomUUID()).toBeTruthy();
  });

  it('another workspace stage cannot be updated or deleted', async () => {
    const {workspace, user} = await setup();
    const {workspace: other} = await setup();
    const foreign = await stage(other.id, 0, 'Theirs');
    expect((await call('put', workspace.id, user.id, `idea-stages/${foreign.id}`, {name: 'Nope'})).status).toBe(404);
    expect((await call('delete', workspace.id, user.id, `idea-stages/${foreign.id}`)).status).toBe(404);
    expect((await prisma.ideaStage.findUniqueOrThrow({where: {id: foreign.id}})).name).toBe('Theirs');
  });

  it('a user outside the workspace is forbidden on every endpoint', async () => {
    const {workspace} = await setup();
    const {user: outsider} = await setup();
    const group = await stage(workspace.id);
    const calls = await Promise.all([
      call('post', workspace.id, outsider.id, 'idea-stages', {name: 'X'}),
      call('put', workspace.id, outsider.id, 'idea-stages/order', {stage_ids: [group.id]}),
      call('put', workspace.id, outsider.id, `idea-stages/${group.id}`, {name: 'X'}),
      call('delete', workspace.id, outsider.id, `idea-stages/${group.id}`),
    ]);
    for (const res of calls) expect(res.status).toBe(404);
    expect(await stageIds(workspace.id)).toEqual([group.id]);
  });
});
