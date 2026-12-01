import type {PostCardLabel} from '@plunk/types';
import {Tag} from 'lucide-react';
import {toast} from 'sonner';
import {useEffect, useMemo, useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {LabelBadge} from '../LabelBadge';
import {LabelFilterPopover} from '../LabelFilterPopover';
import {usePostActions} from './PostActionsContext';

const MAX_VISIBLE = 3;

/**
 * The labels of a card: up to three chips and "+N", and for whoever can edit posts a picker that saves as it changes (TryPost `PostCardLabels`).
 * A change the server refuses puts the card back and says so.
 */
export function PostCardLabels({postId, labels, testKey, className = ''}: {postId: string; labels: PostCardLabel[]; testKey: string; className?: string}) {
  const {t} = useTranslation();
  const actions = usePostActions();
  const [selected, setSelected] = useState<string[]>(() => labels.map(label => label.id));
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setSelected(labels.map(label => label.id)), [labels]);

  const assigned = useMemo(() => {
    const known = new Map([...labels, ...actions.labels].map(label => [label.id, label]));
    return selected.map(id => known.get(id)).filter((label): label is PostCardLabel => label !== undefined);
  }, [selected, labels, actions.labels]);
  const visible = assigned.slice(0, MAX_VISIBLE);
  const hidden = Math.max(0, assigned.length - MAX_VISIBLE);

  if (!actions.canCreatePost && assigned.length === 0) return null;

  const update = (ids: string[]) => {
    const previous = selected;
    setSelected(ids);
    void actions.setLabels(postId, ids).catch(() => {
      setSelected(previous);
      toast.error(t("Couldn't update labels. Try again."), {id: 'post-labels-error-toast'});
    });
  };

  const chips = (
    <>
      {visible.map(label => <LabelBadge key={label.id} label={label} data-testid={`post-label-chip-${testKey}-${label.id}`} />)}
      {hidden > 0 && <span className="text-xs text-neutral-500">+{hidden}</span>}
    </>
  );

  return (
    <div className={`flex min-w-0 ${className}`} data-testid={`post-labels-${testKey}`}>
      {actions.canCreatePost ? (
        <LabelFilterPopover
          workspaceId={actions.workspaceId}
          labels={actions.labels}
          selectedIds={selected}
          onSelectedIdsChange={update}
          testId={`post-labels-${testKey}`}
          showUntagged={false}
          align="start"
          renderTrigger={({open}) => (
            <button type="button" className="group flex min-w-0 flex-wrap items-center gap-1.5 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900" aria-label={t('Edit labels')} aria-expanded={open} data-testid={`post-labels-${testKey}-trigger`}>
              {chips}
              <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-md border border-neutral-200 text-neutral-500 group-hover:text-neutral-900 ${open ? 'bg-neutral-100 text-neutral-900' : ''}`} data-testid={`post-labels-${testKey}-edit`}>
                <Tag className="size-3.5" aria-hidden="true" />
              </span>
            </button>
          )}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">{chips}</div>
      )}
    </div>
  );
}
