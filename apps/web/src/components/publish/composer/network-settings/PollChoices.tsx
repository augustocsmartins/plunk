import {Button} from '@plunk/ui';
import {Plus, X} from 'lucide-react';

import {THREADS_CHOICE_MAX_LENGTH, THREADS_POLL_MAX_CHOICES, THREADS_POLL_MIN_CHOICES} from '../../../../lib/composer/threadsSettings';
import {useTranslation} from '../../../../lib/i18n';

/**
 * The choices of a Threads poll, in the order they go out (TryPost's poll field for Threads: choices only, no length, no switches).
 * The question is the post text. `prefix` names the test ids (`threads-poll` for a post, `thread-reply-0-poll` for a reply).
 */
export function PollChoices({prefix, options, disabled, onChange}: {prefix: string; options: string[]; disabled?: boolean; onChange: (options: string[]) => void}) {
  const {t} = useTranslation();
  return (
    <div className="space-y-2" data-testid={`${prefix}-choices`}>
      {options.map((option, index) => (
        <div key={index} className="flex items-center gap-2">
          <input
            value={option}
            disabled={disabled}
            maxLength={THREADS_CHOICE_MAX_LENGTH}
            data-testid={`${prefix}-choice-${index}`}
            aria-label={t('Choice {number}', {number: index + 1})}
            placeholder={t('Choice {number}', {number: index + 1})}
            onChange={event => onChange(options.map((current, position) => (position === index ? event.target.value : current)))}
            className="h-9 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus:ring-1"
          />
          {options.length > THREADS_POLL_MIN_CHOICES && (
            <button type="button" disabled={disabled} data-testid={`${prefix}-choice-remove-${index}`} aria-label={t('Remove choice')} onClick={() => onChange(options.filter((_, position) => position !== index))} className="flex size-6 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100">
              <X className="size-4" />
            </button>
          )}
        </div>
      ))}
      {options.length < THREADS_POLL_MAX_CHOICES && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} data-testid={`${prefix}-add`} onClick={() => onChange([...options, ''])}>
          <Plus className="size-4" />
          {t('Add choice')}
        </Button>
      )}
    </div>
  );
}
