import {IDEA_STAGE_NAME_MAX} from '@plunk/shared';
import type {IdeaCardDto, IdeaStageDto} from '@plunk/types';
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input} from '@plunk/ui';
import {GripVertical, Loader2, MoreHorizontal, Pencil, Plus, Trash2} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {type Columns, gapIndex, UNASSIGNED} from '../../../lib/ideas/board';
import {useTranslation} from '../../../lib/i18n';
import {IdeaCard, type IdeaCardActions} from './IdeaCard';

export interface BoardHandlers {
  actions: IdeaCardActions;
  selectedIds: string[];
  canDrag: boolean;
  /** A card dropped on a gap of a column. */
  onDrop: (ideaId: string, key: string, index: number) => void;
  onLoadMore: (key: string) => void;
  onNewIdea: (stageId: string | null) => void;
  onCreateStage: (name: string) => Promise<void> | void;
  onRenameStage: (stage: IdeaStageDto, name: string) => Promise<void> | void;
  onDeleteStage: (stage: IdeaStageDto) => void;
  /** A stage handle dropped on another column: the dragged stage takes its place. */
  onReorderStages: (fromId: string, toId: string) => void;
}

interface ColumnModel {
  key: string;
  stage: IdeaStageDto | null;
  name: string;
  count: number;
  cards: IdeaCardDto[];
  hasMore: boolean;
  loading: boolean;
}

function LoadSentinel({onVisible}: {onVisible: () => void}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => entries.some(entry => entry.isIntersecting) && onVisible());
    observer.observe(node);
    return () => observer.disconnect();
  }, [onVisible]);
  return <div ref={ref} aria-hidden="true" className="h-px" />;
}

/** A name typed in place: Enter saves it, Escape or leaving it empty gives it up (TryPost "a new stage is created on enter and nothing is created on escape"). */
function NameInput({initial = '', placeholder, testId, onSubmit, onCancel}: {initial?: string; placeholder: string; testId: string; onSubmit: (name: string) => void; onCancel: () => void}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (save && name !== '' && name !== initial) onSubmit(name);
    else onCancel();
  };
  return (
    <Input
      autoFocus
      value={value}
      maxLength={IDEA_STAGE_NAME_MAX}
      placeholder={placeholder}
      aria-label={placeholder}
      data-testid={testId}
      className="h-8"
      onChange={event => setValue(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(false)}
    />
  );
}

/**
 * The kanban of the ideas (TryPost `IdeasBoard.vue`): "Unassigned" first, then a column per stage with its count, its cards and the infinite
 * scroll of its next page; cards drag between and within columns (the gap under the pointer shows a placeholder), stage handles drag to reorder
 * the stages, and a "New group" button turns into an empty column to type the name.
 */
export function IdeasBoard({stages, columns, counts, cursors, loading, handlers}: {
  stages: IdeaStageDto[];
  columns: Columns;
  counts: Record<string, number>;
  cursors: Record<string, string | null>;
  loading: Record<string, boolean>;
  handlers: BoardHandlers;
}) {
  const {t} = useTranslation();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<{key: string; index: number} | null>(null);
  const [stageDrag, setStageDrag] = useState<string | null>(null);
  const [stageOver, setStageOver] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const model: ColumnModel[] = [
    {key: UNASSIGNED, stage: null, name: t('Unassigned'), count: counts[UNASSIGNED] ?? 0, cards: columns[UNASSIGNED] ?? [], hasMore: Boolean(cursors[UNASSIGNED]), loading: loading[UNASSIGNED] === true},
    ...stages.map(stage => ({key: stage.id, stage, name: stage.name, count: counts[stage.id] ?? stage.ideasCount, cards: columns[stage.id] ?? [], hasMore: Boolean(cursors[stage.id]), loading: loading[stage.id] === true})),
  ];

  const endDrag = () => {
    setDragging(null);
    setOver(null);
    setStageDrag(null);
    setStageOver(null);
  };

  const dragOverColumn = (event: React.DragEvent<HTMLElement>, key: string) => {
    if (dragging === null) return;
    event.preventDefault();
    const list = event.currentTarget.querySelector('[data-column-cards]');
    const middles = Array.from(list?.querySelectorAll<HTMLElement>('[data-idea-id]') ?? [])
      .filter(node => node.dataset.ideaId !== dragging)
      .map(node => {
        const rect = node.getBoundingClientRect();
        return rect.top + rect.height / 2;
      });
    setOver({key, index: gapIndex(middles, event.clientY)});
  };

  return (
    <div className="flex items-start gap-4 overflow-x-auto pb-4" data-testid="ideas-board">
      {model.map(column => {
        const stageDragging = stageDrag !== null && stageDrag === column.stage?.id;
        const cards = column.cards.filter(card => card.id !== dragging);
        return (
          <section
            key={column.key}
            data-testid={`ideas-column-${column.key}`}
            aria-label={column.name}
            className={`flex w-72 shrink-0 flex-col gap-3 rounded-xl bg-neutral-50 p-3 ${stageOver === column.stage?.id && stageDrag !== null && !stageDragging ? 'ring-2 ring-neutral-900' : ''} ${stageDragging ? 'opacity-50' : ''}`}
            onDragOver={event => {
              if (stageDrag !== null && column.stage) {
                event.preventDefault();
                setStageOver(column.stage.id);
              } else dragOverColumn(event, column.key);
            }}
            onDrop={event => {
              event.preventDefault();
              if (stageDrag !== null && column.stage) handlers.onReorderStages(stageDrag, column.stage.id);
              else if (dragging !== null && over?.key === column.key) handlers.onDrop(dragging, column.key, over.index);
              endDrag();
            }}
          >
            <header className="flex items-center gap-1.5">
              {column.stage && (
                <button type="button" draggable data-testid={`ideas-stage-handle-${column.key}`} aria-label={t('Drag to reorder {stage}', {stage: column.name})} title={t('Drag to reorder {stage}', {stage: column.name})}
                  className="cursor-grab rounded p-0.5 text-neutral-400 hover:text-neutral-700" onDragStart={event => {
                    event.dataTransfer.effectAllowed = 'move';
                    setStageDrag(column.stage!.id);
                  }} onDragEnd={endDrag}>
                  <GripVertical className="size-4" />
                </button>
              )}
              {renaming === column.key && column.stage ? (
                <NameInput initial={column.name} placeholder={t('Group name')} testId={`ideas-stage-rename-${column.key}`} onSubmit={name => {
                  setRenaming(null);
                  void handlers.onRenameStage(column.stage!, name);
                }} onCancel={() => setRenaming(null)} />
              ) : (
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" data-testid={`ideas-column-title-${column.key}`}>{column.name}</h2>
              )}
              <span className="rounded-full bg-white px-2 text-xs text-neutral-500" data-testid={`ideas-column-count-${column.key}`}>{column.count}</span>
              <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={t('New idea')} data-testid={`ideas-column-add-${column.key}`} onClick={() => handlers.onNewIdea(column.stage?.id ?? null)}><Plus className="size-4" /></Button>
              {column.stage && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={t('More')} data-testid={`ideas-stage-menu-${column.key}`}><MoreHorizontal className="size-4" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" onCloseAutoFocus={event => event.preventDefault()}>
                    <DropdownMenuItem data-testid={`ideas-stage-rename-item-${column.key}`} onSelect={() => void window.setTimeout(() => setRenaming(column.key), 0)}><Pencil className="size-4" />{t('Rename')}</DropdownMenuItem>
                    <DropdownMenuItem className="text-red-600 focus:text-red-600" data-testid={`ideas-stage-delete-${column.key}`} title={t('Delete group and move ideas to "Unassigned"')} onSelect={() => handlers.onDeleteStage(column.stage!)}><Trash2 className="size-4" />{t('Delete')}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </header>
            {!handlers.canDrag && column.key === UNASSIGNED && <p className="text-xs text-neutral-500" data-testid="ideas-drag-disabled-hint">{t('Clear the label filter to reorder ideas.')}</p>}
            <div className="flex min-h-12 flex-col gap-2" data-column-cards>
              {cards.map((card, index) => (
                <div key={card.id} className="contents">
                  {over?.key === column.key && over.index === index && <div className="h-20 rounded-xl border-2 border-dashed border-neutral-300 bg-white/60" data-testid="ideas-drop-placeholder" />}
                  <IdeaCard
                    idea={card}
                    stages={stages}
                    selected={handlers.selectedIds.includes(card.id)}
                    selecting={handlers.selectedIds.length > 0}
                    draggable={handlers.canDrag}
                    actions={handlers.actions}
                    onDragStart={event => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', card.id);
                      setDragging(card.id);
                    }}
                    onDragEnd={endDrag}
                  />
                </div>
              ))}
              {over?.key === column.key && over.index >= cards.length && dragging !== null && <div className="h-20 rounded-xl border-2 border-dashed border-neutral-300 bg-white/60" data-testid="ideas-drop-placeholder" />}
              {column.hasMore && <LoadSentinel onVisible={() => handlers.onLoadMore(column.key)} />}
              {column.hasMore && (
                <Button type="button" variant="ghost" size="sm" disabled={column.loading} data-testid={`ideas-column-more-${column.key}`} onClick={() => handlers.onLoadMore(column.key)}>
                  {column.loading ? <Loader2 className="size-4 animate-spin" /> : t('Load more')}
                </Button>
              )}
            </div>
          </section>
        );
      })}
      {creating ? (
        <section className="flex w-72 shrink-0 flex-col gap-3 rounded-xl bg-neutral-50 p-3" data-testid="ideas-new-stage-column" aria-label={t('New group')}>
          <NameInput placeholder={t('Group name')} testId="ideas-new-stage-input" onSubmit={name => {
            setCreating(false);
            void handlers.onCreateStage(name);
          }} onCancel={() => setCreating(false)} />
        </section>
      ) : (
        <Button type="button" variant="outline" className="w-72 shrink-0 justify-start" data-testid="ideas-new-stage" onClick={() => setCreating(true)}><Plus className="size-4" />{t('New group')}</Button>
      )}
    </div>
  );
}
