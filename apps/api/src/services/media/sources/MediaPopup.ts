import {DASHBOARD_URI} from '../../../app/constants.js';

/** The sign-in popups end on a page of the dashboard (TryPost `integrations/MediaSourcePopup`) that tells the composer how it went. */
export const POPUP_PATH = '/integrations/media-source';
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Message codes the popup page turns into text (translated by the dashboard). */
export const POPUP_ERRORS = {
  googleConnectFailed: 'google_connect_failed',
  scopeNotGranted: 'scope_not_granted',
  canvaConnectFailed: 'canva_connect_failed',
  canvaEditFailed: 'canva_edit_failed',
  canvaExportFailed: 'canva_export_failed',
} as const;

export interface PopupResult {
  source: string;
  nonce: string | null;
  success: boolean;
  importId?: string | null;
  replaces?: string | null;
  pickerUri?: string | null;
  message?: string | null;
}

export function popupUrl(result: PopupResult): string {
  const url = new URL(POPUP_PATH, DASHBOARD_URI);
  url.searchParams.set('source', result.source);
  url.searchParams.set('success', result.success ? '1' : '0');
  for (const [name, value] of [['nonce', result.nonce], ['import_id', result.importId], ['replaces', result.replaces], ['picker_uri', result.pickerUri], ['message', result.message]] as const) {
    if (value) url.searchParams.set(name, value);
  }
  return url.toString();
}
