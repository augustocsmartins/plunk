/**
 * What the composer keeps in this browser (TryPost `lib/browserStorage.ts`): one value per user, split into items of the
 * user and items of each workspace, so logging out can drop a user's unfinished posts in every workspace and keep the rest.
 * Storage may be unavailable (private mode, blocked): every read falls back to empty and every write is skipped.
 */
export const BROWSER_STORAGE_VERSION = 1;

export interface UserStorage {
  [key: string]: unknown;
}
export interface WorkspaceStorage {
  'composer.autosave'?: unknown;
  'composer.lastUsedAccounts'?: string[];
  [key: string]: unknown;
}
export interface BrowserStorage {
  version: number;
  user: UserStorage;
  workspaces: Record<string, Partial<WorkspaceStorage>>;
}

export const browserStorageKey = (userId: string): string => `plunk:${userId}`;

const empty = (): BrowserStorage => ({version: BROWSER_STORAGE_VERSION, user: {}, workspaces: {}});
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const block = <T>(value: unknown): T => (isObject(value) ? (value as T) : ({} as T));

/** The user's stored value; a missing, unreadable or other-version one reads as empty. */
export const readBrowserStorage = (userId: string): BrowserStorage => {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(browserStorageKey(userId)) ?? 'null');
    if (!isObject(stored) || stored.version !== BROWSER_STORAGE_VERSION) return empty();
    const workspaces = block<Record<string, unknown>>(stored.workspaces);
    return {
      version: BROWSER_STORAGE_VERSION,
      user: block<UserStorage>(stored.user),
      workspaces: Object.fromEntries(Object.entries(workspaces).map(([workspaceId, items]) => [workspaceId, block<Partial<WorkspaceStorage>>(items)])),
    };
  } catch {
    return empty();
  }
};

/** Reads the value again before writing, so two tabs never write back each other's stale copy. */
export const updateBrowserStorage = (userId: string, update: (storage: BrowserStorage) => BrowserStorage): void => {
  try {
    window.localStorage.setItem(browserStorageKey(userId), JSON.stringify(update(readBrowserStorage(userId))));
  } catch {
    return;
  }
};

export const readUserItem = (userId: string, key: string): unknown => readBrowserStorage(userId).user[key];

export const writeUserItem = (userId: string, key: string, value: unknown): void => updateBrowserStorage(userId, storage => ({...storage, user: {...storage.user, [key]: value}}));

/** What is stored for an item of one workspace, unchecked: the caller checks its shape. */
export const readWorkspaceItem = (userId: string, workspaceId: string, key: keyof WorkspaceStorage): unknown => readBrowserStorage(userId).workspaces[workspaceId]?.[key];

/** Saves an item for one workspace; `undefined` removes it. */
export const writeWorkspaceItem = (userId: string, workspaceId: string, key: keyof WorkspaceStorage, value: unknown): void =>
  updateBrowserStorage(userId, storage => ({...storage, workspaces: {...storage.workspaces, [workspaceId]: {...storage.workspaces[workspaceId], [key]: value}}}));
