import type {MediaItem} from './types';

const present = (value: unknown): boolean => value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0) && !(typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0);

/** What the media editor sets on an item for one network: its alt text, tagged people and cover. */
const NETWORK_META = ['alt_text', 'user_tags', 'cover_offset_ms', 'cover', 'cover_source'] as const;
const COVER_META = ['cover', 'cover_source', 'cover_offset_ms'] as const;

/** Whether the media editor changed the item for the network it was edited on. */
export const isEditedMedia = (item: MediaItem): boolean => present(item.original);

/** The item without the composer's `original`, as the server takes it. */
export const withoutOriginal = (item: MediaItem): MediaItem => {
  const copy = {...item};
  delete copy.original;
  return copy;
};

/** The item's own file with nothing set for a network (what a network that never edited it starts from). */
export const asAddedFile = (item: MediaItem): MediaItem => {
  const file = withoutOriginal(item);
  if (!present(file.meta)) return file;
  const meta = {...file.meta};
  NETWORK_META.forEach(key => delete meta[key]);
  return {...file, meta};
};

/** The item as it was added, before the media editor changed it for a network. */
export const uneditedMedia = (item: MediaItem): MediaItem => (present(item.original) ? withoutOriginal(item.original!) : item);

/** The id of the shared item an edit changed. */
export const editedId = (edit: MediaItem): string => (present(edit.original) ? edit.original!.id : edit.id);

const editedItem = (item: MediaItem, edits: MediaItem[]): MediaItem => edits.find(candidate => editedId(candidate) === item.id) ?? item;

/** The shared media with one network's edits in place of the items they changed. */
export const withMediaEdits = (shared: MediaItem[], edits: MediaItem[]): MediaItem[] => shared.map(item => editedItem(item, edits));

/** The import that replaces an item keeps its alt text and tagged people; an item a network edited stays that network's edit. */
export const replacementFor = (replaced: MediaItem, item: MediaItem): MediaItem => {
  const meta: NonNullable<MediaItem['meta']> = {...item.meta};
  if (present(replaced.meta?.alt_text)) meta.alt_text = replaced.meta!.alt_text;
  if (present(replaced.meta?.user_tags)) meta.user_tags = replaced.meta!.user_tags;
  const replacement: MediaItem = {...item, meta};
  return present(replaced.original) ? {...replacement, original: asAddedFile(item)} : replacement;
};

/** A network's edit of a shared item, carried onto the file that replaces that item. */
export const replacedEdit = (edit: MediaItem, replaces: string, item: MediaItem): MediaItem => (editedId(edit) !== replaces ? edit : replacementFor(edit, item));

/** The item without its cover, keeping its alt text and tagged people. */
export const withoutCover = (item: MediaItem): MediaItem => {
  if (!present(item.meta)) return item;
  const meta = {...item.meta};
  COVER_META.forEach(key => delete meta[key]);
  return {...item, meta};
};
