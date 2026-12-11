import {altTextMaxLength, IDEA_BODY_MAX, IDEA_MAX_MEDIA, validateIdeaInput} from '@plunk/shared';
import type {IdeaDto, IdeaLabelDto, IdeaStageDto} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Popover, PopoverContent, PopoverTrigger, Skeleton, Textarea} from '@plunk/ui';
import {ChevronDown, Layers, Loader2, Mail, Search, Send, Sparkles, Tag} from 'lucide-react';
import {useRouter} from 'next/router';
import {useEffect, useMemo, useRef, useState} from 'react';
import useSWR from 'swr';

import {replacementFor} from '../../../lib/composer/mediaEdits';
import type {EditorRules, EditorTab} from '../../../lib/composer/mediaEditor';
import type {MediaItem} from '../../../lib/composer/types';
import {useConfig} from '../../../lib/hooks/useConfig';
import {useTranslation} from '../../../lib/i18n';
import {createIdea, ideasBase, importIdeaImage, updateIdea} from '../../../lib/ideas/ideasApi';
import {mediaUploadLimitsFor} from '../../../lib/media/heic';
import {directUpload, type UploadedMedia} from '../../../lib/media/uploadClient';
import {useMediaUpload} from '../../../lib/media/useMediaUpload';
import {fieldErrors} from '../../../lib/ruleMessages';
import {filterBySearch} from '../../../lib/search';
import {openPostComposer} from '../../publish/composer/composerStore';
import {MediaEditorDialog} from '../../publish/composer/media/MediaEditorDialog';
import {MediaLightbox} from '../../publish/composer/media/MediaLightbox';
import {MediaSourceMenu} from '../../publish/composer/media/MediaSourceMenu';
import {MediaTray, type TrayUploader} from '../../publish/composer/media/MediaTray';
import {useMediaSourceActions} from '../../../lib/mediaSources/useMediaSourceActions';
import {useMediaSources} from '../../../lib/mediaSources/useMediaSources';
import {WritingAssistant} from '../../publish/composer/WritingAssistant';
import {IdeaLinkedImage} from './IdeaLinkedImage';
import {LabelBadge} from '../../publish/LabelBadge';
import {LabelFilterPopover} from '../../publish/LabelFilterPopover';

/** An idea has no channel, so the editor offers every crop and alt text and no network-only tool. */
const IDEA_MEDIA_RULES: EditorRules[] = [
  {cropPresets: ['1:1', '4:5', '16:9'], supportsImageAltText: true, supportsVideoAltText: false, supportsUserTags: false, supportsVideoCover: false, supportsCustomVideoCover: false, coverCropPreset: 'original', aspectRatioMin: null, aspectRatioMax: null},
];

const asItem = (uploaded: UploadedMedia): MediaItem => ({id: uploaded.id, url: uploaded.url, path: uploaded.path, type: uploaded.type, mime_type: uploaded.mime_type, original_filename: uploaded.original_filename, size: uploaded.size, upload_token: uploaded.upload_token, created_at: uploaded.created_at, meta: uploaded.meta as MediaItem['meta']});

function StagePicker({stages, value, onChange, disabled}: {stages: IdeaStageDto[]; value: string | null; onChange: (id: string | null) => void; disabled: boolean}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const current = stages.find(stage => stage.id === value) ?? null;
  const options = useMemo(() => filterBySearch(stages, search, stage => [stage.name]), [stages, search]);
  const pick = (id: string | null) => {
    onChange(id);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled} data-testid="idea-editor-stage" aria-label={t('Group')}>
          <Layers className="size-4" />
          <span className="max-w-32 truncate">{current?.name ?? t('Unassigned')}</span>
          <ChevronDown className="size-4 text-neutral-400" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-2">
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute start-2 top-2.5 size-4 text-neutral-400" />
          <Input value={search} onChange={event => setSearch(event.target.value)} placeholder={t('Search groups')} aria-label={t('Search groups')} data-testid="idea-editor-stage-search" className="ps-8" />
        </div>
        <div className="max-h-60 overflow-y-auto">
          {filterBySearch([{name: t('Unassigned')}], search, row => [row.name]).length > 0 && (
            <button type="button" className={`flex min-h-9 w-full items-center rounded-lg px-2 text-start text-sm hover:bg-neutral-100 ${value === null ? 'font-semibold' : ''}`} data-testid="idea-editor-stage-unassigned" onClick={() => pick(null)}>{t('Unassigned')}</button>
          )}
          {options.map(stage => (
            <button key={stage.id} type="button" className={`flex min-h-9 w-full items-center rounded-lg px-2 text-start text-sm hover:bg-neutral-100 ${value === stage.id ? 'font-semibold' : ''}`} data-testid={`idea-editor-stage-${stage.id}`} onClick={() => pick(stage.id)}>{stage.name}</button>
          ))}
          {options.length === 0 && stages.length > 0 && <p className="px-2 py-3 text-sm text-neutral-500">{t('No results')}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Create or edit an idea (TryPost `IdeaEditor.vue`): title, text, group, labels (up to two shown on the button, the rest counted) and up to ten media
 * that upload straight to storage. Saving waits for uploads and is blocked by a failed one until it is removed; a media error from the server lands on its tile.
 * "Create post" opens the composer with the idea (and links the post to it once saved), "Create e-mail campaign" opens the campaign form with it.
 * The AI assistant writes into the text without a channel; "Generate ideas" is offered when AI is on.
 */
export function IdeaEditor({workspaceId, ideaId, initial, stages, labels, aiEnabled, onClose, onSaved, onLabelCreated, onGenerate}: {
  workspaceId: string;
  ideaId: string | null;
  initial: {stageId: string | null; title: string; body: string};
  stages: IdeaStageDto[];
  labels: IdeaLabelDto[];
  aiEnabled: boolean;
  onClose: () => void;
  onSaved: (idea: IdeaDto) => void;
  onLabelCreated: (label: IdeaLabelDto) => void;
  onGenerate?: () => void;
}) {
  const {t, locale} = useTranslation();
  const router = useRouter();
  const {data: config} = useConfig();
  const limits = mediaUploadLimitsFor(config);
  const transformBaseUrl = config?.features?.storage?.mediaTransformBaseUrl ?? null;
  const {data: loaded, error: loadError} = useSWR<{success: true; data: IdeaDto}>(ideaId ? `${ideasBase(workspaceId)}/ideas/${encodeURIComponent(ideaId)}` : null, {revalidateOnFocus: false});
  const stored = loaded?.data ?? null;

  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const [stageId, setStageId] = useState<string | null>(initial.stageId);
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [created, setCreated] = useState<IdeaLabelDto[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [editor, setEditor] = useState<{index: number; tab: EditorTab} | null>(null);
  const [lightbox, setLightbox] = useState<number | null>(null);
  const filled = useRef(false);

  useEffect(() => {
    if (!stored || filled.current) return;
    filled.current = true;
    setTitle(stored.title ?? '');
    setBody(stored.body ?? '');
    setStageId(stored.ideaStageId);
    setLabelIds(stored.labelIds);
    setMedia(stored.media as unknown as MediaItem[]);
    setImageUrl(stored.imageUrl ?? null);
  }, [stored]);

  const itemsRef = useRef(media);
  itemsRef.current = media;
  const uploader = useMediaUpload({
    workspaceId,
    limits: () => limits,
    onReady: (uploaded, _key, replaces) => {
      const item = asItem(uploaded as unknown as UploadedMedia);
      const current = itemsRef.current;
      const target = replaces ? current.findIndex(candidate => candidate.id === replaces) : -1;
      const next = target >= 0 ? current.map((candidate, index) => (index === target ? replacementFor(candidate, item) : candidate)) : [...current, item];
      itemsRef.current = next;
      setMedia(next);
    },
  });
  const room = Math.max(0, IDEA_MAX_MEDIA - media.length - uploader.entries.filter(entry => entry.state === 'uploading').length);
  const tray: TrayUploader = {...uploader, add: files => uploader.add(files.slice(0, room))};
  const sources = useMediaSources(workspaceId);
  const {track, editItemInCanva} = useMediaSourceActions(workspaceId, uploader.queue);

  const allLabels = useMemo(() => [...labels, ...created.filter(label => !labels.some(known => known.id === label.id))], [labels, created]);
  const chosen = allLabels.filter(label => labelIds.includes(label.id));
  const waiting = uploader.busy || uploader.failed;
  const loading = ideaId !== null && !stored && !loadError;

  const form = () => ({title, body, idea_stage_id: stageId, media_ids: media.map(item => item.id), label_ids: labelIds, ...(ideaId && stored?.imageUrl && !imageUrl ? {image_url: null} : {})});

  const save = async (): Promise<IdeaDto | null> => {
    const checked = validateIdeaInput(form(), stored ? {title: stored.title, body: stored.body, mediaCount: stored.media.length} : undefined);
    if (!checked.ok) {
      setErrors(fieldErrors(checked.errors));
      return null;
    }
    setErrors({});
    setSaving(true);
    try {
      const payload = {title: checked.value.title ?? null, body: checked.value.body ?? null, idea_stage_id: stageId, media_ids: checked.value.media_ids ?? [], label_ids: labelIds, ...(checked.value.image_url === null ? {image_url: null} : {})};
      return ideaId ? await updateIdea(workspaceId, ideaId, payload) : await createIdea(workspaceId, payload);
    } catch (failure) {
      const list = (failure as {errors?: Array<{field: string; message: string}>}).errors;
      const next: Record<string, string> = {};
      for (const entry of list ?? []) next[entry.field] ??= entry.message;
      if (Object.keys(next).length === 0) next.title = failure instanceof Error ? failure.message : t('Something went wrong!');
      setErrors(next);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const createPost = async () => {
    const content = body.trim() || title.trim();
    // The idea keeps only the link of its image: it becomes a file now that it goes into a post. A failure never blocks the post.
    let attached = media;
    if (ideaId && imageUrl && media.length === 0) {
      setImporting(true);
      try {
        const uploaded = await importIdeaImage(workspaceId, ideaId);
        if (uploaded) attached = [asItem(uploaded as unknown as UploadedMedia)];
      } catch {
        // the post is created without the image; the person can add one
      } finally {
        setImporting(false);
      }
    }
    onClose();
    openPostComposer({draft: {content, media: attached, scheduled_at: null, label_ids: labelIds}, ideaId});
  };

  const createCampaign = async () => {
    const saved = await save();
    if (!saved) return;
    onSaved(saved);
    void router.push(`/campaigns/create?idea=${encodeURIComponent(saved.id)}`);
  };

  const mediaErrors = Object.fromEntries(Object.entries(errors).filter(([field]) => /^media_ids\.\d+$/.test(field)).map(([field, message]) => [Number(field.split('.')[1]), message]));
  const otherErrors = Object.entries(errors).filter(([field]) => !/^media_ids\.\d+$/.test(field) && field !== 'title');

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className={`max-h-[92dvh] gap-0 overflow-y-auto p-0 ${assistant ? 'sm:max-w-5xl' : 'sm:max-w-2xl'}`} data-testid="idea-editor" aria-describedby={undefined}>
        <div className={assistant ? 'grid gap-0 md:grid-cols-[1fr_20rem]' : ''}>
          <div className="space-y-4 p-6">
            <DialogHeader className="space-y-0">
              <DialogTitle>{ideaId ? t('Edit idea') : t('Create idea')}</DialogTitle>
              <DialogDescription className="sr-only">{t('Capture your content ideas here and turn them into posts when you are ready.')}</DialogDescription>
            </DialogHeader>
            {loading ? (
              <div className="space-y-3" data-testid="idea-editor-loading"><Skeleton className="h-10 w-full" /><Skeleton className="h-40 w-full" /></div>
            ) : loadError ? (
              <p className="text-sm text-red-600" role="alert" data-testid="idea-editor-load-error">{t('Idea not found.')}</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2" data-testid="idea-editor-meta">
                  <StagePicker stages={stages} value={stageId} onChange={setStageId} disabled={saving} />
                  <LabelFilterPopover
                    workspaceId={workspaceId}
                    labels={allLabels}
                    selectedIds={labelIds}
                    onSelectedIdsChange={setLabelIds}
                    showUntagged={false}
                    testId="idea-editor-label"
                    align="start"
                    onCreated={label => {
                      setCreated(current => [...current, label]);
                      setLabelIds(current => [...current, label.id]);
                      onLabelCreated(label);
                    }}
                    renderTrigger={() => (
                      <Button type="button" variant="outline" size="sm" disabled={saving} data-testid="idea-editor-labels" aria-label={t('Labels')}>
                        <Tag className="size-4" />
                        {chosen.length === 0 ? <span>{t('Labels')}</span> : (
                          <span className="flex items-center gap-1">
                            {chosen.slice(0, 2).map(label => <LabelBadge key={label.id} label={label} className="h-5" />)}
                            {chosen.length > 2 && <span className="text-xs text-neutral-500" data-testid="idea-editor-labels-more">+{chosen.length - 2}</span>}
                          </span>
                        )}
                        <ChevronDown className="size-4 text-neutral-400" />
                      </Button>
                    )}
                  />
                </div>
                <div className="space-y-1">
                  <Input value={title} maxLength={255} disabled={saving} onChange={event => setTitle(event.target.value)} placeholder={t('Give your idea a title')} aria-label={t('Give your idea a title')} data-testid="idea-editor-title" className="border-0 px-0 text-lg font-semibold shadow-none focus-visible:ring-0" />
                  {errors.title && <p className="text-sm text-red-600" role="alert" data-testid="idea-editor-error">{errors.title}</p>}
                </div>
                <Textarea value={body} rows={8} maxLength={IDEA_BODY_MAX} disabled={saving} onChange={event => setBody(event.target.value)} placeholder={t('It all starts with an idea…')} aria-label={t('It all starts with an idea…')} data-testid="idea-editor-body" className="border-0 px-0 shadow-none focus-visible:ring-0" />
                {errors.body && <p className="text-sm text-red-600" role="alert">{errors.body}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  {aiEnabled && (
                    <Button type="button" variant="ghost" size="sm" data-testid="idea-editor-assistant" aria-pressed={assistant} onClick={() => setAssistant(open => !open)}><Sparkles className="size-4" />{t('Use the AI assistant')}</Button>
                  )}
                  <MediaSourceMenu testIdPrefix="idea-editor" workspaceId={workspaceId} sources={sources} heic={limits.heic} disabled={saving || room === 0} disabledReason={t('The idea already has the most media it can hold.')} locale={locale} onUpload={() => document.querySelector<HTMLInputElement>('[data-testid="idea-editor-file-input"]')?.click()} onImportStarted={started => void track(started)} />
                  {aiEnabled && onGenerate && !ideaId && <Button type="button" variant="ghost" size="sm" data-testid="idea-editor-generate" onClick={onGenerate}>{t('Generate ideas')}</Button>}
                </div>
                {imageUrl && media.length === 0 && <IdeaLinkedImage ideaId={ideaId} url={imageUrl} disabled={saving} onRemove={() => setImageUrl(null)} />}
                <MediaTray
                  items={media}
                  onItems={next => {
                    itemsRef.current = next;
                    setMedia(next);
                  }}
                  uploader={tray}
                  limits={limits}
                  transformBaseUrl={transformBaseUrl}
                  disabled={saving}
                  testIdPrefix="idea-editor"
                  contentTypes={[]}
                  rules={IDEA_MEDIA_RULES}
                  itemErrors={mediaErrors}
                  itemsOnly={room === 0}
                  onEdit={(index, tab) => setEditor({index, tab})}
                  onOpen={setLightbox}
                  onEditInCanva={index => void editItemInCanva(media[index]!)}
                />
                {otherErrors.map(([field, message]) => <p key={field} className="text-sm text-red-600" role="alert" data-testid={`idea-editor-error-${field}`}>{message}</p>)}
              </>
            )}
            <DialogFooter className="flex-wrap gap-2 sm:justify-end sm:gap-2" data-testid="idea-editor-footer">
              <Button type="button" variant="outline" data-testid="idea-editor-cancel" onClick={onClose}>{t('Cancel')}</Button>
              <Button type="button" variant="outline" disabled={loading || saving || importing} data-testid="idea-editor-create-post" onClick={() => void createPost()}>{importing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}{t('Create post')}</Button>
              <Button type="button" variant="outline" disabled={loading || saving || waiting} data-testid="idea-editor-create-campaign" onClick={() => void createCampaign()}><Mail className="size-4" />{t('Create email campaign')}</Button>
              <Button type="button" disabled={loading || saving || waiting || Boolean(loadError)} data-testid="idea-editor-save" onClick={() => void save().then(saved => saved && onSaved(saved))}>{saving && <Loader2 className="size-4 animate-spin" />}{t('Save idea')}</Button>
            </DialogFooter>
          </div>
          {assistant && aiEnabled && (
            <aside className="border-t bg-neutral-50 p-4 md:border-s md:border-t-0" data-testid="idea-editor-assistant-panel">
              <WritingAssistant workspaceId={workspaceId} content={body} channel={null} onInsert={text => setBody(current => (current.trim() ? `${current.trimEnd()}\n\n${text}` : text))} onReplace={setBody} />
            </aside>
          )}
        </div>
        {editor && (
          <MediaEditorDialog
            open
            onOpenChange={open => !open && setEditor(null)}
            items={media}
            index={editor.index}
            tab={editor.tab}
            rules={IDEA_MEDIA_RULES}
            workspaceId={workspaceId}
            aiEnabled={aiEnabled}
            altLimit={Math.min(1000, altTextMaxLength('INSTAGRAM') ?? 1000)}
            upload={(file): Promise<UploadedMedia> => directUpload({workspaceId, file})}
            onApply={next => {
              itemsRef.current = next;
              setMedia(next);
            }}
          />
        )}
        <MediaLightbox items={media} startIndex={lightbox ?? 0} open={lightbox !== null} onOpenChange={open => !open && setLightbox(null)} />
      </DialogContent>
    </Dialog>
  );
}
