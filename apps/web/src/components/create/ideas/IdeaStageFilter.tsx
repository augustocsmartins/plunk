import type {IdeaStageDto} from '@plunk/types';
import {Button, Checkbox, Input, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {ChevronDown, Layers, Search} from 'lucide-react';
import {useMemo, useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {filterBySearch} from '../../../lib/search';

/**
 * The stage filter of the gallery (TryPost "Groups"): the stages and "Unassigned" as checkboxes, with a search that ignores accents and
 * matches every word in any order. The picks combine: the ideas of the chosen stages plus, when ticked, the ones without a stage.
 */
export function IdeaStageFilter({stages, selected, unassigned, onChange}: {stages: IdeaStageDto[]; selected: string[]; unassigned: boolean; onChange: (stageIds: string[], unassigned: boolean) => void}) {
  const {t} = useTranslation();
  const [search, setSearch] = useState('');
  const options = useMemo(() => filterBySearch(stages, search, stage => [stage.name]), [stages, search]);
  const showUnassigned = useMemo(() => filterBySearch([{name: t('Unassigned')}], search, row => [row.name]).length > 0, [search, t]);
  const count = selected.length + (unassigned ? 1 : 0);
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter(current => current !== id) : [...selected, id], unassigned);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" data-testid="ideas-stage-filter" aria-label={t('Groups')}>
          <Layers className="size-4" />
          <span className="hidden sm:inline">{t('Groups')}</span>
          {count > 0 && <span className="rounded-full bg-neutral-900 px-1.5 text-xs text-white" data-testid="ideas-stage-filter-count">{count}</span>}
          <ChevronDown className="size-4 text-neutral-400" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2">
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute start-2 top-2.5 size-4 text-neutral-400" />
          <Input value={search} onChange={event => setSearch(event.target.value)} placeholder={t('Search groups')} aria-label={t('Search groups')} data-testid="ideas-stage-filter-search" className="ps-8" />
        </div>
        <div className="max-h-64 overflow-y-auto" data-testid="ideas-stage-filter-options">
          {showUnassigned && (
            <label className="flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid="ideas-stage-filter-unassigned">
              <Checkbox checked={unassigned} onCheckedChange={() => onChange(selected, !unassigned)} aria-label={t('Unassigned')} />
              <span>{t('Unassigned')}</span>
            </label>
          )}
          {options.map(stage => (
            <label key={stage.id} className="flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid={`ideas-stage-filter-${stage.id}`}>
              <Checkbox checked={selected.includes(stage.id)} onCheckedChange={() => toggle(stage.id)} aria-label={stage.name} />
              <span className="truncate">{stage.name}</span>
            </label>
          ))}
          {options.length === 0 && !showUnassigned && <p className="px-2 py-3 text-sm text-neutral-500" data-testid="ideas-stage-filter-empty">{stages.length === 0 ? t('No groups yet') : t('No results')}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
