import type {AutosaveSnapshot} from '../../../lib/composer/autosave';
import type {ComposerAccount} from '../../../lib/composer/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@plunk/ui';

import {useTranslation} from '../../../lib/i18n';
import {ComposerAccountStack} from './ComposerAccountChip';

export type ResumePreview = {accounts: ComposerAccount[]; preview: string; mediaCount: number; saved: AutosaveSnapshot | null};

/** "Resume unfinished post?": offers the draft kept in this browser back, with its channels and first line (or media count). */
export function ResumeUnfinishedPostDialog({open, accounts, preview, mediaCount, onOpenChange, onDiscard, onResume}: {open: boolean; accounts: ComposerAccount[]; preview: string; mediaCount: number; onOpenChange: (open: boolean) => void; onDiscard: () => void; onResume: () => void}) {
  const {t} = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="composer-resume-dialog">
        <DialogHeader>
          <DialogTitle>{t('Resume unfinished post?')}</DialogTitle>
          <DialogDescription>{t("You have a post you didn't finish. Pick up where you left off?")}</DialogDescription>
        </DialogHeader>
        {(accounts.length > 0 || preview || mediaCount > 0) && (
          <div className="flex min-w-0 items-center gap-3 rounded-lg border p-3">
            {accounts.length > 0 && <ComposerAccountStack accounts={accounts} data-testid="composer-resume-accounts" />}
            {preview ? (
              <p className="min-w-0 truncate text-sm" data-testid="composer-resume-preview">{preview}</p>
            ) : (
              mediaCount > 0 && (
                <p className="min-w-0 truncate text-sm text-neutral-500" data-testid="composer-resume-preview">
                  {mediaCount === 1 ? t('{count} media file', {count: mediaCount}) : t('{count} media files', {count: mediaCount})}
                </p>
              )
            )}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" data-testid="composer-resume-discard" onClick={onDiscard}>{t('Discard')}</Button>
          <Button type="button" data-testid="composer-resume-confirm" onClick={onResume}>{t('Resume post')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
