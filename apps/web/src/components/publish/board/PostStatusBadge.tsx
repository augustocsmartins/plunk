import {Badge} from '@plunk/ui';
import {AlertCircle, CheckCircle2, Clock, Hourglass, Loader2, Pencil, Trash2} from 'lucide-react';

import {useTranslation} from '../../../lib/i18n';
import {type PostDisplayStatus, STATUS_BADGES} from '../../../lib/publish/postCard';

const ICONS: Record<PostDisplayStatus, typeof Clock> = {
  draft: Pencil,
  pending_approval: Hourglass,
  scheduled: Clock,
  publishing: Loader2,
  retrying: Loader2,
  published: CheckCircle2,
  failed: AlertCircle,
  pending_review: Hourglass,
  deleted_on_network: Trash2,
};

const VARIANTS = {info: 'neutral', secondary: 'secondary', primary: 'default', warning: 'warning', success: 'success', danger: 'destructive'} as const;

/** A post's status as a badge: color, icon and short label by status; an in-flight status spins its icon. `compact` is the dense card of the board. */
export function PostStatusBadge({status, compact = false, ...rest}: {status: PostDisplayStatus; compact?: boolean} & React.HTMLAttributes<HTMLDivElement>) {
  const {t} = useTranslation();
  const config = STATUS_BADGES[status];
  const Icon = ICONS[status];
  return (
    <Badge variant={VARIANTS[config.tone]} className={`${compact ? 'h-5 gap-1 px-1.5' : 'h-6 gap-1 px-2'} font-medium`} data-status={status} {...rest}>
      <Icon className={`${compact ? 'size-3.5' : 'size-4'} ${config.spin ? 'animate-spin' : ''}`} aria-hidden="true" />
      {t(config.label)}
    </Badge>
  );
}
