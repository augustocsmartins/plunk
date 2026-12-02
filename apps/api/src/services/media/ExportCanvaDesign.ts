import {prisma} from '../../database/prisma.js';
import {completeImport, failImport} from './MediaImports.js';
import {downloadHosts, mediaSourceSettings} from './sources/MediaSources.js';
import {CanvaClient} from './sources/Canva.js';
import {importRemoteFile} from './RemoteMediaImporter.js';
import {importTimeoutSeconds} from './MediaImportQueue.js';

/** The reason a failed Canva export carries (TryPost `ExportCanvaDesign::FAILURE`). */
export const CANVA_EXPORT_FAILURE = 'canva_export_failed';

export interface CanvaExportPayload {
  importId: string;
  connectionId: string;
  designId: string;
  workspaceId: string;
  userId: string;
}

const defaultSleep = (seconds: number) => new Promise<void>(resolve => setTimeout(resolve, seconds * 1000));

/** Starts the export and polls it until Canva is done or the export window ends; null when it failed or timed out. */
async function exportedUrl(payload: CanvaExportPayload, deadline: number, sleep: (seconds: number) => Promise<void>): Promise<string | null> {
  const settings = mediaSourceSettings().canva;
  const exportDeadline = Math.min(Date.now() + settings.exportTimeoutSeconds * 1000, deadline);
  try {
    const accessToken = await CanvaClient.freshAccessToken(payload.connectionId);
    const jobId = await CanvaClient.startExport(accessToken, payload.designId);
    for (;;) {
      const result = await CanvaClient.export(accessToken, jobId);
      if (result.status !== 'in_progress') return result.status === 'success' && result.urls[0] ? result.urls[0] : null;
      if (Date.now() + settings.exportPollSeconds * 1000 > exportDeadline) return null;
      await sleep(settings.exportPollSeconds);
    }
  } catch {
    return null;
  }
}

/**
 * Exports page 1 of a design as a PNG and imports it as a temporary upload (TryPost `ExportCanvaDesign`). A connection of
 * another user, or a user who lost the workspace, fails without calling Canva.
 */
export async function exportCanvaDesign(payload: CanvaExportPayload, options: {sleep?: (seconds: number) => Promise<void>} = {}): Promise<void> {
  const timeout = importTimeoutSeconds();
  const deadline = Date.now() + Math.floor(timeout / 2) * 1000;
  const [workspace, membership, connection] = await Promise.all([
    prisma.workspace.findUnique({where: {id: payload.workspaceId}, select: {id: true}}),
    prisma.membership.findUnique({where: {userId_workspaceId: {userId: payload.userId, workspaceId: payload.workspaceId}}}),
    prisma.mediaSourceConnection.findFirst({where: {id: payload.connectionId, userId: payload.userId, source: 'canva'}}),
  ]);
  if (!workspace || !membership || !connection) return failImport(payload.importId, CANVA_EXPORT_FAILURE);

  const url = await exportedUrl(payload, deadline, options.sleep ?? defaultSleep);
  if (url === null) return failImport(payload.importId, CANVA_EXPORT_FAILURE);

  const imported = await importRemoteFile(
    payload.workspaceId,
    {url, filename: `canva-${payload.designId}.png`, allowedHosts: downloadHosts('canva'), source: 'canva', sourceMeta: {design_id: payload.designId}},
    ['image'],
    {deadline: new Date(deadline), timeoutSeconds: timeout},
  );
  if (imported.failure !== undefined) return failImport(payload.importId, imported.failure);
  return completeImport(payload.importId, imported.media.id);
}

