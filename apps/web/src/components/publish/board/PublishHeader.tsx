import type {PublishChannelHeader} from '@plunk/types';
import {Settings} from 'lucide-react';
import Link from 'next/link';

import {useTranslation} from '../../../lib/i18n';
import {ChannelAvatar} from './ChannelAvatar';
import {GoalProgress} from './GoalProgress';
import {Hint} from './Hint';

/**
 * The header of the Publish pages (TryPost `PublishHeader`): "All channels" with a cog to the channels settings, or the channel with its picture,
 * name, a cog to its settings and its weekly goal. The cogs are for whoever manages channels; members do not see them.
 */
export function PublishHeader({channel, canManageAccounts}: {channel: PublishChannelHeader | null; canManageAccounts: boolean}) {
  const {t} = useTranslation();
  const cog = (href: string, label: string, testId: string) => (
    <Hint label={label} testId={`${testId}-tooltip`}>
      <Link href={href} aria-label={label} className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100" data-testid={testId}><Settings className="size-4" /></Link>
    </Hint>
  );
  if (channel) {
    const name = channel.displayName || channel.username || '';
    return (
      <div className="flex min-w-0 items-center gap-4" data-testid="publish-channel-header">
        <ChannelAvatar account={channel} size={44} name={name} />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-xl font-medium leading-6" data-testid="header-title">{name}</h1>
            {canManageAccounts && cog(`/settings?tab=social&channel=${encodeURIComponent(channel.id)}`, t('Channel settings'), 'publish-channel-settings')}
          </div>
          {channel.postingGoal !== null && <GoalProgress channelId={channel.id} sent={channel.sentThisWeek} scheduled={channel.scheduledThisWeek} goal={channel.postingGoal} />}
        </div>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="publish-all-header">
      <h1 className="truncate text-xl font-medium leading-tight" data-testid="header-title">{t('All channels')}</h1>
      {canManageAccounts && cog('/settings?tab=social', t('Manage channels'), 'publish-channels-settings')}
    </div>
  );
}
