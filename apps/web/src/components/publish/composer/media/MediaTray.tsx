import {AlertTriangle, FileText, GripVertical, ImagePlus, Loader2, Palette, Pencil, Play, Tag, Text, X} from 'lucide-react';
import {type DragEvent, useRef, useState} from 'react';

import {type EditorRules, type EditorTab, editorTabsFor} from '../../../../lib/composer/mediaEditor';
import type {MediaItem} from '../../../../lib/composer/types';
import {useTranslation} from '../../../../lib/i18n';
import {heicDisplayName, heicPreviewUrl, uploadErrorMessage} from '../../../../lib/media/heic';
import {acceptAttribute, isDocument, isHeic, isVideo, mediaKey, type UploadLimits} from '../../../../lib/media/mediaType';
import {isRetryable, type MediaUploadQueue, type PendingImport, type UploadEntry} from '../../../../lib/media/uploadClient';
import {withCoversFor, videoFrameUrl} from '../../../../lib/media/videoCover';
import {canvaDesignId} from '../../../../lib/mediaSources/canva';

/** What a tray reads of an upload queue (`useMediaUpload`). */
export interface TrayUploader {
  entries: UploadEntry[];
  imports: PendingImport[];
  busy: boolean;
  failed: boolean;
  add: (files: File[]) => void;
  retry: (key: string) => void;
  cancel: (key: string) => void;
  remove: (key: string) => void;
  queue?: MediaUploadQueue;
}

const SUGGESTED_LIMIT = 10;
const TILE = 'size-[120px]';

const nameOf = (item: MediaItem): string => item.original_filename ?? '';

function UploadTile({testIdPrefix, index, entry, uploader, limits}: {testIdPrefix: string; index: number; entry: UploadEntry; uploader: TrayUploader; limits: UploadLimits}) {
  const {t} = useTranslation();
  if (entry.state === 'uploading') {
    return (
      <div className={`relative ${TILE} shrink-0 overflow-hidden rounded-lg border bg-neutral-50`} data-testid={`${testIdPrefix}-upload-item`} role="status" aria-label={entry.file.name}>
        <div className="flex size-full flex-col items-center justify-center gap-2 p-2 text-center text-xs text-neutral-500">
          <Loader2 className="size-5 animate-spin" aria-hidden="true" />
          <span className="max-w-full truncate">{entry.file.name}</span>
          <span data-testid={`${testIdPrefix}-upload-progress-${index}`}>{Math.round(entry.progress)}%</span>
        </div>
        <button type="button" data-testid={`${testIdPrefix}-upload-cancel-${index}`} aria-label={t('Cancel upload')} title={t('Cancel upload')} className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => uploader.cancel(entry.key)}><X className="size-3.5" /></button>
      </div>
    );
  }
  const message = entry.message ?? uploadErrorMessage(entry.reason, {size: entry.limitBytes ? Math.round(entry.limitBytes / 1024 / 1024) : limits.max_bytes.image / 1024 / 1024});
  return (
    <div className={`relative ${TILE} shrink-0 overflow-hidden rounded-lg border border-red-300 bg-red-50`} data-testid={`${testIdPrefix}-upload-error`} data-reason={entry.reason} role="alert">
      <div className="flex size-full flex-col items-center justify-center gap-1 p-2 text-center text-xs text-red-700">
        <AlertTriangle className="size-4" aria-hidden="true" />
        <span className="line-clamp-3" data-testid={`${testIdPrefix}-upload-error-message-${index}`}>{message}</span>
        {isRetryable(entry.reason) && <button type="button" data-testid={`${testIdPrefix}-upload-retry-${index}`} className="rounded-md border bg-white px-2 py-0.5 text-xs" onClick={() => uploader.retry(entry.key)}>{t('Retry')}</button>}
      </div>
      <button type="button" data-testid={`${testIdPrefix}-upload-remove-${index}`} aria-label={t('Remove')} title={t('Remove')} className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => uploader.remove(entry.key)}><X className="size-3.5" /></button>
    </div>
  );
}

function Thumb({item, transformBaseUrl}: {item: MediaItem; transformBaseUrl?: string | null}) {
  if (isVideo(item)) {
    const cover = item.meta?.cover?.url;
    return cover ? <img src={cover} alt={nameOf(item)} className="size-full object-cover" /> : <video src={videoFrameUrl(item)} preload="metadata" muted playsInline className="size-full object-cover" />;
  }
  if (isDocument(item)) return <span className="flex size-full items-center justify-center bg-neutral-100"><FileText className="size-8 text-neutral-500" /></span>;
  const source = isHeic({name: item.original_filename, type: item.mime_type}) ? (heicPreviewUrl(transformBaseUrl, item.url) ?? item.url) : item.url;
  return <img src={source} alt={item.meta?.alt_text || (isHeic({name: item.original_filename, type: item.mime_type}) ? heicDisplayName(nameOf(item)) : nameOf(item))} className="size-full object-cover" />;
}

/**
 * The media of one text box (TryPost `MediaTray.vue`): ready tiles in the order the files were added, tiles for uploads running
 * (no more than three at once across every tray), failed or refused, the add tile, drag-and-drop and keyboard reordering, the editor
 * buttons each item's rules allow, and the media removed a moment ago offered back as suggestions.
 */
export function MediaTray({
  items,
  onItems,
  uploader,
  limits,
  transformBaseUrl,
  disabled = false,
  testIdPrefix,
  contentTypes,
  rules,
  itemErrors,
  itemsOnly = false,
  editingLocked = false,
  onEdit,
  onOpen,
  onEditInCanva,
  extra,
}: {
  items: MediaItem[];
  onItems: (items: MediaItem[]) => void;
  uploader: TrayUploader;
  limits: UploadLimits;
  transformBaseUrl?: string | null;
  disabled?: boolean;
  testIdPrefix: string;
  contentTypes: string[];
  rules: EditorRules[];
  itemErrors?: Record<number, string>;
  /** Hides the add tile; files reach the tray from elsewhere. */
  itemsOnly?: boolean;
  /** No editor: the shared media of a post for several networks is edited in each network's card. */
  editingLocked?: boolean;
  onEdit: (index: number, tab: EditorTab) => void;
  onOpen?: (index: number) => void;
  /** Reopens the Canva design a tile came from (shown only on tiles made in Canva); what comes back replaces the tile. */
  onEditInCanva?: (index: number) => void;
  extra?: React.ReactNode;
}) {
  const {t} = useTranslation();
  const [suggested, setSuggested] = useState<MediaItem[]>([]);
  const [moved, setMoved] = useState<{name: string; position: number; total: number} | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const takesCoverImage = rules.some(rule => rule.supportsCustomVideoCover);
  const shown = withCoversFor(items, takesCoverImage);
  void contentTypes;

  const remove = (index: number) => {
    const item = items[index];
    onItems(items.filter((_, position) => position !== index));
    if (item) setSuggested(current => [item, ...current].slice(0, SUGGESTED_LIMIT));
  };
  const restore = (index: number) => {
    const item = suggested[index];
    if (!item || disabled) return;
    onItems([...items, item]);
    setSuggested(current => current.filter((_, position) => position !== index));
  };
  const move = (from: number, to: number) => {
    const item = items[from];
    if (!item || to === from || to < 0 || to >= items.length) return;
    const next = [...items];
    next.splice(from, 1);
    next.splice(to, 0, item);
    onItems(next);
    setMoved({name: nameOf(item), position: to + 1, total: items.length});
    requestAnimationFrame(() => trayRef.current?.querySelector<HTMLElement>(`[data-index="${to}"] [data-media-handle]`)?.focus());
  };
  const onFiles = (files: File[]) => files.length > 0 && !disabled && uploader.add(files);
  const onDropFiles = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onFiles(Array.from(event.dataTransfer?.files ?? []));
  };

  // A new tile is announced by name.
  const [announced, setAnnounced] = useState('');
  const [previousCount, setPreviousCount] = useState(items.length);
  if (items.length !== previousCount) {
    setPreviousCount(items.length);
    if (items.length > previousCount) setAnnounced(nameOf(items[items.length - 1]!));
  }

  const seen = new Map<string, number>();
  const keys = items.map(item => {
    const base = mediaKey(item);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return `${base}#${occurrence}`;
  });
  const imports = uploader.imports.filter(pending => !(pending.state === 'importing' && pending.replaces !== null && items.some(item => item.id === pending.replaces)));

  return (
    <div>
      <div ref={trayRef} className="relative flex flex-wrap gap-3" data-testid={`${testIdPrefix}-media-tray`} onDragOver={event => event.preventDefault()} onDrop={onDropFiles}>
        {items.map((item, index) => {
          const tabs = editingLocked ? [] : editorTabsFor(item, rules);
          const name = nameOf(item);
          const error = itemErrors?.[index];
          const tile = shown[index] ?? item;
          return (
            <div
              key={keys[index]}
              data-index={index}
              data-testid={`${testIdPrefix}-media-item-${index}`}
              draggable={!disabled && items.length > 1}
              onDragStart={event => {
                setDragFrom(index);
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={event => {
                if (dragFrom === null) return;
                event.preventDefault();
                setDragOver(index);
              }}
              onDrop={event => {
                if (dragFrom === null) return;
                event.preventDefault();
                event.stopPropagation();
                move(dragFrom, index);
                setDragFrom(null);
                setDragOver(null);
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setDragOver(null);
              }}
              className={`group relative shrink-0 rounded-lg ${dragOver === index && dragFrom !== index ? 'ring-2 ring-neutral-900' : ''} ${dragFrom === index ? 'opacity-50' : ''}`}
            >
              <div className={`${TILE} relative overflow-hidden rounded-lg border bg-neutral-100 ${error ? 'border-red-400' : ''}`} data-testid={`${testIdPrefix}-media-item-tile`}>
                <button type="button" className="block size-full" aria-label={name} onClick={() => onOpen?.(index)}>
                  <Thumb item={tile} transformBaseUrl={transformBaseUrl} />
                  {isVideo(item) && <span className="absolute inset-0 m-auto flex size-8 items-center justify-center rounded-full bg-black/55 text-white"><Play className="size-4" /></span>}
                </button>
                {items.length > 1 && (
                  <button
                    type="button"
                    data-media-handle
                    data-testid={`${testIdPrefix}-drag-handle-${index}`}
                    aria-label={t('Reorder {name}', {name})}
                    title={t('Drag to reorder')}
                    aria-describedby={`${testIdPrefix}-reorder-hint`}
                    disabled={disabled}
                    className="absolute left-1.5 top-1.5 flex size-6 cursor-grab items-center justify-center rounded-md border bg-white/90 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                    onKeyDown={event => {
                      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') (event.preventDefault(), move(index, index - 1));
                      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') (event.preventDefault(), move(index, index + 1));
                    }}
                  >
                    <GripVertical className="size-3.5" />
                  </button>
                )}
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/50 to-transparent p-1.5 opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                  <div className="flex gap-1">
                    {tabs.includes('edit') || tabs.includes('thumbnail') ? (
                      <button type="button" data-testid={`${testIdPrefix}-edit-${index}`} aria-label={t('Edit {name}', {name})} title={t('Edit')} disabled={disabled} className="flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => onEdit(index, tabs.includes('edit') ? 'edit' : 'thumbnail')}><Pencil className="size-3.5" /></button>
                    ) : null}
                    {tabs.includes('alt') && (
                      <button type="button" data-testid={`${testIdPrefix}-alt-${index}`} aria-label={t('Add alt text to {name}', {name})} title={t('Alt text')} disabled={disabled} className={`flex h-6 items-center justify-center rounded-md border px-1.5 text-[10px] font-semibold ${item.meta?.alt_text ? 'bg-neutral-900 text-white' : 'bg-white/90'}`} onClick={() => onEdit(index, 'alt')}><Text className="mr-0.5 size-3" />ALT</button>
                    )}
                    {onEditInCanva && canvaDesignId(item) && (
                      <button type="button" data-testid={`${testIdPrefix}-canva-${index}`} aria-label={t('Edit {name} in Canva', {name})} title={t('Edit in Canva')} disabled={disabled} className="flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => onEditInCanva(index)}><Palette className="size-3.5" /></button>
                    )}
                    {tabs.includes('tags') && (
                      <button type="button" data-testid={`${testIdPrefix}-tag-${index}`} aria-label={t('Tag people in {name}', {name})} title={t('Tag people')} disabled={disabled} className="flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => onEdit(index, 'tags')}><Tag className="size-3.5" /></button>
                    )}
                  </div>
                </div>
                <button type="button" data-testid={`${testIdPrefix}-remove-${index}`} aria-label={t('Remove {name}', {name})} title={t('Remove')} disabled={disabled} className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => remove(index)}><X className="size-3.5" /></button>
              </div>
              {error && <p className="mt-1 w-[120px] text-xs text-red-600" role="alert" data-testid={`${testIdPrefix}-media-error-${index}`}>{error}</p>}
            </div>
          );
        })}
        {uploader.entries.map((entry, index) => <UploadTile key={entry.key} testIdPrefix={testIdPrefix} index={index} entry={entry} uploader={uploader} limits={limits} />)}
        {imports.map((pending, index) => (
          <div key={pending.key} data-testid={`${testIdPrefix}-import-${pending.state === 'error' ? 'error' : 'item'}`} role={pending.state === 'error' ? 'alert' : 'status'} className={`relative flex ${TILE} shrink-0 flex-col items-center justify-center gap-2 rounded-lg border p-2 text-center text-xs ${pending.state === 'error' ? 'border-red-300 bg-red-50 text-red-700' : 'bg-neutral-100 text-neutral-500'}`}>
            {pending.state === 'importing' ? <><Loader2 className="size-5 animate-spin" /><span>{t('Importing…')}</span></> : <span>{t('The file could not be imported. Please try again.')}</span>}
            <button type="button" data-testid={`${testIdPrefix}-import-${pending.state === 'error' ? 'remove' : 'cancel'}-${index}`} aria-label={pending.state === 'error' ? t('Remove') : t('Cancel upload')} className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-md border bg-white/90" onClick={() => uploader.cancel(pending.key)}><X className="size-3.5" /></button>
          </div>
        ))}
        {!itemsOnly && (
          <>
            <button type="button" data-testid={`${testIdPrefix}-dropzone`} disabled={disabled} className={`${TILE} flex shrink-0 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed text-sm text-neutral-500 hover:bg-neutral-50 disabled:opacity-50`} onClick={() => input.current?.click()}>
              <ImagePlus className="size-5" />
              <span>{t('Add media')}</span>
            </button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              data-testid={`${testIdPrefix}-file-input`}
              accept={acceptAttribute(limits.heic)}
              onChange={event => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                onFiles(files);
              }}
            />
          </>
        )}
        {extra}
      </div>
      <p id={`${testIdPrefix}-reorder-hint`} className="sr-only">{t('Drag the handle to reorder, or press the left and right arrow keys.')}</p>
      <p role="status" aria-live="polite" className="sr-only" data-testid={`${testIdPrefix}-media-moved`}>{moved ? t('Moved {name} to position {position} of {total}', moved) : announced ? t('Uploaded {name}', {name: announced}) : ''}</p>
      {suggested.length > 0 && (
        <div className="mt-3 space-y-2" data-testid={`${testIdPrefix}-suggested-media`}>
          <div className="flex items-center justify-between text-xs text-neutral-500">
            <span>{t('Suggested media')}</span>
            <button type="button" data-testid={`${testIdPrefix}-suggested-dismiss`} aria-label={t('Dismiss suggested media')} className="rounded-md p-1 hover:bg-neutral-100" onClick={() => setSuggested([])}><X className="size-3.5" /></button>
          </div>
          <div className="flex flex-wrap gap-2">
            {suggested.map((item, index) => (
              <button key={`${mediaKey(item)}-${index}`} type="button" data-testid={`${testIdPrefix}-suggested-${index}`} disabled={disabled} className="size-14 overflow-hidden rounded-md border bg-neutral-100 disabled:opacity-50" aria-label={nameOf(item)} onClick={() => restore(index)}><Thumb item={item} transformBaseUrl={transformBaseUrl} /></button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
