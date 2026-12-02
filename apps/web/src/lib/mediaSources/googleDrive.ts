import {ALLOWED_MIME_TYPES_LIST, HEIC_MIME_TYPES} from './mimeTypes';
import {signInWithGoogle} from './googleSignIn';
import {loadScript} from './loadScript';

/** `api_key`, `app_id` and `picker_sdk` of the Drive entry of the menu. */
export type GoogleDriveConfig = Record<string, string>;

export interface GoogleDrivePick {
  accessToken: string;
  file: {id: string; name: string};
}

interface DocsView {
  setMimeTypes: (mimeTypes: string) => DocsView;
  setIncludeFolders: (included: boolean) => DocsView;
  setEnableDrives: (enabled: boolean) => DocsView;
}
interface Picker {
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}
interface PickerBuilder {
  setAppId: (appId: string) => PickerBuilder;
  setDeveloperKey: (key: string) => PickerBuilder;
  setOAuthToken: (token: string) => PickerBuilder;
  setLocale: (locale: string) => PickerBuilder;
  addView: (view: DocsView) => PickerBuilder;
  setCallback: (callback: (data: Record<string, unknown>) => void) => PickerBuilder;
  build: () => Picker;
}
interface GoogleNamespace {
  picker?: {
    PickerBuilder: new () => PickerBuilder;
    DocsView: new (viewId?: string) => DocsView;
    ViewId: {DOCS: string};
    Action: {PICKED: string; CANCEL: string};
    Response: {ACTION: string; DOCUMENTS: string};
    Document: {ID: string; NAME: string};
  };
}
type GapiWindow = Window & {gapi?: {load: (libraries: string, config: {callback: () => void; onerror: () => void}) => void}; google?: GoogleNamespace};
const win = (): GapiWindow => window as GapiWindow;

const PICKER_LOCALES: Record<string, string> = {zh: 'zh-CN', 'pt-BR': 'pt-BR'};
const SIGN_IN_POPUP = {width: 520, height: 640};
const PICKER_SELECTOR = '.picker-dialog, .picker-dialog-bg';

/** True while the Picker is on screen, so modal dialogs let it be used (TryPost `isGooglePickerOpen`). */
let pickerOpen = false;
export const isGooglePickerOpen = (): boolean => pickerOpen;

let sdks: Promise<void> | null = null;
/** Test hook: forgets the loaded SDK. */
export const resetGoogleDriveSdk = (): void => {
  sdks = null;
};

const loadPickerSdk = (config: GoogleDriveConfig): Promise<void> => {
  if (win().google?.picker) return Promise.resolve();
  sdks ??= (async () => {
    if (!win().gapi) await loadScript(config.picker_sdk!);
    if (win().google?.picker) return;
    await new Promise<void>((resolve, reject) => win().gapi?.load('picker', {callback: resolve, onerror: () => reject(new Error('Failed to load the Google Picker'))}));
  })().catch((error: unknown) => {
    sdks = null;
    throw error;
  });
  return sdks;
};

/** Loads the Picker SDK ahead of the click, so it opens right after sign-in. */
export const preloadGoogleDrive = (config: GoogleDriveConfig): void => {
  loadPickerSdk(config).catch(() => undefined);
};

const pickerMimeTypes = (heic: boolean): string => [...ALLOWED_MIME_TYPES_LIST, ...(heic ? HEIC_MIME_TYPES : [])].join(',');
const insidePicker = (target: EventTarget | null): boolean => target instanceof Element && target.closest(PICKER_SELECTOR) !== null;

/** A modal dialog's focus trap cannot be switched off from outside, so focus moving into or within the Picker never reaches it. */
export function shieldPickerFocus(): () => void {
  const shield = (event: Event): void => {
    if (insidePicker(event.target) || insidePicker((event as FocusEvent).relatedTarget)) event.stopImmediatePropagation();
  };
  const events = ['focusin', 'focusout'];
  for (const name of events) window.addEventListener(name, shield, true);
  pickerOpen = true;
  return () => {
    for (const name of events) window.removeEventListener(name, shield, true);
    pickerOpen = false;
  };
}

const openPicker = (config: GoogleDriveConfig, accessToken: string, locale: string, heic: boolean): Promise<{id: string; name: string} | null> =>
  new Promise((resolve, reject) => {
    const picker = win().google?.picker;
    if (!picker) {
      resolve(null);
      return;
    }
    const unshield = shieldPickerFocus();
    try {
      const view = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(pickerMimeTypes(heic)).setIncludeFolders(true).setEnableDrives(true);
      const instance = new picker.PickerBuilder()
        .setAppId(config.app_id!)
        .setDeveloperKey(config.api_key!)
        .setOAuthToken(accessToken)
        .setLocale(PICKER_LOCALES[locale] ?? locale)
        .addView(view)
        .setCallback(data => {
          const action = data[picker.Response.ACTION];
          if (action !== picker.Action.PICKED && action !== picker.Action.CANCEL) return;
          unshield();
          instance.dispose();
          const documents = data[picker.Response.DOCUMENTS];
          const picked = Array.isArray(documents) ? (documents[0] as Record<string, unknown> | undefined) : undefined;
          const id = picked?.[picker.Document.ID];
          resolve(action === picker.Action.PICKED && typeof id === 'string' ? {id, name: String(picked?.[picker.Document.NAME] ?? '')} : null);
        })
        .build();
      instance.setVisible(true);
    } catch (error) {
      unshield();
      reject(error);
    }
  });

/**
 * One file from the user's Drive with the narrow `drive.file` scope: the token only reaches the file picked here. Google's
 * sign-in runs in a popup opened inside the click; the server hands back the short-lived token the Picker needs, which then
 * travels only with the import request. Null when the popup was blocked, sign-in failed (a toast says why) or the user
 * cancels the Picker.
 */
export async function pickFromGoogleDrive(workspaceId: string, config: GoogleDriveConfig, locale: string, heic = false, signal?: AbortSignal): Promise<GoogleDrivePick | null> {
  const signIn = signInWithGoogle<{access_token: string; expires_in: number}>(workspaceId, 'google_drive', SIGN_IN_POPUP, signal);
  if (!signIn) return null;
  const sdk = loadPickerSdk(config);
  sdk.catch(() => undefined);
  const token = await signIn.result;
  if (!token?.access_token) return null;
  await sdk;
  const file = await openPicker(config, token.access_token, locale, heic);
  return file ? {accessToken: token.access_token, file} : null;
}
