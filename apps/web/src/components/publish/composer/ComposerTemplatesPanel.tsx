import type {LibraryTemplateDto, PostTemplateDto, TemplatePickerDto} from '@plunk/types';
import {Button, ConfirmDialog, Input} from '@plunk/ui';
import {Search} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {toast} from 'sonner';

import {emptyReason, facetsOf, filterLibrary, nextScope, NO_FACET_FILTERS, TEMPLATE_SCOPES, type TemplateFacetFilters, type TemplateScope, templateId} from '../../../lib/composer/templatesPanel';
import {useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {TemplateCard} from '../templates/TemplateCard';
import {TemplateFilterPopover} from '../templates/TemplateFilterPopover';

const SCOPE_LABELS: Record<TemplateScope, string> = {discover: 'Discover', team: 'Team', personal: 'Personal'};
const SEARCH_DEBOUNCE_MS = 300;

/**
 * The composer's Templates side panel (TryPost `ComposerTemplatesPanel.vue`): Discover (the library, with filters), Team and Personal
 * as underline tabs, a search that reloads the picker after 300 ms (an older answer never replaces a newer one), a card that hands
 * its body to the composer, and delete with a plain confirmation. A failed load shows an inline error with a retry.
 * Create, edit and duplicate come with the Templates page (D10); the panel never touches the draft except through `onSelect`.
 */
export function ComposerTemplatesPanel({workspaceId, onSelect, fetchPicker}: {workspaceId: string; onSelect: (body: string) => void; fetchPicker?: (search: string) => Promise<TemplatePickerDto>}) {
  const {t, locale} = useTranslation();
  const [scope, setScope] = useState<TemplateScope>('discover');
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<TemplateFacetFilters>(NO_FACET_FILTERS);
  const [data, setData] = useState<TemplatePickerDto | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [deleting, setDeleting] = useState<PostTemplateDto | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const searchRef = useRef('');

  const load = useCallback(async () => {
    const id = ++latest.current;
    const term = searchRef.current.trim();
    try {
      const result = fetchPicker
        ? await fetchPicker(term)
        : (await network.fetch<{success: true; data: TemplatePickerDto}>('GET', `/workspaces/${workspaceId}/post-templates/picker?locale=${encodeURIComponent(locale)}${term ? `&search=${encodeURIComponent(term)}` : ''}`)).data;
      if (id !== latest.current) return;
      setData(result);
      setLoadFailed(false);
    } catch {
      if (id !== latest.current) return;
      setLoadFailed(true);
    }
  }, [workspaceId, locale, fetchPicker]);

  // Loads once on open and again 300 ms after the search stops changing.
  useEffect(() => {
    searchRef.current = search;
    const timer = setTimeout(() => void load(), search === '' && data === null ? 0 : SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const library = useMemo(() => filterLibrary(data?.library ?? [], filters), [data, filters]);
  const facets = useMemo(() => facetsOf(data?.library ?? []), [data]);
  const templates: Array<LibraryTemplateDto | PostTemplateDto> = scope === 'discover' ? library : (data?.[scope] ?? []);
  const hasMore = scope !== 'discover' && Boolean(data?.hasMore[scope]);

  const moveScope = (step: number) => {
    const next = nextScope(scope, step);
    setScope(next);
    requestAnimationFrame(() => document.getElementById(`composer-templates-tab-${next}`)?.focus());
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await network.fetch('DELETE', `/workspaces/${workspaceId}/post-templates/${deleting.id}`);
    } catch {
      toast.error(t('Something went wrong. Try again.'));
      return;
    }
    await load();
  };

  return (
    <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none" data-testid="composer-templates-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 pb-3">
        <h3 className="text-base font-medium leading-5">{t('Templates')}</h3>
      </div>
      <div className="flex shrink-0 gap-2 shadow-[inset_0_-1px_0_theme(colors.neutral.200)]" role="tablist" aria-label={t('Template scopes')}>
        {TEMPLATE_SCOPES.map(option => (
          <button
            key={option}
            type="button"
            role="tab"
            id={`composer-templates-tab-${option}`}
            aria-selected={scope === option}
            aria-controls="composer-templates-tabpanel"
            tabIndex={scope === option ? 0 : -1}
            className={`relative inline-flex h-10 items-center px-2 text-sm font-medium outline-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-primary focus-visible:outline-2 ${scope === option ? 'text-neutral-900 after:opacity-100' : 'text-neutral-500 after:opacity-0 hover:text-neutral-900'}`}
            data-testid={`composer-templates-tab-${option}`}
            onClick={() => setScope(option)}
            onKeyDown={event => {
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                event.preventDefault();
                moveScope(event.key === 'ArrowRight' ? 1 : -1);
              }
            }}
          >{t(SCOPE_LABELS[option])}</button>
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-2 py-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
          <Input type="search" value={search} onChange={event => setSearch(event.target.value)} className="h-8 bg-white ps-8 text-sm" placeholder={t('Search templates')} aria-label={t('Search')} data-testid="composer-templates-search" />
        </div>
        {scope === 'discover' && <TemplateFilterPopover facets={facets} value={filters} onChange={setFilters} testId="composer-templates-filter" />}
      </div>
      <div id="composer-templates-tabpanel" role="tabpanel" aria-labelledby={`composer-templates-tab-${scope}`} className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-6" data-testid="composer-templates-list">
        {templates.map(template => (
          <TemplateCard key={templateId(template)} template={template} testIdPrefix="composer-template" showVisibility onOpen={() => onSelect(template.body)} onDelete={() => setDeleting(template as PostTemplateDto)} />
        ))}
        {loadFailed ? (
          <div role="alert" className="space-y-3 py-6 text-center text-sm text-neutral-500" data-testid="composer-templates-error">
            <p>{t('Something went wrong. Try again.')}</p>
            <Button type="button" variant="outline" size="sm" data-testid="composer-templates-retry" onClick={() => void load()}>{t('Try again')}</Button>
          </div>
        ) : (
          data && templates.length === 0 && <p className="py-6 text-center text-sm text-neutral-500" data-testid="composer-templates-empty">{emptyReason(scope, search, library.length) === 'results' ? t('No templates match your search') : t('No templates here yet.')}</p>
        )}
        {hasMore && <p className="py-2 text-center text-xs text-neutral-500" data-testid="composer-templates-refine">{t('Showing the first results. Refine your search to see more.')}</p>}
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={open => !open && setDeleting(null)}
        variant="destructive"
        title={t('Delete this template?')}
        description={t('This permanently deletes the template. Posts already created from it are not affected.')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
