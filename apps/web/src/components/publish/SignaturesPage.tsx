import type {SignatureDto} from '@plunk/types';
import {Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Skeleton, TooltipProvider} from '@plunk/ui';
import {PenLine, Plus, Settings, Trash2} from 'lucide-react';
import {useState} from 'react';

import {useDebouncedValue} from '../../lib/hooks/useDebouncedValue';
import {deleteSignature, useSignatures} from '../../lib/hooks/useWorkspaceLibrary';
import {useTranslation} from '../../lib/i18n';
import {IconAction, LoadMore, SettingsListRow} from './LibraryList';
import {LibraryEmptyState, LibraryHeader, SignaturesEmptyIllustration} from './LibraryParts';
import {SignatureForm} from './SignatureForm';

/**
 * The signatures of the workspace (Settings, Signatures tab): reusable text the composer appends to a post (TryPost `pages/signatures/Index.vue`).
 * A row opens its edit dialog and its delete confirmation only from its cog and trash buttons.
 */
export function SignaturesPage({workspaceId}: {workspaceId: string}) {
  const {t} = useTranslation();
  const [typed, setTyped] = useState('');
  const search = useDebouncedValue(typed);
  const {items, hasData, hasMore, isLoading, isLoadingMore, loadMore, mutate} = useSignatures(workspaceId, search);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<SignatureDto | null>(null);
  const [deleting, setDeleting] = useState<SignatureDto | null>(null);

  const dialogs = (
    <>
      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent data-testid="create-signature-sheet" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Create signature')}</DialogTitle>
            <DialogDescription>{t('Save text you add to posts often, like hashtags, links or a sign-off.')}</DialogDescription>
          </DialogHeader>
          <SignatureForm workspaceId={workspaceId} mode="create" idPrefix="create-signature" onCancel={() => setCreating(false)} onDone={() => {
            setCreating(false);
            void mutate();
          }} />
        </DialogContent>
      </Dialog>
      <Dialog open={editing !== null} onOpenChange={open => !open && setEditing(null)}>
        <DialogContent data-testid="edit-signature-sheet" className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Edit signature')}</DialogTitle>
            <DialogDescription>{t('Change the name or the text this signature adds to your posts.')}</DialogDescription>
          </DialogHeader>
          {editing && <SignatureForm workspaceId={workspaceId} mode="edit" idPrefix="edit-signature" signature={editing} onCancel={() => setEditing(null)} onDone={() => {
            setEditing(null);
            void mutate();
          }} />}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={open => !open && setDeleting(null)}
        variant="destructive"
        title={t('Delete signature')}
        description={t('Are you sure you want to delete this signature? This action cannot be undone.')}
        confirmText={t('Delete')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (deleting) await deleteSignature(workspaceId, deleting.id);
          await mutate();
        }}
      />
    </>
  );

  if (hasData === undefined) return <div data-testid="signatures-loading"><Skeleton className="h-28 w-full" /></div>;

  if (!hasData) {
    return (
      <TooltipProvider>
        <LibraryEmptyState
          centered
          testId="signatures-empty"
          illustration={<SignaturesEmptyIllustration />}
          title={t('No signatures yet')}
          description={t('Create signatures to quickly append hashtags, links, or any reusable text to your posts')}
          action={<Button data-testid="signatures-empty-create" onClick={() => setCreating(true)}><Plus className="size-4" />{t('Create signature')}</Button>}
        />
        {dialogs}
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex flex-col gap-3">
        <LibraryHeader
          title={t('Signatures')}
          description={t('Reusable text to append to your posts.')}
          search={typed}
          onSearch={setTyped}
          searchPlaceholder={t('Search signatures...')}
          createLabel={t('New signature')}
          createTestId="create-signature-button"
          onCreate={() => setCreating(true)}
        />
        {items.length === 0 && !isLoading ? (
          <LibraryEmptyState testId="empty-state" illustration={<SignaturesEmptyIllustration />} title={t('No signatures match your search')} description={t('Try a different keyword or clear the search.')} />
        ) : (
          <>
            <ul id="signatures-body" className="flex flex-col gap-2">
              {items.map(signature => (
                <SettingsListRow
                  key={signature.id}
                  testId={`signature-row-${signature.id}`}
                  media={<span className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-neutral-700"><PenLine className="size-5" /></span>}
                  actions={
                    <>
                      <IconAction label={t('Settings')} testId={`signature-settings-${signature.id}`} tooltipTestId={`signature-settings-tooltip-${signature.id}`} onClick={() => setEditing(signature)}>
                        <Settings className="size-4" />
                      </IconAction>
                      <IconAction destructive label={t('Delete')} testId={`signature-delete-${signature.id}`} tooltipTestId={`signature-delete-tooltip-${signature.id}`} onClick={() => setDeleting(signature)}>
                        <Trash2 className="size-4" />
                      </IconAction>
                    </>
                  }
                >
                  <p className="truncate text-sm font-medium leading-tight text-neutral-900">{signature.name}</p>
                  <p className="truncate text-sm text-neutral-500" title={signature.content} data-testid={`signature-preview-${signature.id}`}>{signature.content}</p>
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
