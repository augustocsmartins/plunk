import {Button} from '@plunk/ui';

import {cleanTopicTag, pollOptionsOf, withPollOptions} from '../../../../lib/composer/threadsSettings';
import {useTranslation} from '../../../../lib/i18n';
import {PollChoices} from './PollChoices';
import {metaIssue, type NetworkSettingsProps} from './registry';
import {RowError, SettingsRow, SettingsSection} from './SettingsRow';

/**
 * Threads's option panel (TryPost `ThreadsSettings.vue`): the topic, which is cleaned as it is typed (no leading #, no . or &, at most
 * 50 characters), and, on a poll post, its choices. The thread of replies is `ThreadRepliesField`, next to it in `ComposerNetworkSettings`.
 */
export function ThreadsSettings({contentType, meta, issues, disabled, onMeta, onContentType}: NetworkSettingsProps) {
  const {t} = useTranslation();
  const topic = typeof meta.topic_tag === 'string' ? meta.topic_tag : '';
  const topicError = metaIssue(issues, 'topic_tag');
  const pollError = metaIssue(issues, 'poll');
  return (
    <SettingsSection>
      {contentType !== 'threads_ghost_post' && (
        <SettingsRow label={t('Topic')}>
          <input
            value={topic}
            disabled={disabled}
            data-testid="threads-topic-tag"
            aria-label={t('Topic')}
            aria-invalid={topicError ? true : undefined}
            placeholder={t('Add a topic')}
            onChange={event => onMeta({...meta, topic_tag: cleanTopicTag(event.target.value)})}
            className="h-9 w-full rounded-md border bg-transparent px-2 text-sm outline-none focus:ring-1"
          />
          <RowError message={topicError} />
        </SettingsRow>
      )}
      {contentType === 'threads_poll' && (
        <SettingsRow label={t('Poll')} alignTop>
          <PollChoices prefix="threads-poll" options={pollOptionsOf(meta)} disabled={disabled} onChange={options => onMeta(withPollOptions(meta, options))} />
          <RowError message={pollError} />
          <Button type="button" variant="ghost" size="sm" disabled={disabled} data-testid="threads-poll-remove" onClick={() => onContentType?.('threads_post')}>
            {t('Remove poll')}
          </Button>
        </SettingsRow>
      )}
    </SettingsSection>
  );
}
