import type {LibraryTemplateDto, PostTemplateDto} from '@plunk/types';
import {Badge, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@plunk/ui';
import {Copy, MoreHorizontal, Pencil, Trash2} from 'lucide-react';

import {isLibraryTemplate, templateId} from '../../../lib/composer/templatesPanel';
import {useTranslation} from '../../../lib/i18n';

/**
 * A template card (TryPost `TemplateCard.vue`, `compact` as the composer panel shows it): the whole card opens the template, its
 * title is the keyboard target, the visibility badge says who sees it and the menu holds what the template allows (a library
 * template has none; a team or own template can be edited, duplicated and deleted).
 */
export function TemplateCard({template, testIdPrefix, showVisibility = false, showAuthor = false, onOpen, onEdit, onDuplicate, onDelete}: {template: LibraryTemplateDto | PostTemplateDto; testIdPrefix: string; showVisibility?: boolean; showAuthor?: boolean; onOpen: () => void; onEdit?: () => void; onDuplicate?: () => void; onDelete?: () => void}) {
  const {t} = useTranslation();
  const id = templateId(template);
  const custom = !isLibraryTemplate(template);
  return (
    <article className="group/card relative flex w-full cursor-pointer flex-col gap-2 overflow-hidden rounded-xl border bg-white p-4 text-start transition-colors hover:border-neutral-400" data-testid={`${testIdPrefix}-${id}`} onClick={onOpen}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-3xl leading-none" aria-hidden="true">{template.emoji || '📝'}</span>
        <div className="relative z-10 flex items-center gap-1.5">
          {showVisibility && custom && <Badge variant="secondary" data-testid={`${testIdPrefix}-visibility-${id}`}>{template.visibility === 'team' ? t('My team') : t('Only me')}</Badge>}
          {custom && (onDelete || onEdit || onDuplicate) && template.canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="rounded p-1 text-neutral-500 hover:bg-neutral-100" aria-label={t('Actions for {title}', {title: template.title})} data-testid={`${testIdPrefix}-menu-${id}`} onClick={event => event.stopPropagation()}>
                  <MoreHorizontal className="size-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={event => event.stopPropagation()}>
                {onEdit && <DropdownMenuItem data-testid={`template-edit-${id}`} onSelect={onEdit}><Pencil className="size-4" />{t('Edit')}</DropdownMenuItem>}
                {onDuplicate && <DropdownMenuItem data-testid={`template-duplicate-${id}`} onSelect={onDuplicate}><Copy className="size-4" />{t('Duplicate')}</DropdownMenuItem>}
                {onDelete && <DropdownMenuItem className="text-red-600 focus:text-red-600" data-testid={`template-delete-${id}`} onSelect={onDelete}><Trash2 className="size-4" />{t('Delete')}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      <h3 className="text-[17px] font-semibold leading-snug">
        <button type="button" className="line-clamp-2 w-full cursor-pointer text-start outline-none focus-visible:underline" data-testid={`${testIdPrefix}-open-${id}`} onClick={event => {
          event.stopPropagation();
          onOpen();
        }}>{template.title}</button>
      </h3>
      {template.description && <p className="line-clamp-3 text-sm text-neutral-500">{template.description}</p>}
      {showAuthor && <p className="mt-auto text-xs text-neutral-400" data-testid={`${testIdPrefix}-author-${id}`}>{custom ? (template.author ? t('By {name}', {name: template.author}) : null) : t('By Plunk')}</p>}
    </article>
  );
}
