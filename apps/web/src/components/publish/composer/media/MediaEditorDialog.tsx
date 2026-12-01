import type {CropPreset} from '@plunk/shared';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Tabs, TabsContent, TabsList, TabsTrigger} from '@plunk/ui';
import {FlipHorizontal, FlipVertical, Loader2, RotateCcw, RotateCw, Sparkles, X} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {applyMediaEdits, EditApplyError} from '../../../../lib/composer/applyMediaEdit';
import {
  canTagMore,
  clampTag,
  coverCropPresetFor,
  coverNeedsRender,
  createMediaEdit,
  type EditorRules,
  type EditorTab,
  editorTabsFor,
  hasEditChanges,
  type MediaEdit,
  newCoverImage,
  normalizeTagUsername,
  presetValuesFor,
  USER_TAGS_MAX,
  type UserTag,
} from '../../../../lib/composer/mediaEditor';
import type {MediaItem} from '../../../../lib/composer/types';
import {useTranslation} from '../../../../lib/i18n';
import {network} from '../../../../lib/network';
import {API_URI} from '../../../../lib/constants';
import {
  ADJUSTMENTS,
  cropPresetsFor,
  cropSelection,
  cssFilter,
  FILTER_PRESETS,
  hasPixelChanges,
  imageTransform,
  type ImageEdit,
  renderImageEdit,
  warmthOverlay,
  workingSize,
} from '../../../../lib/media/imageCrop';
import {DEFAULT_PRESETS} from '../../../../lib/media/presets';
import {isImage, isVideo} from '../../../../lib/media/mediaType';
import {captureVideoFrame, clampCoverOffset, formatCoverOffset, probeImageSize, videoFrameUrl} from '../../../../lib/media/videoCover';
import type {UploadedMedia} from '../../../../lib/media/uploadClient';

const PRESET_LABELS: Record<string, string> = {freeform: 'Freeform', original: 'Original'};
const PRESET_HINTS: Record<string, string> = {freeform: 'Any size', original: 'Full image', portrait: 'Portrait', square: 'Square', landscape: 'Landscape'};
const FILTER_LABELS: Record<string, string> = {original: 'Original', vivid: 'Vivid', mono: 'Mono', sepia: 'Sepia'};
const ADJUSTMENT_LABELS: Record<string, string> = {brightness: 'Brightness', contrast: 'Contrast', saturation: 'Saturation', warmth: 'Warmth'};

const toMediaItem = (uploaded: UploadedMedia): MediaItem => ({id: uploaded.id, url: uploaded.url, path: uploaded.path, type: uploaded.type, mime_type: uploaded.mime_type, original_filename: uploaded.original_filename, size: uploaded.size, upload_token: uploaded.upload_token, created_at: uploaded.created_at, meta: uploaded.meta as MediaItem['meta']});

/** An image the canvas may read: through the app's own origin (no CORS needed), else the file's own URL. */
async function loadEditableImage(workspaceId: string, item: MediaItem): Promise<HTMLImageElement> {
  const load = (src: string, crossOrigin: boolean) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      if (crossOrigin) image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('The image could not be loaded.'));
      image.src = src;
    });
  try {
    const response = await fetch(`${API_URI}/workspaces/${workspaceId}/media/${item.id}/file`, {credentials: 'include'});
    if (response.ok) return await load(URL.createObjectURL(await response.blob()), false);
  } catch {
    // fall through to the file's own URL
  }
  return load(item.url, true);
}

/**
 * The media editor (TryPost `MediaEditorDialog.vue`): crop and transform, filters and adjustments for an image; its description
 * (written or generated with AI); the people tagged on it; and a video's thumbnail (a frame or an uploaded image). Edits of several
 * items wait for one Apply, which uploads what changed in the pixels and writes the rest on the items.
 */
export function MediaEditorDialog({
  open,
  onOpenChange,
  items,
  index,
  tab,
  rules,
  workspaceId,
  aiEnabled = false,
  upload,
  onApply,
  defaultPresets = DEFAULT_PRESETS,
  altLimit = 1000,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: MediaItem[];
  index: number;
  tab: EditorTab;
  rules: EditorRules[];
  workspaceId: string;
  /** `features.ai.enabled`: the generate button does not exist without it. */
  aiEnabled?: boolean;
  upload: (file: File) => Promise<UploadedMedia>;
  onApply: (items: MediaItem[]) => void;
  defaultPresets?: CropPreset[];
  /** The shortest alt text the networks of the post take. */
  altLimit?: number;
}) {
  const {t} = useTranslation();
  const coverPreset = coverCropPresetFor(rules);
  const [active, setActive] = useState(index);
  const [tabValue, setTabValue] = useState<EditorTab>(tab);
  const [edits, setEdits] = useState<Map<number, MediaEdit>>(new Map());
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tagging, setTagging] = useState(false);
  const [pendingTag, setPendingTag] = useState<{x: number; y: number; moving?: string} | null>(null);
  const [tagName, setTagName] = useState('');
  const [tagError, setTagError] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [natural, setNatural] = useState<{width: number; height: number} | null>(null);
  const [coverCaptureFailed, setCoverCaptureFailed] = useState(false);

  useEffect(() => {
    if (open) {
      setActive(index);
      setTabValue(tab);
      setEdits(new Map());
      setError(null);
      setTagging(false);
      setPendingTag(null);
    }
  }, [open, index, tab]);

  const item = items[active];
  const tabs = useMemo(() => (item ? editorTabsFor(item, rules) : []), [item, rules]);
  const edit = item ? (edits.get(active) ?? createMediaEdit(item, coverPreset)) : null;
  const presets = useMemo(() => cropPresetsFor(presetValuesFor(rules, defaultPresets)), [rules, defaultPresets]);
  const video = item ? isVideo(item) : false;

  const update = (patch: Partial<MediaEdit>) => item && edit && setEdits(current => new Map(current).set(active, {...edit, ...patch}));
  const changed = [...edits].some(([position, value]) => items[position] && hasEditChanges(value, items[position]!));
  const changedCount = [...edits].filter(([position, value]) => items[position] && hasEditChanges(value, items[position]!)).length;

  useEffect(() => {
    setNatural(item && isImage(item) && item.meta?.width && item.meta?.height ? {width: item.meta.width, height: item.meta.height} : null);
    setTagging(false);
    setPendingTag(null);
  }, [active, item?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeTab = (next: string) => {
    setTabValue(next as EditorTab);
    setTagging(false);
    setPendingTag(null);
  };

  const apply = async () => {
    setApplying(true);
    setError(null);
    try {
      const saved = await applyMediaEdits(items, edits, rules, {
        renderImage: async (source, value) => {
          const image = await loadEditableImage(workspaceId, source);
          return renderImageEdit(image, value, {fileName: source.original_filename ?? 'image.jpg', mimeType: source.mime_type ?? 'image/jpeg'});
        },
        renderCover: async value => {
          const cover = value.coverImage!;
          const image = await loadEditableImage(workspaceId, {id: cover.item?.id ?? '', url: cover.url} as MediaItem);
          return renderImageEdit(image, cover.crop, {fileName: 'cover.jpg', mimeType: 'image/jpeg'});
        },
        captureFrame: (source, milliseconds) => captureVideoFrame(source.url, milliseconds),
        upload: async file => toMediaItem(await upload(file)),
      });
      onApply(saved);
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof EditApplyError && failure.reason === 'upload' ? t('Could not upload the cropped image. The original remains selected.') : t('Could not prepare the edited images. Please try again.'));
    } finally {
      setApplying(false);
    }
  };

  const generate = async () => {
    if (!item) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const response = await network.fetch<{data?: {alt_text?: string}}>('POST', `/workspaces/${workspaceId}/posts/ai/alt-text`, {media_id: item.id} as never);
      const text = response?.data?.alt_text;
      if (text) update({altText: text});
      else setGenerateError(t('Could not generate alt text. Please try again.'));
    } catch {
      setGenerateError(t('Could not generate alt text. Please try again.'));
    } finally {
      setGenerating(false);
    }
  };

  const commitTag = () => {
    if (!edit || !pendingTag) return;
    const username = normalizeTagUsername(tagName);
    if (!username) return setTagError(true);
    const tag: UserTag = clampTag({username, x: pendingTag.x, y: pendingTag.y});
    const others = edit.userTags.filter(existing => existing.username !== pendingTag.moving);
    update({userTags: [...others, tag]});
    setPendingTag(null);
    setTagName('');
    setTagError(false);
  };
  const placeTag = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!tagging || !edit || (!pendingTag?.moving && !canTagMore(edit.userTags))) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0.5;
    const y = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
    setPendingTag(current => ({x, y, moving: current?.moving}));
  };

  const stageStyle = (value: ImageEdit) => {
    const size = natural ?? {width: 4, height: 3};
    const transform = imageTransform(size, value);
    return {filter: cssFilter(value) || undefined, transform: `rotate(${transform.rotation}rad) scale(${transform.scaleX}, ${transform.scaleY})`};
  };

  if (!item || !edit) return null;
  const selection = natural ? cropSelection(natural, edit) : null;
  const working = natural ? workingSize(natural, edit) : null;
  const overlay = warmthOverlay(edit);
  const cover = edit.coverImage;
  const duration = Number(item.meta?.duration ?? 0);
  const offset = edit.coverOffsetMs ?? 0;
  const tabLabel = (value: EditorTab) => ({edit: t('Edit'), alt: t('Alt Text'), tags: t('Tag People'), thumbnail: t('Thumbnail')})[value];

  return (
    <Dialog open={open} onOpenChange={value => !applying && onOpenChange(value)}>
      <DialogContent className="flex max-h-[92vh] max-w-5xl flex-col gap-3 overflow-hidden" data-testid="media-editor-dialog">
        <DialogHeader>
          <DialogTitle>{t('Edit Media')}</DialogTitle>
          <DialogDescription>{t('Crop, adjust, describe and tag the images of this post.')}</DialogDescription>
        </DialogHeader>
        {items.length > 1 && (
          <div className="flex gap-2 overflow-x-auto" data-testid="media-editor-strip">
            {items.map((entry, position) => (
              <button key={entry.id} type="button" data-testid={`media-editor-item-${position}`} aria-pressed={position === active} className={`size-12 shrink-0 overflow-hidden rounded-md border-2 ${position === active ? 'border-neutral-900' : 'border-transparent'}`} onClick={() => setActive(position)}>
                {isVideo(entry) ? <span className="flex size-full items-center justify-center bg-neutral-800 text-[10px] text-white">{t('Video {number}', {number: position + 1})}</span> : <img src={entry.url} alt={t('Image {number}', {number: position + 1})} className="size-full object-cover" />}
              </button>
            ))}
          </div>
        )}
        <Tabs value={tabs.includes(tabValue) ? tabValue : tabs[0]} onValueChange={changeTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList data-testid="media-editor-tabs">
            {tabs.map(value => <TabsTrigger key={value} value={value} data-testid={`media-editor-tab-${value}`}>{tabLabel(value)}</TabsTrigger>)}
          </TabsList>
          <div className="mt-3 grid min-h-0 flex-1 gap-4 overflow-y-auto md:grid-cols-[minmax(0,1fr)_320px]" data-testid="media-editor-body">
            <div className="relative flex min-h-[280px] items-center justify-center overflow-hidden rounded-lg bg-neutral-100" data-testid="media-editor-stage" data-tagging={tagging ? 'true' : 'false'} onClick={tabValue === 'tags' ? placeTag : undefined}>
              {video ? (
                tabValue === 'thumbnail' && cover && edit.coverSource === 'image' ? <img src={cover.url} alt="" className="max-h-[420px] max-w-full object-contain" data-testid="media-editor-cover" /> : <video src={videoFrameUrl({url: item.url, meta: {cover_offset_ms: offset}})} preload="metadata" muted className="max-h-[420px] max-w-full" data-testid="media-editor-video" />
              ) : (
                <>
                  <div className="relative max-h-[420px] max-w-full overflow-hidden">
                    <img src={item.url} alt={item.original_filename ?? ''} style={tabValue === 'edit' ? stageStyle(edit) : undefined} className="max-h-[420px] max-w-full object-contain" data-testid="media-editor-image" onLoad={event => !natural && setNatural({width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight})} />
                    {overlay && tabValue === 'edit' && <div className="pointer-events-none absolute inset-0" style={{background: overlay}} />}
                    {tabValue === 'edit' && selection && working && (
                      <div className="pointer-events-none absolute border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" data-testid="media-editor-selection" style={{left: `${(selection.sx / working.width) * 100}%`, top: `${(selection.sy / working.height) * 100}%`, width: `${(selection.sw / working.width) * 100}%`, height: `${(selection.sh / working.height) * 100}%`}} />
                    )}
                    {tabValue === 'tags' && [...edit.userTags, ...(pendingTag ? [{username: '', x: pendingTag.x, y: pendingTag.y}] : [])].map((tag, position) => (
                      <span key={`${tag.username}-${position}`} data-testid={tag.username ? `media-editor-tag-${tag.username}` : 'media-editor-tag-draft'} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md bg-black/75 px-1.5 py-0.5 text-xs text-white" style={{left: `${tag.x * 100}%`, top: `${tag.y * 100}%`}}>{tag.username ? `@${tag.username}` : '+'}</span>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="min-w-0 space-y-4 text-sm">
              <TabsContent value="edit" className="mt-0 space-y-4">
                <section>
                  <h3 className="mb-2 font-semibold">{t('Crop & Transform')}</h3>
                  <div className="grid grid-cols-3 gap-1.5" data-testid="media-editor-presets">
                    {presets.map(preset => (
                      <button key={preset.value} type="button" data-testid={`media-editor-preset-${preset.value}`} aria-pressed={edit.preset === preset.value} className={`rounded-md border px-2 py-1.5 text-left text-xs ${edit.preset === preset.value ? 'border-neutral-900 bg-neutral-100' : ''}`} onClick={() => update({preset: preset.value, selection: null})}>
                        <span className="block font-medium">{PRESET_LABELS[preset.value] ? t(PRESET_LABELS[preset.value]!) : preset.value}</span>
                        <span className="text-neutral-500">{t(PRESET_HINTS[preset.shape === 'freeform' ? 'freeform' : preset.value === 'original' ? 'original' : preset.shape]!)}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  <h3 className="mb-2 font-semibold">{t('Rotate & Flip')}</h3>
                  <div className="flex gap-1.5">
                    <Button type="button" size="icon" variant="outline" aria-label={t('Rotate left')} title={t('Rotate left')} data-testid="media-editor-rotate-left" onClick={() => update({quarterTurns: (edit.quarterTurns + 3) % 4, selection: null})}><RotateCcw className="size-4" /></Button>
                    <Button type="button" size="icon" variant="outline" aria-label={t('Rotate right')} title={t('Rotate right')} data-testid="media-editor-rotate-right" onClick={() => update({quarterTurns: (edit.quarterTurns + 1) % 4, selection: null})}><RotateCw className="size-4" /></Button>
                    <Button type="button" size="icon" variant="outline" aria-label={t('Flip horizontally')} title={t('Flip horizontally')} data-testid="media-editor-flip-x" onClick={() => update({flipX: !edit.flipX})}><FlipHorizontal className="size-4" /></Button>
                    <Button type="button" size="icon" variant="outline" aria-label={t('Flip vertically')} title={t('Flip vertically')} data-testid="media-editor-flip-y" onClick={() => update({flipY: !edit.flipY})}><FlipVertical className="size-4" /></Button>
                  </div>
                  <label className="mt-3 block space-y-1"><span className="flex justify-between"><span>{t('Straighten')}</span><span className="text-neutral-500">{edit.straighten}°</span></span><input type="range" min={-45} max={45} step={1} value={edit.straighten} data-testid="media-editor-straighten" className="w-full" onChange={event => update({straighten: Number(event.target.value)})} /></label>
                  <div className="mt-2 flex gap-2">
                    <Button type="button" size="sm" variant="outline" data-testid="media-editor-center" disabled={edit.selection === null} onClick={() => update({selection: null})}>{t('Center')}</Button>
                    <Button type="button" size="sm" variant="outline" data-testid="media-editor-reset" disabled={!hasPixelChanges(edit)} onClick={() => update({preset: 'original', selection: null, quarterTurns: 0, flipX: false, flipY: false, straighten: 0, filter: 'original', filterIntensity: 100, adjustments: {brightness: 0, contrast: 0, saturation: 0, warmth: 0}})}>{t('Reset')}</Button>
                  </div>
                </section>
                <section>
                  <h3 className="mb-2 font-semibold">{t('Filters')}</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {FILTER_PRESETS.map(filter => <button key={filter} type="button" data-testid={`media-editor-filter-${filter}`} aria-pressed={edit.filter === filter} className={`rounded-md border px-2 py-1 text-xs ${edit.filter === filter ? 'border-neutral-900 bg-neutral-100' : ''}`} onClick={() => update({filter})}>{t(FILTER_LABELS[filter]!)}</button>)}
                  </div>
                  {edit.filter !== 'original' && <label className="mt-2 block space-y-1"><span className="flex justify-between"><span>{t('Filter intensity')}</span><span className="text-neutral-500">{edit.filterIntensity}%</span></span><input type="range" min={0} max={100} value={edit.filterIntensity} data-testid="media-editor-filter-intensity" className="w-full" onChange={event => update({filterIntensity: Number(event.target.value)})} /></label>}
                </section>
                <section>
                  <h3 className="mb-2 font-semibold">{t('Adjust')}</h3>
                  <div className="space-y-2">
                    {ADJUSTMENTS.map(key => <label key={key} className="block space-y-1"><span className="flex justify-between"><span>{t(ADJUSTMENT_LABELS[key]!)}</span><span className="text-neutral-500">{edit.adjustments[key]}</span></span><input type="range" min={-100} max={100} value={edit.adjustments[key]} data-testid={`media-editor-adjust-${key}`} className="w-full" onChange={event => update({adjustments: {...edit.adjustments, [key]: Number(event.target.value)}})} /></label>)}
                  </div>
                </section>
              </TabsContent>

              <TabsContent value="alt" className="mt-0 space-y-2">
                <h3 className="font-semibold">{t('Add a description')}</h3>
                <p className="text-neutral-500">{t('Alt text helps people with visual impairments understand the image. The text will also appear in place of the image if it fails to load.')}</p>
                <textarea value={edit.altText} rows={5} maxLength={altLimit * 2} data-testid="media-editor-alt-text" placeholder={t('Add a description for people with visual impairments')} className="w-full rounded-md border p-2" onChange={event => update({altText: event.target.value})} />
                <p className="text-xs text-neutral-500" data-testid="media-editor-alt-counter">{Array.from(edit.altText).length} / {altLimit}</p>
                {aiEnabled && (video ? <p className="text-xs text-neutral-500">{t('Alt text can only be generated for images.')}</p> : <Button type="button" variant="outline" size="sm" disabled={generating} data-testid="media-editor-alt-generate" onClick={() => void generate()}>{generating ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}{t('Generate with AI')}</Button>)}
                {generateError && <p className="text-sm text-red-600" role="alert" data-testid="media-editor-alt-error">{generateError}</p>}
              </TabsContent>

              <TabsContent value="tags" className="mt-0 space-y-3">
                <h3 className="font-semibold">{t('Add User Tags')}</h3>
                <p className="text-neutral-500">{t('Click the image where the person appears, then type their Instagram username.')}</p>
                {!canTagMore(edit.userTags) && <p className="text-amber-700" data-testid="media-editor-tags-limit">{t('Instagram allows up to {max} tags per image.', {max: USER_TAGS_MAX})}</p>}
                <Button type="button" variant="outline" size="sm" data-testid="media-editor-tagging-toggle" disabled={!tagging && !canTagMore(edit.userTags)} onClick={() => (setTagging(!tagging), setPendingTag(null))}>{tagging ? t('Finish tagging') : t('Start tagging')}</Button>
                {pendingTag && (
                  <div className="space-y-2" data-testid="media-editor-tag-form">
                    {pendingTag.moving ? <p className="text-neutral-500">{t('Click the image to place @{username}.', {username: pendingTag.moving})}</p> : null}
                    <Input value={tagName} autoFocus placeholder={t('username')} aria-label={t('username')} aria-invalid={tagError || undefined} data-testid="media-editor-tag-input" onChange={event => (setTagName(event.target.value), setTagError(false))} onKeyDown={event => event.key === 'Enter' && (event.preventDefault(), commitTag())} />
                    {tagError && <p className="text-red-600" role="alert" data-testid="media-editor-tag-invalid">{t('Enter a valid Instagram username.')}</p>}
                    <div className="flex gap-2">
                      <Button type="button" size="sm" data-testid="media-editor-tag-save" onClick={commitTag}>{t('Save tag')}</Button>
                      <Button type="button" size="sm" variant="outline" data-testid="media-editor-tag-cancel" onClick={() => (setPendingTag(null), setTagName(''), setTagError(false))}>{t('Cancel')}</Button>
                    </div>
                  </div>
                )}
                <ul className="space-y-1" data-testid="media-editor-tag-list">
                  {edit.userTags.map(tag => (
                    <li key={tag.username} className="flex items-center justify-between gap-2 rounded-md bg-neutral-100 px-2 py-1">
                      <span>@{tag.username}</span>
                      <span className="flex gap-1">
                        <button type="button" className="text-xs underline" data-testid={`media-editor-tag-move-${tag.username}`} onClick={() => (setTagging(true), setTagName(tag.username), setPendingTag({x: tag.x, y: tag.y, moving: tag.username}))}>{t('Move')}</button>
                        <button type="button" aria-label={t('Remove @{username}', {username: tag.username})} data-testid={`media-editor-tag-remove-${tag.username}`} onClick={() => update({userTags: edit.userTags.filter(other => other.username !== tag.username)})}><X className="size-3.5" /></button>
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-neutral-500">{t('Instagram API limitations prevent searching for usernames and tagging private users.')}</p>
              </TabsContent>

              <TabsContent value="thumbnail" className="mt-0 space-y-3">
                <h3 className="font-semibold">{t('Choose a thumbnail')}</h3>
                {rules.some(rule => rule.supportsCustomVideoCover) && (
                  <div className="flex gap-2" role="radiogroup" aria-label={t('Choose a thumbnail')}>
                    {(['frame', 'image'] as const).map(source => <button key={source} type="button" role="radio" aria-checked={edit.coverSource === source} data-testid={`media-editor-cover-source-${source}`} className={`rounded-md border px-3 py-1 text-xs ${edit.coverSource === source ? 'border-neutral-900 bg-neutral-100' : ''}`} onClick={() => update({coverSource: source})}>{source === 'frame' ? t('Video frame') : t('Image')}</button>)}
                  </div>
                )}
                {edit.coverSource === 'frame' ? (
                  <label className="block space-y-1">
                    <span className="text-neutral-500">{t("Drag along the video's frames to pick the one shown as its cover.")}</span>
                    <input type="range" min={0} max={Math.max(1, Math.floor(duration * 1000))} step={100} value={offset} data-testid="media-editor-cover-offset" className="w-full" onChange={event => update({coverOffsetMs: clampCoverOffset(Number(event.target.value), duration || 1)})} />
                    <span className="text-xs text-neutral-500" data-testid="media-editor-cover-value">{t('{seconds} seconds', {seconds: formatCoverOffset(offset)})}</span>
                  </label>
                ) : (
                  <div className="space-y-2">
                    <p className="text-neutral-500">{coverPreset === 'original' ? t('Your video shows this image as its cover. Use an image the shape of your video so nothing gets cut off.') : t('Your video shows this image as its cover. Use a 9:16 image so nothing gets cut off.')}</p>
                    <label className="inline-flex cursor-pointer items-center rounded-md border px-3 py-1.5 text-xs hover:bg-neutral-50">
                      {cover ? t('Replace image') : t('Upload image')}
                      <input type="file" accept="image/jpeg,image/png,image/webp" hidden data-testid="media-editor-cover-file" onChange={async event => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (!file) return;
                        const next = newCoverImage(URL.createObjectURL(file), null, file, coverPreset);
                        const size = await probeImageSize(file);
                        update({coverImage: {...next, natural: size}, coverSource: 'image'});
                        setCoverCaptureFailed(!size);
                      }} />
                    </label>
                    {coverCaptureFailed && <p className="text-red-600" role="alert">{t("Couldn't capture this frame. Upload an image as the cover instead.")}</p>}
                    {cover && coverNeedsRender(cover) && <p className="text-xs text-neutral-500" data-testid="media-editor-cover-crop">{coverPreset}</p>}
                  </div>
                )}
              </TabsContent>
            </div>
          </div>
        </Tabs>
        {error && <p className="text-sm text-red-600" role="alert" data-testid="media-editor-error">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" data-testid="media-editor-cancel" disabled={applying} onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          <Button type="button" data-testid="media-editor-apply" disabled={applying || !changed} onClick={() => void apply()}>
            {applying && <Loader2 className="size-4 animate-spin" />}
            {changedCount > 1 ? t('Apply changes to {count} items', {count: changedCount}) : changedCount === 1 ? t('Apply changes to {count} item', {count: 1}) : t('Apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
