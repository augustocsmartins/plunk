import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';

const storage = vi.hoisted(() => ({keys: new Set<string>(), headCalls: 0}));

vi.mock('../../S3Service.js', () => ({
  listMediaObjectKeys: async function* () {
    for (const key of [...storage.keys]) yield key;
  },
  headObject: async (key: string) => {
    storage.headCalls++;
    return storage.keys.has(key) ? {size: 1, contentType: null} : null;
  },
}));

const {auditMedia, isCleanAudit} = await import('../AuditMedia.js');
const prisma = getPrismaClient();
let counter = 0;
const key = () => `ws/audit-${++counter}-${Math.random()}.jpg`;

async function owned(workspaceId: string, owner: {postId?: string; ideaId?: string; uploadToken?: string}, createdAt?: Date) {
  const path = key();
  storage.keys.add(path);
  return prisma.media.create({data: {workspaceId, ...owner, type: 'image', path, originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(1), meta: {uploadedAt: 'x'}, ...(createdAt ? {createdAt} : {})}});
}

async function seedClean() {
  const {workspace} = await factories.createUserWithWorkspace();
  const post = await prisma.post.create({data: {workspaceId: workspace.id}});
  const idea = await prisma.idea.create({data: {workspaceId: workspace.id, title: 'i'}});
  const postMedia = await owned(workspace.id, {postId: post.id});
  await prisma.post.update({where: {id: post.id}, data: {media: [{id: postMedia.id, path: postMedia.path}]}});
  const ideaMedia = await owned(workspace.id, {ideaId: idea.id});
  await prisma.idea.update({where: {id: idea.id}, data: {media: [{id: ideaMedia.id, path: ideaMedia.path}]}});
  const upload = await owned(workspace.id, {uploadToken: crypto.randomUUID()});
  return {workspace, post, idea, postMedia, ideaMedia, upload};
}

// Ported from TryPost: tests/Feature/Media/AuditMediaTest.php. The audit is a service (Plunk has no artisan command);
// rows of other tests share the database, so findings are compared for the rows each test creates.
describe('auditMedia', () => {
  beforeEach(() => {
    storage.keys.clear();
    storage.headCalls = 0;
  });

  it('a clean workspace reports nothing', async () => {
    await seedClean();
    const report = await auditMedia();
    expect(isCleanAudit(report)).toBe(true);
    for (const findings of Object.values(report)) expect(findings).toEqual([]);
  });

  it('an orphaned file is reported', async () => {
    await seedClean();
    storage.keys.add('ws/orphan.jpg');
    const report = await auditMedia();
    expect(report.orphaned_files).toEqual([{path: 'ws/orphan.jpg'}]);
    expect(isCleanAudit(report)).toBe(false);
  });

  it('a row whose file is missing is reported', async () => {
    const seed = await seedClean();
    storage.keys.delete(seed.ideaMedia.path);
    expect((await auditMedia()).missing_files).toEqual([{media_id: seed.ideaMedia.id, path: seed.ideaMedia.path}]);
  });

  it('the audit can skip the per-row file check', async () => {
    const seed = await seedClean();
    storage.keys.delete(seed.ideaMedia.path);
    storage.headCalls = 0;
    const skipped = await auditMedia({checkMissingFiles: false});
    expect(skipped.missing_files).toEqual([]);
    expect(storage.headCalls).toBe(0);
  });

  it('json drift is reported in both directions', async () => {
    const seed = await seedClean();
    const ghost = crypto.randomUUID();
    await prisma.post.update({where: {id: seed.post.id}, data: {media: [{id: ghost, path: 'ws/ghost.jpg'}]}});
    await prisma.idea.update({where: {id: seed.idea.id}, data: {media: []}});
    const findings = (await auditMedia()).json_drift;
    expect(findings).toHaveLength(3);
    expect(findings).toEqual(
      expect.arrayContaining([
        {owner_type: 'post', owner_id: seed.post.id, media_id: ghost, problem: 'json_without_row'},
        {owner_type: 'post', owner_id: seed.post.id, media_id: seed.postMedia.id, problem: 'row_without_json'},
        {owner_type: 'idea', owner_id: seed.idea.id, media_id: seed.ideaMedia.id, problem: 'row_without_json'},
      ]),
    );
  });

  it('a cover referenced from the media json counts as owned', async () => {
    const seed = await seedClean();
    const cover = await owned(seed.workspace.id, {postId: seed.post.id});
    await prisma.post.update({where: {id: seed.post.id}, data: {media: [{id: seed.postMedia.id, meta: {cover: {id: cover.id}}}]}});
    expect((await auditMedia()).json_drift).toEqual([]);
  });

  it('a row in another workspace than its owner is reported', async () => {
    const seed = await seedClean();
    const {workspace: other} = await factories.createUserWithWorkspace();
    // The trigger forbids it; replica role lets the test plant the drift an old row could have.
    await prisma.$transaction([
      prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
      prisma.$executeRaw`UPDATE "medias" SET "workspaceId" = ${other.id} WHERE "id" = ${seed.postMedia.id}`,
    ]);
    const findings = (await auditMedia()).workspace_mismatch;
    expect(findings).toEqual([
      {media_id: seed.postMedia.id, path: seed.postMedia.path, owner: 'post', media_workspace_id: other.id, owner_workspace_id: seed.workspace.id},
    ]);
  });

  it('a temporary upload past retention is reported and a fresh one is not', async () => {
    const seed = await seedClean();
    const stale = await owned(seed.workspace.id, {uploadToken: crypto.randomUUID()}, new Date(Date.now() - 30 * 3_600_000));
    const findings = (await auditMedia()).stale_uploads;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({media_id: stale.id, path: stale.path});
  });

  it('an upload the browser has not confirmed is not reported as a missing file', async () => {
    const {workspace} = await factories.createUserWithWorkspace();
    await prisma.media.create({data: {workspaceId: workspace.id, uploadToken: crypto.randomUUID(), type: 'image', path: key(), originalFilename: 'a.jpg', mimeType: 'image/jpeg', size: BigInt(1)}});
    expect((await auditMedia()).missing_files).toEqual([]);
  });
});
