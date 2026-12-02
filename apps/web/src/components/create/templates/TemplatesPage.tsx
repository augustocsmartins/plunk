import type {LibraryTemplateDto, PostTemplateDto, TemplatesPageDto, TemplateVisibility} from '@plunk/types';
import {Button, ConfirmDialog, EmptyState, Input, Skeleton} from '@plunk/ui';
import {LayoutTemplate, Loader2, Plus, Search} from 'lucide-react';
import {useRouter} from 'next/router';
import {useEffect, useMemo, useRef, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';

import {useDebouncedValue} from '../../../lib/hooks/useDebouncedValue';
import {useTranslation} from '../../../lib/i18n';
import {
  createTemplate, deleteTemplate, duplicateLibraryTemplate, duplicateTemplate, fetchTemplatesPage, NO_TEMPLATE_FILTERS, type TemplateFilters, type TemplateForm, templatesKey, updateTemplate, type TemplateView,
} from '../../../lib/templates/templatesApi';
import {TemplateFilterPopover} from '../../publish/templates/TemplateFilterPopover';
import {TemplateCard} from '../../publish/templates/TemplateCard';
import {openPostComposer} from '../../publish/composer/composerStore';
import {DuplicateTemplateDialog, TemplateDetailDialog, TemplateEditorDialog} from './TemplateDialogs';

type Query = Record<string, string | string[] | undefined>;

const VIEWS: TemplateView[] = ['discover', 'team', 'personal'];
const TYPE_TITLES: Record<string, string> = {tip: 'Tip', case_study: 'Case study', story: 'Story', how_to: 'How-to', question: 'Question', opinion: 'Opinion', list: 'List', behind_the_scenes: 'Behind the scenes'};
const SCOPE_LABELS: Record<TemplateView, string> = {discover: 'Discover', team: 'Team', personal: 'Personal'};

const list = (value: string | string[] | undefined): string[] => (Array.isArray(value) ? value : value ? [value] : []);

function readQuery(query: Query): {view: TemplateView; filters: TemplateFilters} {
  const view = VIEWS.find(candidate => candidate === query.view) ?? 'discover';
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? (value[0] ?? '') : (value ?? ''));
  return {view, filters: {search: one(query.search), types: list(query['types[]'] ?? query.types), audiences: list(query['audiences[]'] ?? query.audiences), formats: list(query['formats[]'] ?? query.formats), goals: list(query['goals[]'] ?? query.goals)}};
}

function addressOf(view: TemplateView, filters: TemplateFilters): Query {
  const query: Query = {};
  if (view !== 'discover') query.view = view;
  if (filters.search.trim()) query.search = filters.search.trim();
  for (const key of ['types', 'audiences', 'formats', 'goals'] as const) if (filters[key].length) query[`${key}[]`] = filters[key];
  return query;
}

const isFiltered = (filters: TemplateFilters): boolean => filters.search.trim() !== '' || filters.types.length + filters.audiences.length + filters.formats.length + filters.goals.length > 0;

/**
 * The Templates tab of the Create area (TryPost `pages/create/Templates.vue`): Discover (the featured band and a row per type, or the filtered results of
 * the library), Team and Personal (the workspace's templates, newest first, a keyset page that scrolls). A card opens its detail in place; new, edit,
 * duplicate and delete work from the page. The scope, search and filters are on the address; writes show no success toast, the list is the answer.
 */
export function TemplatesPage({workspaceId}: {workspaceId: string}) {
  const {t, locale} = useTranslation();
  const router = useRouter();
  const {view, filters} = useMemo(() => readQuery(router.query as Query), [router.query]); // eslint-disable-line react-hooks/exhaustive-deps
  const [typed, setTyped] = useState(filters.search);
  const search = useDebouncedValue(typed);
  const typedRef = useRef(typed);
  typedRef.current = typed;
  const {data, mutate, isLoading} = useSWR<{success: true; data: TemplatesPageDto}>(templatesKey(workspaceId, view, filters), {keepPreviousData: true, revalidateOnFocus: false});
  const page = data?.data;
  const [more, setMore] = useState<PostTemplateDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [opened, setOpened] = useState<LibraryTemplateDto | PostTemplateDto | null>(null);
  const [editing, setEditing] = useState<PostTemplateDto | 'new' | null>(null);
  const [duplicating, setDuplicating] = useState<LibraryTemplateDto | PostTemplateDto | null>(null);
  const [deleting, setDeleting] = useState<PostTemplateDto | null>(null);
  const counts = useRef<TemplatesPageDto['counts']>(undefined);
  if (page?.counts) counts.current = page.counts;

  const go = (nextView: TemplateView, nextFilters: TemplateFilters) => void router.replace({pathname: router.pathname, query: addressOf(nextView, nextFilters)}, undefined, {shallow: true});

  // The typed search reaches the address after a pause; a change to the address from elsewhere (back, a link) rewrites the box.
  useEffect(() => {
    if (search !== filters.search && typedRef.current === search) go(view, {...filters, search});
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (filters.search !== typedRef.current) setTyped(filters.search);
  }, [filters.search]);
  useEffect(() => {
    setMore([]);
    setCursor(page?.templates?.nextCursor ?? null);
  }, [page]);

  const rows = useMemo(() => {
    const first = page?.templates?.data ?? [];
    const known = new Set(first.map(row => row.id));
    return [...first, ...more.filter(row => !known.has(row.id))];
  }, [page, more]);

  const loadMore = async () => {
    if (!cursor || loadingMore || view === 'discover') return;
    setLoadingMore(true);
    try {
      const next = await fetchTemplatesPage(workspaceId, view, filters, cursor);
      setMore(current => [...current, ...(next.templates?.data ?? [])]);
      setCursor(next.templates?.nextCursor ?? null);
    } catch {
      toast.error(t('Something went wrong. Try again.'));
    } finally {
      setLoadingMore(false);
    }
  };

  const useTemplate = (body: string) => {
    setOpened(null);
    openPostComposer({draft: {content: body, media: [], scheduled_at: null, label_ids: []}});
  };

  const arrive = (visibility: TemplateVisibility) => {
    setEditing(null);
    setDuplicating(null);
    setOpened(null);
    if (visibility !== view) go(visibility, NO_TEMPLATE_FILTERS);
    else void mutate();
  };

  const empty = (kind: 'team' | 'personal' | 'results') => (
    <EmptyState
      icon={LayoutTemplate}
      title={kind === 'results' ? t('No templates match your search') : kind === 'team' ? t('Share what works with your team') : t('Keep your go-to formats handy')}
      description={kind === 'results' ? undefined : kind === 'team' ? t('Team templates are visible to everyone in this workspace. Save a format once and everyone can start from it.') : t('Personal templates are only visible to you. Save the posts you write again and again.')}
    />
  );

  const library = page?.library;
  const grid = (items: Array<LibraryTemplateDto | PostTemplateDto>, prefix: string) => (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" data-testid={`${prefix}-grid`}>
      {items.map(template => (
        <TemplateCard
          key={'key' in template ? template.key : template.id}
          template={template}
          testIdPrefix={prefix}
          showVisibility={prefix !== 'library-card' && view === 'discover'}
          showAuthor
          onOpen={() => setOpened(template)}
          onEdit={'key' in template ? undefined : () => setEditing(template)}
          onDuplicate={'key' in template ? undefined : () => setDuplicating(template)}
          onDelete={'key' in template ? undefined : () => setDeleting(template)}
        />
      ))}
    </div>
  );

  return (
    <div className="space-y-6" data-testid="templates-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={t('Template scopes')} data-testid="templates-scopes">
          {VIEWS.map(scope => (
            <button key={scope} type="button" role="tab" aria-selected={view === scope} data-testid={`templates-scope-${scope}`}
              className={`rounded-full px-3 py-1.5 text-sm font-medium ${view === scope ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100'}`}
              onClick={() => view !== scope && go(scope, {...NO_TEMPLATE_FILTERS, search: view === 'discover' || scope === 'discover' ? '' : filters.search})}>
              {t(SCOPE_LABELS[scope])}
              {counts.current && <span className="ms-1.5 text-xs opacity-70" data-testid={`templates-count-${scope}`}>{counts.current[scope]}</span>}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute start-2 top-2.5 size-4 text-neutral-400" />
            <Input value={typed} onChange={event => setTyped(event.target.value)} placeholder={t('Search templates')} aria-label={t('Search')} data-testid="templates-search" className="w-52 ps-8" />
          </div>
          {view === 'discover' && page && (
            <TemplateFilterPopover
              testId="templates-filter"
              facets={{types: page.facets?.types ?? [], audiences: page.facets?.audiences ?? [], formats: page.facets?.formats ?? [], goals: page.facets?.goals ?? []}}
              value={{types: filters.types, audiences: filters.audiences, formats: filters.formats, goals: filters.goals}}
              onChange={next => go(view, {...filters, ...next})}
            />
          )}
          <Button type="button" data-testid="templates-new" onClick={() => setEditing('new')}><Plus className="size-4" />{t('New template')}</Button>
        </div>
      </div>

      {!page && isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="templates-loading"><Skeleton className="h-32" /><Skeleton className="h-32" /><Skeleton className="h-32" /></div>
      ) : view === 'discover' && library && 'results' in library ? (
        library.results.length === 0 ? empty('results') : grid(library.results, 'library-card')
      ) : view === 'discover' && library && 'featured' in library ? (
        <div className="space-y-8">
          <section data-testid="templates-featured" aria-labelledby="templates-featured-title">
            <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">{t('Featured templates')}</p>
            <h2 id="templates-featured-title" className="text-xl font-semibold">{t('Our top picks')}</h2>
            <p className="mb-3 text-sm text-neutral-500">{t('Start with the formats that work for most accounts.')}</p>
            {grid(library.featured, 'library-featured')}
          </section>
          {library.rows.map(row => (
            <section key={row.type} data-testid={`templates-row-${row.type}`} aria-label={t(TYPE_TITLES[row.type] ?? row.type)}>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-base font-semibold">{t(TYPE_TITLES[row.type] ?? row.type)}</h3>
                {row.total > row.templates.length && <Button type="button" variant="ghost" size="sm" data-testid={`templates-see-all-${row.type}`} onClick={() => go('discover', {...NO_TEMPLATE_FILTERS, types: [row.type]})}>{t('See all')}</Button>}
              </div>
              {grid(row.templates, 'library-row')}
            </section>
          ))}
        </div>
      ) : view !== 'discover' && page ? (
        rows.length === 0 ? empty(isFiltered(filters) ? 'results' : view) : (
          <>
            {grid(rows, `template-${view}`)}
            {cursor && <div className="flex justify-center"><Button type="button" variant="outline" disabled={loadingMore} data-testid="templates-more" onClick={() => void loadMore()}>{loadingMore ? <Loader2 className="size-4 animate-spin" /> : t('Load more')}</Button></div>}
          </>
        )
      ) : null}

      {opened && (
        <TemplateDetailDialog
          template={opened}
          onClose={() => setOpened(null)}
          onUse={useTemplate}
          onDuplicate={() => setDuplicating(opened)}
          onEdit={'key' in opened || !opened.canEdit ? undefined : () => {
            setEditing(opened);
            setOpened(null);
          }}
        />
      )}
      {editing && (
        <TemplateEditorDialog
          template={editing === 'new' ? null : editing}
          defaultVisibility={view === 'team' ? 'team' : 'personal'}
          onClose={() => setEditing(null)}
          onSave={async (form: TemplateForm) => {
            const saved = editing === 'new' ? await createTemplate(workspaceId, form) : await updateTemplate(workspaceId, editing.id, form);
            arrive(saved.visibility);
          }}
        />
      )}
      {duplicating && (
        <DuplicateTemplateDialog
          title={duplicating.title}
          onClose={() => setDuplicating(null)}
          onConfirm={async visibility => {
            const copy = 'key' in duplicating ? await duplicateLibraryTemplate(workspaceId, duplicating.key, visibility, locale) : await duplicateTemplate(workspaceId, duplicating.id, visibility, locale);
            arrive(copy.visibility);
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={open => !open && setDeleting(null)}
        variant="destructive"
        title={t('Delete this template?')}
        description={t('This permanently deletes the template. Posts already created from it are not affected.')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (deleting) await deleteTemplate(workspaceId, deleting.id).catch(error => toast.error(error instanceof Error ? error.message : t('Something went wrong. Try again.')));
          setDeleting(null);
          await mutate();
        }}
      />
    </div>
  );
}
