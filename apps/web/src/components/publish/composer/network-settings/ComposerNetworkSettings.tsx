import {AI_GENERATED_ROWS} from '../../../../lib/composer/instagramSettings';
import {AiGeneratedRow} from './AiGeneratedRow';
import {FirstCommentField} from './FirstCommentField';
import {ThreadRepliesField} from './ThreadRepliesField';
import './registerNetworks';
import {type NetworkSettingsProps, networkSettingsFor} from './registry';

/**
 * Everything under a card's editor that belongs to its network (TryPost `ComposerNetworkSettings.vue`): the panel registered for
 * the network, the AI label row of the post types that have one, and the first comment of Instagram and the thread of replies of Threads.
 */
export function ComposerNetworkSettings(props: NetworkSettingsProps) {
  const {account, contentType, meta, disabled, onMeta} = props;
  const Panel = networkSettingsFor(account.platform);
  const aiRow = AI_GENERATED_ROWS[contentType] ?? null;
  return (
    <div className="contents" data-testid="composer-network-settings">
      {Panel && <Panel {...props} />}
      {account.platform === 'INSTAGRAM' && <FirstCommentField {...props} />}
      {account.platform === 'THREADS' && <ThreadRepliesField {...props} />}
      {aiRow && <AiGeneratedRow testId={aiRow.testId} checked={meta[aiRow.metaKey] === true} disabled={disabled} onChange={value => onMeta({...meta, [aiRow.metaKey]: value})} />}
    </div>
  );
}
