import type {PostCardLabel} from '@plunk/types';
import {Button, Checkbox, Input, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {ChevronDown, Plus, Search, Settings, Tag} from 'lucide-react';
import Link from 'next/link';
import {useMemo, useState} from 'react';

import {useTranslation} from '../../lib/i18n';
import {filterBySearch, matchesSearch} from '../../lib/search';
import {LabelBadge} from './LabelBadge';
import {LabelForm} from './LabelForm';

export const LABELS_SETTINGS_HREF = '/settings?tab=labels';

/**
 * The label filter of the Publish page, the calendar and the board (TryPost `LabelFilter` over `MultiSelectFilter`): a searchable list of the
 * workspace's labels as chips in their own color, an "Untagged" row, a footer to clear the selection and open the labels settings, and a small
 * form to create a label without leaving the page. The host owns the selection (`selectedIds`, `untagged`) and reloads its data on `onCreated`.
 * Deviation: below the `sm` breakpoint it stays a popover (TryPost opens a bottom sheet there).
 */
export function LabelFilterPopover({workspaceId, labels, selectedIds, onSelectedIdsChange, untagged = false, onUntaggedChange, testId = 'posts-label', showUntagged = true, align = 'end', onCreated, renderTrigger}: {
  workspaceId: string;
  labels: PostCardLabel[];
  selectedIds: string[];
  onSelectedIdsChange: (ids: string[]) => void;
  untagged?: boolean;
  onUntaggedChange?: (value: boolean) => void;
  testId?: string;
  showUntagged?: boolean;
  align?: 'start' | 'center' | 'end';
  onCreated?: (label: PostCardLabel) => void;
  /** Replaces the filter button (the composer shows the chosen labels as chips); it becomes the popover's trigger. */
  renderTrigger?: (state: {open: boolean}) => React.ReactNode;
}) {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);

  const visible = useMemo(() => filterBySearch(labels, search, label => [label.name]), [labels, search]);
  const selectedCount = selectedIds.length + (untagged ? 1 : 0);
  // The footer shows while there are labels, and also while a selection is left that none of them can undo: a deleted label still in the URL.
  const showsFooter = labels.length > 0 || untagged || selectedIds.length > 0;

  const toggle = (id: string) => onSelectedIdsChange(selectedIds.includes(id) ? selectedIds.filter(selected => selected !== id) : [...selectedIds, id]);
  const clear = () => {
    onSelectedIdsChange([]);
    onUntaggedChange?.(false);
  };
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setSearch('');
      setCreating(false);
    }
  };

  const form = (
    <div>
      <h3 className="mb-3 text-sm font-semibold">{t('Create Label')}</h3>
      <LabelForm workspaceId={workspaceId} mode="create" idPrefix={`${testId}-new`} compact onCancel={() => setCreating(false)} onDone={created => {
        setCreating(false);
        onCreated?.(created);
      }} />
    </div>
  );

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        {renderTrigger ? renderTrigger({open}) : <Button type="button" variant="ghost" role="combobox" aria-expanded={open} aria-label={t('Labels')} className="shrink-0 data-[state=open]:bg-neutral-100 max-sm:border max-sm:border-neutral-300" data-testid={`${testId}-filter`}>
          <Tag className="size-4 text-neutral-500" />
          <span className="max-sm:hidden">{t('Labels')}</span>
          {selectedCount > 0 && (
            <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-neutral-900 px-1 text-xs font-medium text-white" data-testid={`${testId}-count`}>{selectedCount}</span>
          )}
          <ChevronDown className="size-4 shrink-0 text-neutral-500" />
        </Button>}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80 max-w-[calc(100vw-2rem)] p-3">
        {creating ? form : (
          <>
            {labels.length > 0 && (
              <div className="mb-3 flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t('Labels')}</h3>
                <Button type="button" size="icon" variant="outline" className="size-7" aria-label={t('Create Label')} data-testid={`${testId}-create`} onClick={() => setCreating(true)}>
                  <Plus className="size-4" />
                </Button>
              </div>
            )}
            <div className="relative mb-2">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-400" />
              <Input type="search" value={search} placeholder={t('Search labels...')} aria-label={t('Search labels...')} className="pl-9" data-testid={`${testId}-search`} onChange={event => setSearch(event.target.value)} />
            </div>
            {showUntagged && labels.length > 0 && matchesSearch(search, [t('Untagged')]) && (
              <label className={`flex min-h-8 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm leading-5 hover:bg-neutral-100 ${untagged ? 'bg-neutral-100' : ''}`} data-testid={`${testId}-untagged`}>
                <Checkbox checked={untagged} data-testid={`${testId}-untagged-checkbox`} onCheckedChange={value => onUntaggedChange?.(value === true)} />
                <span className="flex min-w-0 flex-1 items-center gap-2.5 text-neutral-900">
                  <span className="size-2.5 shrink-0 rounded-full border border-dashed border-neutral-500" aria-hidden="true" />
                  <span className="truncate">{t('Untagged')}</span>
                </span>
              </label>
            )}
            <div className="max-h-72 overflow-y-auto" role="group" aria-label={t('Labels')}>
              {visible.length === 0 && (labels.length === 0 ? (
                <div className="flex flex-col items-center gap-3 px-2 pb-3 pt-4 text-center" data-testid={`${testId}-empty`}>
                  <span className="flex size-12 items-center justify-center rounded-full bg-neutral-100 text-neutral-600" aria-hidden="true"><Tag className="size-6" /></span>
                  <p className="text-sm font-medium text-neutral-900">{t('No labels found.')}</p>
                  <Button type="button" size="sm" data-testid={`${testId}-empty-create`} onClick={() => setCreating(true)}><Plus className="size-4" />{t('Create Label')}</Button>
                </div>
              ) : (
                <p className="px-2 py-6 text-center text-sm text-neutral-500">{t('No labels found.')}</p>
              ))}
              {visible.map(label => (
                <div key={label.id} className="flex min-h-8 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm leading-5 hover:bg-neutral-100" data-testid={`${testId}-option-${label.id}`} onClick={() => toggle(label.id)}>
                  <Checkbox checked={selectedIds.includes(label.id)} aria-label={label.name} data-testid={`${testId}-checkbox-${label.id}`} onClick={event => event.stopPropagation()} onCheckedChange={() => toggle(label.id)} />
                  <span className="min-w-0 flex-1"><LabelBadge label={label} data-testid={`${testId}-chip-${label.id}`} /></span>
                </div>
              ))}
            </div>
            {showsFooter && (
              <div className="-mx-3 mt-2 flex items-center justify-between border-t border-neutral-200 px-3 pt-2">
                <Button type="button" variant="ghost" size="sm" data-testid={`${testId}-clear`} onClick={clear}>{t('Clear all')}</Button>
                <Button asChild variant="ghost" size="icon" className="size-8">
                  <Link href={LABELS_SETTINGS_HREF} aria-label={t('Manage labels')} data-testid={`${testId}-settings`}><Settings className="size-4" aria-hidden="true" /></Link>
                </Button>
              </div>
            )}
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
