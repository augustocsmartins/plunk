export type MediaSourceKey = 'canva' | 'giphy' | 'google_drive' | 'google_photos' | 'unsplash';

export interface CanvaPresetOption {
  value: string;
  width: number;
  height: number;
  is_default: boolean;
}

/** One entry of the composer's media menu (`GET /workspaces/:id/media/sources`); public identifiers only, never a secret. */
export interface MediaSourceOption {
  source: MediaSourceKey;
  label: string;
  config: Record<string, string>;
  presets?: CanvaPresetOption[];
}

/** The `import-started` payload the menu hands to the tray: a pending tile to show while the server downloads the file. */
export interface MediaImportStarted {
  importId: string;
  label: string;
  replaces?: string | null;
}
