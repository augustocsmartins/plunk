import type {MediaItem} from '../composer/types';
import {createPopupNonce, fetchJson, openSourcePopup, popupApiUrl, waitForPopupResult} from './popup';
import type {CanvaPresetOption} from './types';

export interface CanvaResult {
  importId: string;
  replaces: string | null;
}

const POPUP_WIDTH = 1200;
const POPUP_HEIGHT = 800;

export const defaultCanvaPreset = (presets: CanvaPresetOption[] | undefined): CanvaPresetOption | undefined => presets?.find(preset => preset.is_default) ?? presets?.[0];

/** Opens Canva in a popup (synchronously, so the click keeps it from being blocked) and resolves with the import its return produced, or null. */
function openCanvaPopup(workspaceId: string, popupUrl: (nonce: string) => string, signal?: AbortSignal): Promise<CanvaResult | null> {
  const nonce = createPopupNonce();
  const popup = openSourcePopup(popupUrl(nonce), `canva-${nonce}`, POPUP_WIDTH, POPUP_HEIGHT);
  if (!popup) return Promise.resolve(null);
  return waitForPopupResult<CanvaResult>({
    popup,
    source: 'canva',
    nonce,
    signal,
    failureMessage: 'Could not bring your design back from Canva. Please try again.',
    fromMessage: data => (data.import_id ? {importId: data.import_id, replaces: data.replaces ?? null} : null),
    fromServer: async () => {
      const result = await fetchJson<{import_id: string | null; replaces: string | null}>('GET', `/workspaces/${workspaceId}/media/canva/returns/${nonce}`);
      return result.import_id ? {importId: result.import_id, replaces: result.replaces} : null;
    },
  });
}

export const openCanva = (workspaceId: string, preset: string, signal?: AbortSignal): Promise<CanvaResult | null> =>
  openCanvaPopup(workspaceId, nonce => popupApiUrl(`/workspaces/${workspaceId}/media/canva/designs/create`, {preset, nonce}), signal);

/** Reopens the design a Canva-made media item came from; the result replaces that item. */
export const editInCanva = (workspaceId: string, mediaId: string, signal?: AbortSignal): Promise<CanvaResult | null> =>
  openCanvaPopup(workspaceId, nonce => popupApiUrl(`/workspaces/${workspaceId}/media/canva/designs/edit`, {media: mediaId, nonce}), signal);

/** The Canva design a media item was exported from, if any. */
export function canvaDesignId(item: Pick<MediaItem, 'meta' | 'source_meta'>): string | null {
  const designId = (item.meta as {source_meta?: {design_id?: unknown}} | undefined)?.source_meta?.design_id ?? item.source_meta?.design_id;
  return typeof designId === 'string' && designId !== '' ? designId : null;
}
