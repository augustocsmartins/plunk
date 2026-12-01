import type {PostCardLabel} from '@plunk/types';
import {cn} from '@plunk/ui';

import {labelTextColor} from '../../lib/labelColor';

/** The label's own color as the background, with the text color that reads on it. */
export function LabelBadge({label, className, ...rest}: {label: PostCardLabel; className?: string} & React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={cn('inline-flex h-6 max-w-full min-w-0 items-center rounded-full px-2.5 text-xs font-medium text-neutral-900', className)}
      style={{backgroundColor: label.color, color: labelTextColor(label.color)}}
    >
      <span className="truncate">{label.name}</span>
    </span>
  );
}
