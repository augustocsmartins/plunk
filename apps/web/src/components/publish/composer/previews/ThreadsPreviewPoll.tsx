import {editablePollOptions} from '../../../../lib/composer/threadsSettings';

/** The choices of a Threads poll under its post or reply: choices only, as Threads shows them (TryPost `ThreadsPreviewPoll.vue`). */
export function ThreadsPreviewPoll({options}: {options: unknown}) {
  return (
    <div className="space-y-2 pt-1" data-testid="threads-preview-poll">
      {editablePollOptions(options).map((option, index) => (
        <div key={index} className="min-h-9 truncate rounded-xl border px-3 py-2 font-medium">{option}</div>
      ))}
    </div>
  );
}
