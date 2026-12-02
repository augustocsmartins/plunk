import type {BoardGroup} from '@plunk/types';
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger, Sheet, SheetContent, SheetHeader, SheetTitle} from '@plunk/ui';
import {Check, ChevronDown, Columns3} from 'lucide-react';
import {useState} from 'react';

import {useMediaQuery} from '../../../lib/hooks/useMediaQuery';
import {useTranslation} from '../../../lib/i18n';

const GROUP_LABELS: Record<BoardGroup, string> = {status: 'Status', tag: 'Label', channel: 'Channel'};

/** What the board groups its columns by: a menu on a desktop and a bottom sheet on a phone (TryPost `BoardGroupMenu`). */
export function BoardGroupMenu({groups, value, onChange}: {groups: BoardGroup[]; value: BoardGroup; onChange: (group: BoardGroup) => void}) {
  const {t} = useTranslation();
  const belowSm = useMediaQuery('(max-width: 639px)');
  const [sheet, setSheet] = useState(false);
  if (belowSm) {
    return (
      <>
        <Button variant="ghost" className="shrink-0 gap-1.5 px-2" aria-label={t('Group by: {group}', {group: t(GROUP_LABELS[value])})} aria-haspopup="dialog" aria-expanded={sheet} data-testid="board-group-trigger" onClick={() => setSheet(true)}>
          <Columns3 className="size-4 text-neutral-500" />{t(GROUP_LABELS[value])}<ChevronDown className="size-4 text-neutral-500" />
        </Button>
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetContent className="inset-x-0 bottom-0 left-0 right-0 top-auto h-auto max-h-[80dvh] rounded-t-2xl border-l-0 border-t px-3 pb-6 data-[state=closed]:translate-x-0 sm:max-w-none" data-testid="board-group-sheet">
            <SheetHeader><SheetTitle className="sr-only">{t('Group by')}</SheetTitle></SheetHeader>
            <p className="px-2 pb-1.5 pt-1 text-xs text-neutral-500">{t('Group by')}</p>
            {groups.map(group => (
              <button key={group} type="button" className="flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-neutral-100" aria-current={group === value ? 'true' : undefined} data-testid={`board-group-option-${group}`} onClick={() => { setSheet(false); if (group !== value) onChange(group); }}>
                {t(GROUP_LABELS[group])}{group === value && <Check className="ms-auto size-4" />}
              </button>
            ))}
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="shrink-0 gap-1.5 px-2 data-[state=open]:bg-neutral-100" aria-label={t('Group by: {group}', {group: t(GROUP_LABELS[value])})} data-testid="board-group-trigger">
          <Columns3 className="size-4 text-neutral-500" />{t('Group by: {group}', {group: t(GROUP_LABELS[value])})}<ChevronDown className="size-4 text-neutral-500" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" data-testid="board-group-menu">
        <DropdownMenuRadioGroup value={value} onValueChange={next => next !== value && onChange(next as BoardGroup)}>
          {groups.map(group => <DropdownMenuRadioItem key={group} value={group} data-testid={`board-group-option-${group}`}>{t(GROUP_LABELS[group])}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
