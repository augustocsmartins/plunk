import type {LabelDto} from '@plunk/types';
import {
  Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger as MenuTrigger, Skeleton, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@plunk/ui';
import {EllipsisVertical, LayoutGrid, Plus, Settings, Trash2, TrendingUp} from 'lucide-react';
import {useState} from 'react';

import {deleteLabel, useLabels} from '../../lib/hooks/useWorkspaceLibrary';
import {useDebouncedValue} from '../../lib/hooks/useDebouncedValue';
import {useTranslation} from '../../lib/i18n';
import {LabelForm} from './LabelForm';
import {IconAction, LoadMore, SettingsListRow} from './LibraryList';
import {LabelsEmptyIllustration, LibraryEmptyState, LibraryHeader} from './LibraryParts';

/** The query a label's "View posts" and "View insights" links carry: the Publish page reads `labels[]`. */
export const labelQuery = (label: Pick<LabelDto, 'id'>) => `labels[]=${encodeURIComponent(label.id)}`;

/**
 * The labels of the workspace (Settings, Labels tab): list with search and keyset paging, create and edit dialogs, a row menu, and a plain
 * confirmation to delete (TryPost `pages/labels/Index.vue`). Without any label the page is only the centered illustration and a create button.
 */
export function LabelsPage({workspaceId}: {workspaceId: string}) {
  const {t} = useTranslation();
  const [typed, setTyped] = useState('');
  const search = useDebouncedValue(typed);
  const {items, hasData, hasMore, isLoading, isLoadingMore, loadMore, mutate} = useLabels(workspaceId, search);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<LabelDto | null>(null);
  const [deleting, setDeleting] = useState<LabelDto | null>(null);

  const count = (n: number) => (n === 0 ? t('No posts') : n === 1 ? t('{count} post', {count: n}) : t('{count} posts', {count: n}));

  const dialogs = (
    <>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent data-testid="create-label-sheet" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Create Label')}</DialogTitle>
            <DialogDescription>{t('Give your label a name and pick a color')}</DialogDescription>
          </DialogHeader>
          <LabelForm workspaceId={workspaceId} mode="create" idPrefix="create-label" onCancel={() => setCreating(false)} onDone={() => {
            setCreating(false);
            void mutate();
          }} />
        </DialogContent>
      </Dialog>
      <Dialog open={editing !== null} onOpenChange={open => !open && setEditing(null)}>
        <DialogContent data-testid="edit-label-dialog" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Edit Label')}</DialogTitle>
            <DialogDescription>{t('Update the name and color for this label')}</DialogDescription>
          </DialogHeader>
          {editing && <LabelForm workspaceId={workspaceId} mode="edit" idPrefix="edit-label" label={editing} onCancel={() => setEditing(null)} onDone={() => {
            setEditing(null);
            void mutate();
          }} />}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={open => !open && setDeleting(null)}
        variant="destructive"
        title={t('Delete Label')}
        description={t('Are you sure you want to delete this label? This action cannot be undone.')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (deleting) await deleteLabel(workspaceId, deleting.id);
          await mutate();
        }}
      />
    </>
  );

  if (hasData === undefined) return <div data-testid="labels-loading"><Skeleton className="h-28 w-full" /></div>;

  if (!hasData) {
    return (
      <TooltipProvider>
        <LibraryEmptyState
          centered
          testId="labels-empty"
          illustration={<LabelsEmptyIllustration />}
          title={t('No labels yet')}
          description={t('Organize and filter your posts with labels.')}
          action={<Button data-testid="labels-empty-create" onClick={() => setCreating(true)}><Plus className="size-4" />{t('Create Label')}</Button>}
        />
        {dialogs}
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex flex-col gap-3">
        <LibraryHeader
          title={t('Labels')}
          description={t('Organize and filter your posts with labels.')}
          search={typed}
          onSearch={setTyped}
          searchPlaceholder={t('Search labels...')}
          createLabel={t('New Label')}
          createTestId="create-label-button"
          onCreate={() => setCreating(true)}
        />
        {items.length === 0 && !isLoading ? (
          <LibraryEmptyState testId="empty-state" illustration={<LabelsEmptyIllustration />} title={t('No labels match your search')} description={t('Try a different keyword or clear the search.')} />
        ) : (
          <>
            <ul id="labels-body" className="flex flex-col gap-2">
              {items.map(label => (
                <SettingsListRow
                  key={label.id}
                  testId={`label-row-${label.id}`}
                  media={<span className="block size-4 shrink-0 rounded-full" style={{backgroundColor: label.color}} aria-hidden="true" data-testid={`label-swatch-${label.id}`} />}
                  actions={
                    <>
                      <IconAction label={t('Settings')} testId={`label-settings-${label.id}`} tooltipTestId={`label-settings-tooltip-${label.id}`} onClick={() => setEditing(label)}>
                        <Settings className="size-4" />
                      </IconAction>
                      <DropdownMenu>
                        <IconMenuTrigger label={t('More actions')} testId={`label-menu-${label.id}`} tooltipTestId={`label-menu-tooltip-${label.id}`} />
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem asChild>
                            <a href={`/publish/queue?${labelQuery(label)}`} target="_blank" rel="noopener" data-testid={`label-view-posts-${label.id}`}>
                              <LayoutGrid className="size-4" />{t('View posts')}
                            </a>
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <a href={`/analytics?${labelQuery(label)}`} target="_blank" rel="noopener" data-testid={`label-view-insights-${label.id}`}>
                              <TrendingUp className="size-4" />{t('View insights')}
                            </a>
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem data-testid={`delete-label-${label.id}`} className="text-red-600 focus:text-red-600" onSelect={() => setDeleting(label)}>
                            <Trash2 className="size-4" />{t('Delete label')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  }
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <p className="min-w-0 truncate text-sm font-medium leading-tight text-neutral-900">{label.name}</p>
                    <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-neutral-100 px-2 text-xs font-medium tabular-nums text-neutral-500" data-testid={`label-posts-count-${label.id}`}>{count(label.postsCount)}</span>
                  </div>
                </SettingsListRow>
              ))}
            </ul>
            <LoadMore hasMore={hasMore} loading={isLoadingMore} onLoad={() => void loadMore()} />
          </>
        )}
      </div>
      {dialogs}
    </TooltipProvider>
  );
}


/** The "more actions" trigger: a button inside a tooltip trigger, so hovering says "More actions" and clicking still opens the menu. */
function IconMenuTrigger({label, testId, tooltipTestId}: {label: string; testId: string; tooltipTestId: string}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex">
          <MenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon" aria-label={label} data-testid={testId} className="shrink-0 text-neutral-500 data-[state=open]:bg-neutral-100">
              <EllipsisVertical className="size-4" />
            </Button>
          </MenuTrigger>
        </span>
      </TooltipTrigger>
      <TooltipContent data-testid={tooltipTestId}>{label}</TooltipContent>
    </Tooltip>
  );
}
