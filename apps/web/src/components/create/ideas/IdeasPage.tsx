import {IDEA_MAX_BATCH} from '@plunk/shared';
import type {IdeaCardDto, IdeaFiltersDto, IdeasPageDto, IdeaStageDto} from '@plunk/types';
import {Button, ConfirmDialog, EmptyState, Skeleton} from '@plunk/ui';
import {Columns3, LayoutGrid, Lightbulb, Loader2, Plus, Sparkles, X} from 'lucide-react';
import {useRouter} from 'next/router';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';

import {useTranslation} from '../../../lib/i18n';
import {type Columns, batches, dropCard, findCard, pruneSelection, reorderStageIds, serialQueue, UNASSIGNED} from '../../../lib/ideas/board';
import {
  createStage, deleteIdea, deleteIdeas, deleteStage, duplicateIdea, fetchColumn, fetchGalleryPage, type GeneratedIdea, moveIdea, pageKey, readFilters, renameStage, reorderStages, updateIdea,
} from '../../../lib/ideas/ideasApi';
import {LabelFilterPopover} from '../../publish/LabelFilterPopover';
import type {IdeaCardActions} from './IdeaCard';
import {IdeaCard} from './IdeaCard';
import {IdeaEditor} from './IdeaEditor';
import {IdeaGenerateDialog} from './IdeaGenerateDialog';
import {IdeaStageFilter} from './IdeaStageFilter';
import {IdeasBoard} from './IdeasBoard';

type Query = Record<string, string | string[] | undefined>;
const first = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

/** Puts the filters, the view and the open idea on the address (`?view=gallery&labels[]=…&idea=<id>`), so a reload or a link lands on the same screen. */
function addressQuery(current: Query, patch: {view?: 'board' | 'gallery'; filters?: IdeaFiltersDto; idea?: string | null; stage?: string | null}): Query {
  const next: Query = {...current};
  if (patch.view !== undefined) {
    if (patch.view === 'gallery') next.view = 'gallery';
    else delete next.view;
  }
  if (patch.filters) {
    for (const key of ['stages', 'stages[]', 'labels', 'labels[]', 'untagged', 'unassigned']) delete next[key];
    if (patch.filters.stages.length) next['stages[]'] = patch.filters.stages;
    if (patch.filters.labels.length) next['labels[]'] = patch.filters.labels;
    if (patch.filters.untagged) next.untagged = '1';
    if (patch.filters.unassigned) next.unassigned = '1';
  }
  if (patch.idea !== undefined) {
    if (patch.idea === null) delete next.idea;
    else next.idea = patch.idea;
  }
  if (patch.stage !== undefined) {
    if (patch.stage === null) delete next.stage;
    else next.stage = patch.stage;
  }
  return next;
}

/**
 * The Ideas tab of the Create area (TryPost `pages/create/Ideas.vue`): a board of stage columns or a gallery, filtered by label (and, in the gallery,
 * by stage), with the editor, the AI generator, the selection with bulk delete, and the drag between columns. The page is one `GET` per view and
 * filters; every column scrolls on its own keyset cursor, so a long column never loads whole.
 */
export function IdeasPage({workspaceId, aiEnabled}: {workspaceId: string; aiEnabled: boolean}) {
  const {t} = useTranslation();
  const router = useRouter();
  const query = router.query as Query;
  const view = first(query.view) === 'gallery' ? 'gallery' : 'board';
  const filters = useMemo(() => readFilters(query), [JSON.stringify([query['stages[]'], query.stages, query['labels[]'], query.labels, query.untagged, query.unassigned])]); // eslint-disable-line react-hooks/exhaustive-deps
  const ideaParam = first(query.idea);
  const stageParam = first(query.stage);
  const key = pageKey(workspaceId, view, filters);
  const {data, error, isLoading, mutate} = useSWR<{success: true; data: IdeasPageDto}>(workspaceId ? key : null, {keepPreviousData: true, revalidateOnFocus: false, revalidateOnReconnect: false});
  const page = data?.data;

  const [stages, setStages] = useState<IdeaStageDto[]>([]);
  const [columns, setColumns] = useState<Columns>({});
  const [cursors, setCursors] = useState<Record<string, string | null>>({});
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loadingColumn, setLoadingColumn] = useState<Record<string, boolean>>({});
  const [gallery, setGallery] = useState<IdeaCardDto[]>([]);
  const [galleryCursor, setGalleryCursor] = useState<string | null>(null);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<IdeaCardDto | null>(null);
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [confirmStage, setConfirmStage] = useState<IdeaStageDto | null>(null);
  const [generating, setGenerating] = useState(false);
  const [draft, setDraft] = useState<GeneratedIdea | null>(null);
  const [tick, setTick] = useState(0);
  const enqueue = useRef(serialQueue()).current;
  const latest = useRef({columns, counts});
  latest.current = {columns, counts};

  // A fresh page replaces what is on screen: the first page of every column, the counts, the stages.
  useEffect(() => {
    if (!page || page.view !== view) return;
    setStages(page.stages);
    setCounts({[UNASSIGNED]: page.unassignedCount, ...Object.fromEntries(page.stages.map(stage => [stage.id, stage.ideasCount]))});
    if (page.columns) {
      setColumns(Object.fromEntries(Object.entries(page.columns).map(([k, column]) => [k, column.data])));
      setCursors(Object.fromEntries(Object.entries(page.columns).map(([k, column]) => [k, column.nextCursor])));
    }
    if (page.ideas) {
      setGallery(page.ideas.data);
      setGalleryCursor(page.ideas.nextCursor);
    }
  }, [page, view, tick]);

  // A new filter or view starts from nothing selected.
  const filterKey = JSON.stringify([view, filters]);
  useEffect(() => setSelected([]), [filterKey]);
  useEffect(() => setSelected(current => pruneSelection(current, view === 'board' ? columns : {gallery})), [columns, gallery, view]);

  const setAddress = useCallback((patch: Parameters<typeof addressQuery>[1]) => void router.replace({pathname: router.pathname, query: addressQuery(router.query as Query, patch)}, undefined, {shallow: true}), [router]);
  /** Asks the server again and starts the board over from what it answers (a deep-equal answer would otherwise leave the optimistic drops in place). */
  const reload = useCallback(async () => {
    await mutate();
    setTick(value => value + 1);
  }, [mutate]);

  const labelFilterActive = filters.labels.length > 0 || filters.untagged;
  const labels = page?.labels ?? [];

  const failMove = () => {
    toast.error(t('Could not move this idea. Refresh and try again.'));
    void reload();
  };

  const onDrop = (ideaId: string, columnKey: string, index: number) => {
    const result = dropCard(latest.current.columns, ideaId, columnKey, index);
    if (!result) return;
    const from = findCard(latest.current.columns, ideaId);
    setColumns(result.columns);
    if (from && from.key !== columnKey) setCounts(current => ({...current, [from.key]: Math.max(0, (current[from.key] ?? 1) - 1), [columnKey]: (current[columnKey] ?? 0) + 1}));
    void enqueue(() => moveIdea(workspaceId, ideaId, result.request)).catch(failMove);
  };

  const loadMore = async (columnKey: string) => {
    const cursor = cursors[columnKey];
    if (!cursor || loadingColumn[columnKey]) return;
    setLoadingColumn(current => ({...current, [columnKey]: true}));
    try {
      const next = await fetchColumn(workspaceId, columnKey, filters, cursor);
      setColumns(current => {
        const known = new Set((current[columnKey] ?? []).map(card => card.id));
        return {...current, [columnKey]: [...(current[columnKey] ?? []), ...next.data.filter(card => !known.has(card.id))]};
      });
      setCursors(current => ({...current, [columnKey]: next.nextCursor}));
    } catch {
      toast.error(t('Something went wrong!'));
    } finally {
      setLoadingColumn(current => ({...current, [columnKey]: false}));
    }
  };

  const loadMoreGallery = async () => {
    if (!galleryCursor || galleryLoading) return;
    setGalleryLoading(true);
    try {
      const more = (await fetchGalleryPage(workspaceId, filters, galleryCursor)).ideas ?? {data: [], nextCursor: null};
      const known = new Set(gallery.map(card => card.id));
      setGallery(current => [...current, ...more.data.filter(card => !known.has(card.id))]);
      setGalleryCursor(more.nextCursor);
    } catch {
      toast.error(t('Something went wrong!'));
    } finally {
      setGalleryLoading(false);
    }
  };

  const fail = (error: unknown): void => void toast.error(error instanceof Error ? error.message : t('Something went wrong!'));

  const actions: IdeaCardActions = {
    open: idea => setAddress({idea: idea.id}),
    select: idea => setSelected(current => (current.includes(idea.id) ? current.filter(id => id !== idea.id) : [...current, idea.id])),
    moveToStage: (idea, stageId) => void updateIdea(workspaceId, idea.id, {idea_stage_id: stageId}).then(reload, fail),
    duplicate: idea => void duplicateIdea(workspaceId, idea.id).then(reload, fail),
    remove: idea => setConfirmDelete(idea),
  };

  const onReorderStages = (fromId: string, toId: string) => {
    const ids = reorderStageIds(stages, fromId, toId);
    if (!ids) return;
    const before = stages;
    setStages(ids.map(id => stages.find(stage => stage.id === id)!));
    void reorderStages(workspaceId, ids).catch(error => {
      setStages(before);
      toast.error(error instanceof Error ? error.message : t('The groups changed since you loaded the page. Refresh and try again.'));
      void reload();
    });
  };

  const bulkDelete = async () => {
    const ids = [...selected];
    try {
      for (const chunk of batches(ids, IDEA_MAX_BATCH)) await deleteIdeas(workspaceId, chunk);
      setSelected([]);
    } finally {
      await reload();
    }
  };

  const editorOpen = ideaParam !== null || draft !== null;
  const closeEditor = () => {
    setDraft(null);
    setAddress({idea: null, stage: null});
  };

  const board = view === 'board';
  const ideasShown = board ? Object.values(columns).reduce((sum, cards) => sum + cards.length, 0) : gallery.length;

  return (
    <div className="space-y-4" data-testid="ideas-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border p-0.5" role="group" aria-label={t('View')} data-testid="ideas-view-switch">
            <Button type="button" size="sm" variant={board ? 'secondary' : 'ghost'} aria-pressed={board} data-testid="ideas-view-board" onClick={() => setAddress({view: 'board'})}><Columns3 className="size-4" /><span className="hidden sm:inline">{t('Board')}</span></Button>
            <Button type="button" size="sm" variant={!board ? 'secondary' : 'ghost'} aria-pressed={!board} data-testid="ideas-view-gallery" onClick={() => setAddress({view: 'gallery'})}><LayoutGrid className="size-4" /><span className="hidden sm:inline">{t('Gallery')}</span></Button>
          </div>
          <LabelFilterPopover
            workspaceId={workspaceId}
            labels={labels}
            selectedIds={filters.labels}
            onSelectedIdsChange={ids => setAddress({filters: {...filters, labels: ids}})}
            untagged={filters.untagged}
            onUntaggedChange={value => setAddress({filters: {...filters, untagged: value}})}
            testId="ideas-label"
            align="start"
            onCreated={() => void reload()}
          />
          {!board && <IdeaStageFilter stages={stages} selected={filters.stages} unassigned={filters.unassigned} onChange={(ids, unassigned) => setAddress({filters: {...filters, stages: ids, unassigned}})} />}
        </div>
        <div className="flex items-center gap-2">
          {aiEnabled && <Button type="button" variant="outline" data-testid="ideas-generate" onClick={() => setGenerating(true)}><Sparkles className="size-4" />{t('Generate ideas')}</Button>}
          <Button type="button" data-testid="ideas-new" onClick={() => setAddress({idea: 'new', stage: null})}><Plus className="size-4" />{t('New idea')}</Button>
        </div>
      </div>

      {selected.length > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-lg border bg-neutral-50 px-3 py-2" role="toolbar" aria-label={t('Selection')} data-testid="ideas-selection-bar">
          <Button type="button" variant="ghost" size="sm" data-testid="ideas-clear-selection" onClick={() => setSelected([])}><X className="size-4" />{t('Clear selection')}</Button>
          <Button type="button" variant="destructive" size="sm" data-testid="ideas-delete-selected" onClick={() => setConfirmBulk(true)}>{selected.length === 1 ? t('Delete {count} idea', {count: selected.length}) : t('Delete {count} ideas', {count: selected.length})}</Button>
        </div>
      )}

      {error && !page ? (
        <EmptyState icon={Lightbulb} title={t('Something went wrong!')} />
      ) : !page && isLoading ? (
        <div className="flex gap-4" data-testid="ideas-loading"><Skeleton className="h-64 w-72" /><Skeleton className="h-64 w-72" /><Skeleton className="h-64 w-72" /></div>
      ) : board ? (
        <IdeasBoard
          stages={stages}
          columns={columns}
          counts={counts}
          cursors={cursors}
          loading={loadingColumn}
          handlers={{
            actions,
            selectedIds: selected,
            canDrag: !labelFilterActive,
            onDrop,
            onLoadMore: key => void loadMore(key),
            onNewIdea: stageId => setAddress({idea: 'new', stage: stageId}),
            onCreateStage: name => createStage(workspaceId, name).then(() => void reload(), fail),
            onRenameStage: (stage, name) => renameStage(workspaceId, stage.id, name).then(() => void reload(), fail),
            onDeleteStage: stage => setConfirmStage(stage),
            onReorderStages,
          }}
        />
      ) : page && !page.hasData ? (
        <EmptyState icon={Lightbulb} title={t('No ideas yet')} description={t('Capture your content ideas here and turn them into posts when you are ready.')} />
      ) : (
        <div data-testid="ideas-gallery">
          {gallery.length === 0 ? (
            <EmptyState icon={Lightbulb} title={t('No ideas match these filters')} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {gallery.map(idea => <IdeaCard key={idea.id} idea={idea} stages={stages} selected={selected.includes(idea.id)} selecting={selected.length > 0} draggable={false} actions={actions} />)}
            </div>
          )}
          {galleryCursor && (
            <div className="mt-4 flex justify-center">
              <Button type="button" variant="outline" disabled={galleryLoading} data-testid="ideas-gallery-more" onClick={() => void loadMoreGallery()}>{galleryLoading ? <Loader2 className="size-4 animate-spin" /> : t('Load more')}</Button>
            </div>
          )}
        </div>
      )}
      <span className="sr-only" data-testid="ideas-count">{ideasShown}</span>

      {editorOpen && (
        <IdeaEditor
          key={ideaParam ?? 'draft'}
          workspaceId={workspaceId}
          ideaId={ideaParam && ideaParam !== 'new' ? ideaParam : null}
          initial={{stageId: stageParam && stages.some(stage => stage.id === stageParam) ? stageParam : null, title: draft?.title ?? '', body: draft?.body ?? ''}}
          stages={stages}
          labels={labels}
          aiEnabled={aiEnabled}
          onClose={closeEditor}
          onSaved={() => {
            closeEditor();
            void reload();
          }}
          onLabelCreated={() => void reload()}
          onGenerate={aiEnabled ? () => setGenerating(true) : undefined}
        />
      )}

      {aiEnabled && (
        <IdeaGenerateDialog
          open={generating}
          workspaceId={workspaceId}
          onOpenChange={setGenerating}
          onUse={idea => {
            setGenerating(false);
            setDraft(idea);
            setAddress({idea: 'new', stage: null});
          }}
        />
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        onOpenChange={open => !open && setConfirmDelete(null)}
        variant="destructive"
        title={t('Delete idea?')}
        description={t('This idea will be permanently deleted.')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (confirmDelete) await deleteIdea(workspaceId, confirmDelete.id).catch(fail);
          setConfirmDelete(null);
          await reload();
        }}
      />
      <ConfirmDialog
        open={confirmBulk}
        onOpenChange={setConfirmBulk}
        variant="destructive"
        title={selected.length === 1 ? t('Delete {count} idea?', {count: selected.length}) : t('Delete {count} ideas?', {count: selected.length})}
        description={t('The selected ideas will be permanently deleted.')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          await bulkDelete().catch(fail);
          setConfirmBulk(false);
        }}
      />
      <ConfirmDialog
        open={confirmStage !== null}
        onOpenChange={open => !open && setConfirmStage(null)}
        variant="destructive"
        title={t('Delete group?')}
        description={t('Its ideas are not deleted. They move to "Unassigned".')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (confirmStage) await deleteStage(workspaceId, confirmStage.id).catch(fail);
          setConfirmStage(null);
          await reload();
        }}
      />
    </div>
  );
}
