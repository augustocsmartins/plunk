import {prisma} from '../../database/prisma.js';
import * as S3Service from '../S3Service.js';
import {MEDIA_UPLOAD_RETENTION_HOURS} from './PruneUploads.js';

const CHUNK = 500;

export interface AuditReport {
  orphaned_files: Array<{path: string}>;
  missing_files: Array<{media_id: string; path: string}>;
  owner_count: Array<{media_id: string; path: string; owners: string}>;
  json_drift: Array<{owner_type: 'post' | 'idea'; owner_id: string; media_id: string; problem: 'json_without_row' | 'row_without_json'}>;
  workspace_mismatch: Array<{media_id: string; path: string; owner: 'post' | 'idea'; media_workspace_id: string; owner_workspace_id: string}>;
  stale_uploads: Array<{media_id: string; path: string; created_at: string}>;
}

/** Owners a row has: one of post, idea or feed item, else its workspace (temporary upload); exactly one is healthy. */
export function mediaOwnerCount(row: {postId: string | null; ideaId: string | null; rssFeedItemId: string | null; workspaceId: string | null}): number {
  const specific = [row.postId, row.ideaId, row.rssFeedItemId].filter(id => id !== null).length;
  return specific > 0 ? specific : row.workspaceId !== null ? 1 : 0;
}

/** Ids a post or idea `media` snapshot points at, covers included (`meta.cover.id`). */
function snapshotIds(media: unknown): string[] {
  const ids = new Set<string>();
  for (const item of Array.isArray(media) ? media : []) {
    const entry = item as {id?: unknown; meta?: {cover?: {id?: unknown}}};
    if (typeof entry?.id === 'string') ids.add(entry.id);
    if (typeof entry?.meta?.cover?.id === 'string') ids.add(entry.meta.cover.id);
  }
  return [...ids];
}

async function orphanedFiles(): Promise<AuditReport['orphaned_files']> {
  const orphans: AuditReport['orphaned_files'] = [];
  let batch: string[] = [];
  const flush = async () => {
    const known = new Set((await prisma.media.findMany({where: {path: {in: batch}}, select: {path: true}})).map(row => row.path));
    for (const path of batch) if (!known.has(path)) orphans.push({path});
    batch = [];
  };
  for await (const key of S3Service.listMediaObjectKeys()) {
    batch.push(key);
    if (batch.length >= CHUNK) await flush();
  }
  if (batch.length > 0) await flush();
  return orphans;
}

async function jsonDrift(owner: 'post' | 'idea'): Promise<AuditReport['json_drift']> {
  const findings: AuditReport['json_drift'] = [];
  let after: string | undefined;
  for (;;) {
    const args = {select: {id: true, media: true}, orderBy: {id: 'asc' as const}, take: CHUNK, ...(after ? {where: {id: {gt: after}}} : {})};
    const owners = owner === 'post' ? await prisma.post.findMany(args) : await prisma.idea.findMany(args);
    if (owners.length === 0) return findings;
    const rows = await prisma.media.findMany({
      where: owner === 'post' ? {postId: {in: owners.map(o => o.id)}} : {ideaId: {in: owners.map(o => o.id)}},
      select: {id: true, postId: true, ideaId: true},
    });
    for (const model of owners) {
      const owned = new Set(rows.filter(row => (owner === 'post' ? row.postId : row.ideaId) === model.id).map(row => row.id));
      const json = new Set(snapshotIds(model.media));
      for (const id of json) if (!owned.has(id)) findings.push({owner_type: owner, owner_id: model.id, media_id: id, problem: 'json_without_row'});
      for (const id of owned) if (!json.has(id)) findings.push({owner_type: owner, owner_id: model.id, media_id: id, problem: 'row_without_json'});
    }
    after = owners[owners.length - 1]!.id;
    if (owners.length < CHUNK) return findings;
  }
}

async function workspaceMismatches(): Promise<AuditReport['workspace_mismatch']> {
  const rows = await prisma.$queryRaw<Array<{media_id: string; path: string; owner: 'post' | 'idea'; media_workspace_id: string | null; owner_workspace_id: string}>>`
    SELECT m."id" AS media_id, m."path", 'post' AS owner, m."workspaceId" AS media_workspace_id, p."workspaceId" AS owner_workspace_id
      FROM "medias" m JOIN "posts" p ON p."id" = m."postId"
     WHERE m."workspaceId" IS DISTINCT FROM p."workspaceId"
    UNION ALL
    SELECT m."id", m."path", 'idea', m."workspaceId", i."workspaceId"
      FROM "medias" m JOIN "ideas" i ON i."id" = m."ideaId"
     WHERE m."workspaceId" IS DISTINCT FROM i."workspaceId"`;
  return rows.map(row => ({...row, media_workspace_id: row.media_workspace_id ?? ''}));
}

/**
 * Read-only consistency report over `medias` and the stored files (TryPost `AuditMedia`). `checkMissingFiles`
 * false skips the one storage request per row; the bucket listing behind `orphaned_files` stays (a few requests).
 */
export async function auditMedia(options: {checkMissingFiles?: boolean; now?: Date} = {}): Promise<AuditReport> {
  const checkMissingFiles = options.checkMissingFiles ?? true;
  const report: AuditReport = {orphaned_files: [], missing_files: [], owner_count: [], json_drift: [], workspace_mismatch: [], stale_uploads: []};

  report.orphaned_files = await orphanedFiles();

  let after: string | undefined;
  for (;;) {
    const rows = await prisma.media.findMany({where: after ? {id: {gt: after}} : {}, orderBy: {id: 'asc'}, take: CHUNK});
    for (const media of rows) {
      const waitingForBrowser = media.uploadToken !== null && (media.meta as {uploadedAt?: unknown} | null)?.uploadedAt === undefined;
      if (checkMissingFiles && !waitingForBrowser && (await S3Service.headObject(media.path)) === null) {
        report.missing_files.push({media_id: media.id, path: media.path});
      }
      const owners = mediaOwnerCount(media);
      if (owners !== 1) report.owner_count.push({media_id: media.id, path: media.path, owners: String(owners)});
    }
    if (rows.length < CHUNK) break;
    after = rows[rows.length - 1]!.id;
  }

  report.json_drift = [...(await jsonDrift('post')), ...(await jsonDrift('idea'))];
  report.workspace_mismatch = await workspaceMismatches();

  const cutoff = new Date((options.now ?? new Date()).getTime() - MEDIA_UPLOAD_RETENTION_HOURS * 3_600_000);
  const stale = await prisma.media.findMany({
    where: {uploadToken: {not: null}, postId: null, ideaId: null, rssFeedItemId: null, createdAt: {lt: cutoff}},
    select: {id: true, path: true, createdAt: true},
    orderBy: {id: 'asc'},
  });
  report.stale_uploads = stale.map(row => ({media_id: row.id, path: row.path, created_at: row.createdAt.toISOString()}));

  return report;
}

/** Whether the report has nothing to fix (TryPost `media:audit` exits zero). */
export const isCleanAudit = (report: AuditReport): boolean => Object.values(report).every(findings => findings.length === 0);
