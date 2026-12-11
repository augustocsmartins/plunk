import type {IdeaCardDto, IdeaStageDto} from '@plunk/types';
import {Checkbox, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger} from '@plunk/ui';
import {CheckSquare, Copy, ExternalLink, FolderInput, ImageIcon, Mail, MoreHorizontal, Send, Trash2} from 'lucide-react';
import Link from 'next/link';

import {useTranslation} from '../../../lib/i18n';
import {IdeaLinkedImage} from './IdeaLinkedImage';
import {LabelBadge} from '../../publish/LabelBadge';

export interface IdeaCardActions {
  open: (idea: IdeaCardDto) => void;
  select: (idea: IdeaCardDto) => void;
  moveToStage: (idea: IdeaCardDto, stageId: string | null) => void;
  duplicate: (idea: IdeaCardDto) => void;
  remove: (idea: IdeaCardDto) => void;
}

const coverUrl = (cover: IdeaCardDto['cover']): string | null => (cover && typeof cover.url === 'string' ? cover.url : null);

/**
 * An idea as a card of the board or the gallery (TryPost `IdeaCard.vue`): the cover, the title (or "Untitled idea"), the excerpt, the labels as
 * chips in their own color, where it went (the post or the e-mail campaign made from it), a select box and a menu (select, move to group,
 * duplicate, delete). The whole card opens the editor; the select box and the menu never do.
 */
export function IdeaCard({idea, stages, selected, selecting, draggable, actions, onDragStart, onDragEnd}: {
  idea: IdeaCardDto;
  stages: IdeaStageDto[];
  selected: boolean;
  selecting: boolean;
  draggable: boolean;
  actions: IdeaCardActions;
  onDragStart?: (event: React.DragEvent) => void;
  onDragEnd?: (event: React.DragEvent) => void;
}) {
  const {t} = useTranslation();
  const title = idea.title?.trim() || t('Untitled idea');
  const cover = coverUrl(idea.cover);
  return (
    <article
      data-testid={`idea-card-${idea.id}`}
      data-idea-id={idea.id}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`group/idea relative flex w-full cursor-pointer flex-col gap-2 overflow-hidden rounded-xl border bg-white p-3 text-start transition-colors hover:border-neutral-400 ${selected ? 'border-neutral-900 ring-1 ring-neutral-900' : ''}`}
      onClick={() => (selecting ? actions.select(idea) : actions.open(idea))}
    >
      {cover && <img src={cover} alt="" className="aspect-video w-full rounded-lg object-cover" data-testid={`idea-cover-${idea.id}`} />}
      {!cover && idea.mediaCount === 0 && idea.imageUrl && <IdeaLinkedImage ideaId={idea.id} url={idea.imageUrl} />}
      {!cover && idea.mediaCount > 0 && <span className="flex aspect-video w-full items-center justify-center rounded-lg bg-neutral-100 text-neutral-400"><ImageIcon className="size-6" /></span>}
      <div className="flex items-start justify-between gap-2">
        <h3 className="line-clamp-2 text-sm font-semibold leading-snug">
          <button type="button" className="text-start outline-none focus-visible:underline" data-testid={`idea-open-${idea.id}`} onClick={event => {
            event.stopPropagation();
            actions.open(idea);
          }}>{title}</button>
        </h3>
        <div className="relative z-10 flex shrink-0 items-center gap-1" onClick={event => event.stopPropagation()}>
          <Checkbox checked={selected} onCheckedChange={() => actions.select(idea)} aria-label={t('Select {title}', {title})} data-testid={`idea-select-${idea.id}`} className={selecting || selected ? '' : 'opacity-0 focus-visible:opacity-100 group-hover/idea:opacity-100'} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="rounded p-1 text-neutral-500 hover:bg-neutral-100" aria-label={t('Actions for {title}', {title})} data-testid={`idea-menu-${idea.id}`}><MoreHorizontal className="size-4" /></button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem data-testid={`idea-menu-select-${idea.id}`} onSelect={() => actions.select(idea)}><CheckSquare className="size-4" />{t('Select')}</DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-testid={`idea-menu-move-${idea.id}`}><FolderInput className="size-4" />{t('Move to group')}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem data-testid={`idea-move-${idea.id}-unassigned`} disabled={idea.ideaStageId === null} onSelect={() => actions.moveToStage(idea, null)}>{t('Unassigned')}</DropdownMenuItem>
                  {stages.map(stage => (
                    <DropdownMenuItem key={stage.id} data-testid={`idea-move-${idea.id}-${stage.id}`} disabled={idea.ideaStageId === stage.id} onSelect={() => actions.moveToStage(idea, stage.id)}>{stage.name}</DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem data-testid={`idea-menu-duplicate-${idea.id}`} onSelect={() => actions.duplicate(idea)}><Copy className="size-4" />{t('Duplicate')}</DropdownMenuItem>
              <DropdownMenuItem className="text-red-600 focus:text-red-600" data-testid={`idea-menu-delete-${idea.id}`} onSelect={() => actions.remove(idea)}><Trash2 className="size-4" />{t('Delete')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {idea.excerpt && <p className="line-clamp-4 whitespace-pre-line text-sm text-neutral-500" data-testid={`idea-excerpt-${idea.id}`}>{idea.excerpt}</p>}
      {idea.labels.length > 0 && (
        <div className="flex flex-wrap gap-1" data-testid={`idea-labels-${idea.id}`}>
          {idea.labels.map(label => <LabelBadge key={label.id} label={label} />)}
        </div>
      )}
      {(idea.postId || idea.emailCampaignId) && (
        <div className="flex flex-wrap gap-2 text-xs text-neutral-500" onClick={event => event.stopPropagation()}>
          {idea.postId && <Link href={`/publish/queue?post=${idea.postId}`} className="inline-flex items-center gap-1 underline-offset-2 hover:underline" data-testid={`idea-post-link-${idea.id}`}><Send className="size-3" />{t('Post created')}<ExternalLink className="size-3" /></Link>}
          {idea.emailCampaignId && <Link href={`/campaigns/${idea.emailCampaignId}`} className="inline-flex items-center gap-1 underline-offset-2 hover:underline" data-testid={`idea-campaign-link-${idea.id}`}><Mail className="size-3" />{t('Campaign created')}<ExternalLink className="size-3" /></Link>}
        </div>
      )}
    </article>
  );
}
