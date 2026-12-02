import type {RemoteFile} from '../RemoteMediaImporter.js';
import {downloadHosts, GOOGLE_SCOPES, mediaSourceSettings, type PickerSource} from './MediaSources.js';

/** A Drive file id is a plain token: it can never carry a path, a query or another host. */
export const DRIVE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** The remote file for a Drive pick: the bearer token travels as a header the importer drops on any redirect (TryPost `GoogleDriveFiles`). */
export function driveRemoteFile(accessToken: string, file: {id: string; name?: string}): RemoteFile {
  if (!DRIVE_FILE_ID_PATTERN.test(file.id)) throw new Error('Invalid Google Drive file id.');
  return {
    url: `${mediaSourceSettings().googleDrive.api}/files/${file.id}?alt=media&supportsAllDrives=true`,
    filename: file.name ?? '',
    headers: {Authorization: `Bearer ${accessToken}`},
    allowedHosts: downloadHosts('google_drive'),
    source: 'google_drive',
    sourceMeta: {file_id: file.id},
  };
}

export const googleScope = (source: PickerSource): string => {
  const scope = (GOOGLE_SCOPES as Record<string, string>)[source];
  if (!scope) throw new Error(`${source} has no Google scope.`);
  return scope;
};

const REQUEST_TIMEOUT_MS = 20_000;

/** Google sign-in for Drive and Photos, run server-side with PKCE (TryPost `GoogleMediaOAuth`). */
export const GoogleMediaOAuth = {
  authorizeUrl(source: PickerSource, state: string, codeChallenge: string): string {
    const {google} = mediaSourceSettings();
    const query = new URLSearchParams({
      client_id: google.clientId,
      redirect_uri: google.redirect,
      response_type: 'code',
      scope: googleScope(source),
      access_type: 'online',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    return `${google.authorizeUrl}?${query.toString().replace(/\+/g, '%20')}`;
  },

  async exchangeCode(code: string, verifier: string): Promise<{accessToken: string; expiresIn: number; scopes: string[]}> {
    const {google} = mediaSourceSettings();
    const response = await fetch(`${google.tokenApi}/token`, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'},
      body: new URLSearchParams({grant_type: 'authorization_code', code, code_verifier: verifier, client_id: google.clientId, client_secret: google.clientSecret, redirect_uri: google.redirect}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json = (await response.json().catch(() => ({}))) as {access_token?: string; expires_in?: number; scope?: string};
    if (!response.ok || !json.access_token) throw new Error(`Google code exchange failed (${response.status}).`);
    return {accessToken: json.access_token, expiresIn: Number(json.expires_in ?? 0), scopes: String(json.scope ?? '').split(/\s+/).filter(Boolean)};
  },
};
