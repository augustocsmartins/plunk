import {createHash} from 'node:crypto';

import {isSocialTokenEncryptionKey} from '../../../app/instagramConfig.js';

/**
 * The external media sources of the composer's "add media" menu (TryPost `App\Enums\Media\Source` and the
 * `trypost.media_sources` / `services.*` config). Every value is read from the environment on each call, so a source
 * appears in the menu only while its keys exist. The variable names are TryPost's.
 */
export const PICKER_SOURCES = ['canva', 'giphy', 'google_drive', 'google_photos', 'unsplash'] as const;
export type PickerSource = (typeof PICKER_SOURCES)[number];
export type MediaSource = PickerSource | 'ai';

export const SOURCE_LABELS: Record<PickerSource, string> = {
  canva: 'Canva',
  giphy: 'GIPHY',
  google_drive: 'Google Drive',
  google_photos: 'Google Photos',
  unsplash: 'Unsplash',
};

export const isPickerSource = (value: unknown): value is PickerSource => typeof value === 'string' && (PICKER_SOURCES as readonly string[]).includes(value);

type Env = NodeJS.ProcessEnv;

const text = (value: string | undefined): string => (value ?? '').trim();
const flag = (value: string | undefined, fallback: boolean): boolean => (value === undefined || value.trim() === '' ? fallback : !['false', '0', 'off', 'no'].includes(value.trim().toLowerCase()));
const whole = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(text(value), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
/** A base URL without a trailing slash (TryPost `ConfigEnvironment::baseUrl`). */
const baseUrl = (value: string | undefined, fallback: string): string => (text(value) || fallback).replace(/\/+$/, '');
export const hostList = (value: string): string[] => value.split(',').map(host => host.trim()).filter(Boolean);

export const GOOGLE_SCOPES = {
  google_drive: 'https://www.googleapis.com/auth/drive.file',
  google_photos: 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
} as const;

export function mediaSourceSettings(env: Env = process.env) {
  const api = text(env.API_URI).replace(/\/+$/, '');
  return {
    giphy: {
      enabled: flag(env.GIPHY_ENABLED, true),
      apiKey: text(env.GIPHY_API_KEY),
      api: 'https://api.giphy.com/v1',
      website: 'https://giphy.com',
      downloadHosts: '*.giphy.com',
      rating: 'g',
      perMinute: 30,
    },
    unsplash: {
      accessKey: text(env.UNSPLASH_ACCESS_KEY),
      api: baseUrl(env.UNSPLASH_API_URL, 'https://api.unsplash.com'),
      website: baseUrl(env.UNSPLASH_WEBSITE_URL, 'https://unsplash.com'),
      downloadHosts: text(env.UNSPLASH_DOWNLOAD_HOSTS) || 'images.unsplash.com',
      perMinute: whole(env.UNSPLASH_REQUESTS_PER_MINUTE, 30),
    },
    google: {
      clientId: text(env.GOOGLE_MEDIA_CLIENT_ID),
      clientSecret: text(env.GOOGLE_MEDIA_CLIENT_SECRET),
      redirect: text(env.GOOGLE_MEDIA_CLIENT_REDIRECT) || (api ? `${api}/media-sources/google/callback` : ''),
      apiKey: text(env.GOOGLE_MEDIA_API_KEY),
      appId: text(env.GOOGLE_MEDIA_APP_ID),
      authorizeUrl: baseUrl(env.GOOGLE_MEDIA_AUTHORIZE_URL, 'https://accounts.google.com/o/oauth2/v2/auth'),
      tokenApi: baseUrl(env.GOOGLE_MEDIA_OAUTH_API, 'https://oauth2.googleapis.com'),
    },
    googleDrive: {
      enabled: flag(env.GOOGLE_DRIVE_ENABLED, true),
      api: baseUrl(env.GOOGLE_DRIVE_API_URL, 'https://www.googleapis.com/drive/v3'),
      pickerSdk: baseUrl(env.GOOGLE_PICKER_SDK_URL, 'https://apis.google.com/js/api.js'),
      downloadHosts: text(env.GOOGLE_DRIVE_DOWNLOAD_HOSTS) || 'www.googleapis.com,*.googleusercontent.com',
    },
    googlePhotos: {
      enabled: flag(env.GOOGLE_PHOTOS_ENABLED, false),
      api: baseUrl(env.GOOGLE_PHOTOS_PICKER_API_URL, 'https://photospicker.googleapis.com'),
      downloadHosts:
        text(env.GOOGLE_PHOTOS_DOWNLOAD_HOSTS) ||
        'lh3.googleusercontent.com,lh4.googleusercontent.com,lh5.googleusercontent.com,lh6.googleusercontent.com,video-downloads.googleusercontent.com',
      pollsPerMinute: whole(env.GOOGLE_PHOTOS_POLLS_PER_MINUTE, 60),
      maxItems: whole(env.GOOGLE_PHOTOS_MAX_ITEMS, 10),
    },
    canva: {
      enabled: flag(env.CANVA_ENABLED, true),
      clientId: text(env.CANVA_CLIENT_ID),
      clientSecret: text(env.CANVA_CLIENT_SECRET),
      api: baseUrl(env.CANVA_API_URL, 'https://api.canva.com/rest/v1'),
      authorizeUrl: baseUrl(env.CANVA_AUTHORIZE_URL, 'https://www.canva.com/api/oauth/authorize'),
      codeChallengeMethod: text(env.CANVA_CODE_CHALLENGE_METHOD) || 's256',
      downloadHosts: text(env.CANVA_DOWNLOAD_HOSTS) || '*.canva.com',
      editorHosts: text(env.CANVA_EDITOR_HOSTS) || '*.canva.com',
      exportTimeoutSeconds: whole(env.CANVA_EXPORT_TIMEOUT_SECONDS, 120),
      exportPollSeconds: whole(env.CANVA_EXPORT_POLL_SECONDS, 2),
      redirect: api ? `${api}/media-sources/canva/callback` : '',
      returnUrl: api ? `${api}/media-sources/canva/return` : '',
    },
    importTimeoutSeconds: whole(env.MEDIA_IMPORT_TIMEOUT_SECONDS, 600),
    importsPerMinute: whole(env.MEDIA_IMPORTS_PER_MINUTE, 30),
  };
}

const googleOAuthConfigured = (settings: ReturnType<typeof mediaSourceSettings>): boolean => Boolean(settings.google.clientId && settings.google.clientSecret && settings.google.redirect);

/** Whether a source is offered and usable: its flag is on and its keys are set (TryPost `Source::isEnabled`). */
export function isSourceEnabled(source: MediaSource, env: Env = process.env): boolean {
  const s = mediaSourceSettings(env);
  switch (source) {
    case 'unsplash':
      return s.unsplash.accessKey !== '';
    case 'giphy':
      return s.giphy.enabled && s.giphy.apiKey !== '';
    case 'google_drive':
      return s.googleDrive.enabled && googleOAuthConfigured(s) && s.google.apiKey !== '' && s.google.appId !== '';
    case 'google_photos':
      return s.googlePhotos.enabled && googleOAuthConfigured(s);
    case 'canva':
      return s.canva.enabled && s.canva.clientId !== '' && s.canva.clientSecret !== '' && s.canva.redirect !== '';
    default:
      return false;
  }
}

/** The hosts a source's files may be downloaded from; `*.host` matches subdomains only. */
export function downloadHosts(source: PickerSource, env: Env = process.env): string[] {
  const s = mediaSourceSettings(env);
  const hosts = {unsplash: s.unsplash.downloadHosts, giphy: s.giphy.downloadHosts, google_drive: s.googleDrive.downloadHosts, google_photos: s.googlePhotos.downloadHosts, canva: s.canva.downloadHosts}[source];
  return hostList(hosts);
}

/** The hosts a Canva design's `edit_url` may point at. */
export const canvaEditorHosts = (env: Env = process.env): string[] => hostList(mediaSourceSettings(env).canva.editorHosts);

/** Public identifiers only; secrets never leave the server. */
export function publicConfig(source: PickerSource, env: Env = process.env): Record<string, string> {
  const s = mediaSourceSettings(env);
  return source === 'google_drive' ? {api_key: s.google.apiKey, app_id: s.google.appId, picker_sdk: s.googleDrive.pickerSdk} : {};
}

export const CANVA_PRESETS = [
  {value: 'square', width: 1200, height: 1200, is_default: true},
  {value: 'portrait_4_5', width: 1080, height: 1350, is_default: false},
  {value: 'portrait_3_4', width: 1080, height: 1440, is_default: false},
  {value: 'landscape', width: 1200, height: 627, is_default: false},
  {value: 'story', width: 1080, height: 1920, is_default: false},
] as const;
export type CanvaPresetValue = (typeof CANVA_PRESETS)[number]['value'];
export const canvaPreset = (value: unknown): (typeof CANVA_PRESETS)[number] | undefined => CANVA_PRESETS.find(preset => preset.value === value);

export interface MenuEntry {
  source: PickerSource;
  label: string;
  config: Record<string, string>;
  presets?: typeof CANVA_PRESETS;
}

/** The sources offered in the composer menu, in menu order (TryPost `Source::menu`). */
export function sourceMenu(env: Env = process.env): MenuEntry[] {
  return PICKER_SOURCES.filter(source => isSourceEnabled(source, env)).map(source => ({
    source,
    label: SOURCE_LABELS[source],
    config: publicConfig(source, env),
    ...(source === 'canva' ? {presets: CANVA_PRESETS} : {}),
  }));
}

/**
 * The key that seals tokens kept in Redis, on the queue and in `media_source_connections`: the social token key when
 * one is set, else a key derived from `JWT_SECRET`.
 */
export function mediaSecretKey(env: Env = process.env): string {
  const configured = text(env.SOCIAL_TOKEN_ENCRYPTION_KEY);
  return isSocialTokenEncryptionKey(configured) ? configured : createHash('sha256').update(`plunk-media-sources:${text(env.JWT_SECRET)}`).digest('hex');
}

/** Whether a URL's host is on an allow-list (`*.host` matches subdomains only, never the bare domain). */
export function hostAllowed(url: string, allowed: readonly string[] | null): boolean {
  if (allowed === null) return true;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === '') return false;
  return allowed.map(entry => entry.trim().toLowerCase()).some(entry => (entry.startsWith('*.') ? host.endsWith(entry.slice(1)) : host === entry));
}
