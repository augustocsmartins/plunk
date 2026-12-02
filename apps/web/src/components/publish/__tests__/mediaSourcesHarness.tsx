import {vi} from 'vitest';

import type {MediaSourceOption} from '../../../lib/mediaSources/types';

/** Shared scaffolding of the media source component tests (block F): the menu entries, a popup, the broadcast channel, the Google Picker and an IntersectionObserver. */
export const SOURCES: Record<string, MediaSourceOption> = {
  canva: {
    source: 'canva',
    label: 'Canva',
    config: {},
    presets: [
      {value: 'square', width: 1200, height: 1200, is_default: true},
      {value: 'portrait_4_5', width: 1080, height: 1350, is_default: false},
      {value: 'portrait_3_4', width: 1080, height: 1440, is_default: false},
      {value: 'landscape', width: 1200, height: 627, is_default: false},
      {value: 'story', width: 1080, height: 1920, is_default: false},
    ],
  },
  giphy: {source: 'giphy', label: 'GIPHY', config: {}},
  google_drive: {source: 'google_drive', label: 'Google Drive', config: {api_key: 'key', app_id: 'app', picker_sdk: 'https://apis.google.test/api.js'}},
  google_photos: {source: 'google_photos', label: 'Google Photos', config: {}},
  unsplash: {source: 'unsplash', label: 'Unsplash', config: {}},
};
export const ALL_SOURCES = Object.values(SOURCES);

/** What `completeUpload` and the import status answer for a stored file. */
export const stored = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  uploadToken: `tok-${id}`,
  url: `https://m.test/${id}.png`,
  path: `plunk/studio/uploads/${id}.png`,
  type: 'image',
  mimeType: 'image/png',
  originalFilename: `${id}.png`,
  size: 1,
  meta: {width: 1080, height: 1080},
  ...extra,
});

export const done = (media: ReturnType<typeof stored>, replaces: string | null = null) => ({success: true, data: {status: 'done', media, reason: null, replaces}});
export const pending = {success: true, data: {status: 'pending', media: null, reason: null, replaces: null}};
export const failed = (reason: string) => ({success: true, data: {status: 'failed', media: null, reason, replaces: null}});

/** `window.open` answers a popup the test drives; `last()` is the URL it was opened on. */
export function stubPopup(options: {blocked?: boolean} = {}) {
  const popup = {closed: false, close: vi.fn(() => void (popup.closed = true))};
  const open = vi.spyOn(window, 'open').mockImplementation(() => (options.blocked ? null : (popup as unknown as Window)));
  return {
    popup,
    open,
    url: () => new URL(String(open.mock.calls.at(-1)?.[0])),
    nonce: () => new URL(String(open.mock.calls.at(-1)?.[0])).searchParams.get('nonce')!,
  };
}

/** Delivers what the popup page reports, the way a severed opener does: through the same-origin BroadcastChannel. */
export const channels = new Set<{onmessage: ((event: {data: unknown}) => void) | null; name: string}>();
export function installBroadcastChannel() {
  class Channel {
    onmessage: ((event: {data: unknown}) => void) | null = null;
    constructor(public name: string) {
      channels.add(this);
    }
    postMessage(data: unknown) {
      for (const other of channels) if (other !== this && other.name === this.name) other.onmessage?.({data});
    }
    close() {
      channels.delete(this);
    }
  }
  channels.clear();
  vi.stubGlobal('BroadcastChannel', Channel);
}
export function broadcast(payload: Record<string, unknown>) {
  const sender = new (globalThis.BroadcastChannel as unknown as new (name: string) => {postMessage: (data: unknown) => void})('plunk.media-source-popup');
  sender.postMessage({type: 'media-source-popup', ...payload});
}

/** A Google Picker the test answers: `pick` is what the user chose, null for Cancel. */
export function installGooglePicker(pick: {id: string; name: string} | null) {
  const built: Array<{appId?: string; key?: string; token?: string; locale?: string; mimes?: string}> = [];
  const picker = {
    DocsView: class {
      mimes = '';
      setMimeTypes(value: string) {
        this.mimes = value;
        return this;
      }
      setIncludeFolders() {
        return this;
      }
      setEnableDrives() {
        return this;
      }
    },
    ViewId: {DOCS: 'docs'},
    Action: {PICKED: 'picked', CANCEL: 'cancel'},
    Response: {ACTION: 'action', DOCUMENTS: 'docs'},
    Document: {ID: 'id', NAME: 'name'},
    PickerBuilder: class {
      config: (typeof built)[number] = {};
      callback: ((data: Record<string, unknown>) => void) | null = null;
      setAppId(value: string) {
        this.config.appId = value;
        return this;
      }
      setDeveloperKey(value: string) {
        this.config.key = value;
        return this;
      }
      setOAuthToken(value: string) {
        this.config.token = value;
        return this;
      }
      setLocale(value: string) {
        this.config.locale = value;
        return this;
      }
      addView(view: {mimes: string}) {
        this.config.mimes = view.mimes;
        return this;
      }
      setCallback(callback: (data: Record<string, unknown>) => void) {
        this.callback = callback;
        return this;
      }
      build() {
        built.push(this.config);
        const callback = this.callback!;
        return {
          setVisible: () => callback(pick ? {action: 'picked', docs: [pick]} : {action: 'cancel'}),
          dispose: () => undefined,
        };
      }
    },
  };
  (window as unknown as {google: unknown}).google = {picker};
  return built;
}
export const removeGooglePicker = () => {
  delete (window as unknown as {google?: unknown}).google;
  delete (window as unknown as {gapi?: unknown}).gapi;
};

/** An IntersectionObserver whose entries the test fires: `reachEnd()` scrolls the sentinel into view. */
export function installIntersectionObserver() {
  const observers = new Set<{callback: IntersectionObserverCallback; target: Element | null}>();
  class Observer {
    entry: {callback: IntersectionObserverCallback; target: Element | null};
    constructor(callback: IntersectionObserverCallback) {
      this.entry = {callback, target: null};
      observers.add(this.entry);
    }
    observe(target: Element) {
      this.entry.target = target;
    }
    unobserve() {}
    disconnect() {
      observers.delete(this.entry);
    }
  }
  vi.stubGlobal('IntersectionObserver', Observer);
  return {reachEnd: () => [...observers].forEach(({callback, target}) => target && callback([{isIntersecting: true, target} as IntersectionObserverEntry], {} as IntersectionObserver))};
}
