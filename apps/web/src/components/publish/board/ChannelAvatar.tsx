import type {PublishChannelSummary} from '@plunk/types';

import {NetworkIcon} from '../NetworkIcon';

/** A channel's picture (its avatar, else its network's mark) in a round frame. */
export function ChannelAvatar({account, platform, size = 32, name, ...rest}: {account?: Pick<PublishChannelSummary, 'avatarUrl' | 'platform'> | null; platform?: string | null; size?: number; name?: string} & React.HTMLAttributes<HTMLSpanElement>) {
  const network = platform ?? account?.platform ?? null;
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-neutral-100" style={{width: size, height: size}} {...rest}>
      {account?.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={account.avatarUrl} alt={name ?? ''} className="size-full object-cover" />
      ) : network ? (
        <NetworkIcon platform={network} colored className="size-1/2" />
      ) : null}
    </span>
  );
}
