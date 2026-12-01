import {hasPixelChanges} from '../media/imageCrop';
import {isImage, isVideo} from '../media/mediaType';
import {asAddedFile} from './mediaEdits';
import {coverNeedsRender, type EditorRules, hasEditChanges, type MediaEdit, needsFrameCapture, withEditedMeta} from './mediaEditor';
import type {MediaItem} from './types';

/** What applying needs from the browser: draw an edited image, draw a cover, grab a video frame, and upload a file. */
export interface EditDeps {
  renderImage: (item: MediaItem, edit: MediaEdit) => Promise<{file: File; width: number; height: number}>;
  renderCover: (edit: MediaEdit) => Promise<{file: File; width: number; height: number}>;
  captureFrame: (item: MediaItem, milliseconds: number) => Promise<File>;
  upload: (file: File) => Promise<MediaItem>;
}

export class EditApplyError extends Error {
  constructor(public readonly reason: 'prepare' | 'upload') {
    super(reason);
  }
}

/** The edited item remembers the one it came from, so a network that never edited it keeps the file as it was added. */
const marked = (original: MediaItem, edited: MediaItem): MediaItem => ({...edited, original: original.original ?? asAddedFile(original)});

/**
 * Applies the editor's edits (TryPost `MediaEditorDialog` apply): an image with pixel changes is drawn, uploaded and replaces the file;
 * a video's cover image (or the frame screenshot a network without frame times needs) is uploaded and set as its cover; alt text,
 * people and the frame time are written on the item. Items without changes are returned as they were.
 */
export async function applyMediaEdits(items: MediaItem[], edits: Map<number, MediaEdit>, rules: EditorRules[], deps: EditDeps): Promise<MediaItem[]> {
  const result = [...items];
  for (const [index, edit] of edits) {
    const item = items[index];
    if (!item || !hasEditChanges(edit, item)) continue;
    let base = item;
    if (isImage(item) && hasPixelChanges(edit)) {
      let rendered;
      try {
        rendered = await deps.renderImage(item, edit);
      } catch {
        throw new EditApplyError('prepare');
      }
      let uploaded: MediaItem;
      try {
        uploaded = await deps.upload(rendered.file);
      } catch {
        throw new EditApplyError('upload');
      }
      base = {...uploaded, meta: {...item.meta, ...uploaded.meta, width: rendered.width, height: rendered.height}};
    }
    let cover: MediaItem | null = null;
    if (isVideo(item)) {
      try {
        if (edit.coverImage && edit.coverSource === 'image' && coverNeedsRender(edit.coverImage)) {
          const rendered = await deps.renderCover(edit);
          cover = await deps.upload(rendered.file);
        } else if (needsFrameCapture(item, edit, rules) && edit.coverOffsetMs !== null) {
          cover = await deps.upload(await deps.captureFrame(item, edit.coverOffsetMs));
        }
      } catch {
        throw new EditApplyError('upload');
      }
    }
    result[index] = marked(item, withEditedMeta(base, edit, cover));
  }
  return result;
}
