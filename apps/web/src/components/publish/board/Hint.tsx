import {Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@plunk/ui';
import type {ReactNode} from 'react';

/** A tooltip on a control (the Radix one: it opens on hover and on keyboard focus). */
export function Hint({label, children, testId, side}: {label: ReactNode; children: ReactNode; testId?: string; side?: 'top' | 'bottom' | 'left' | 'right'}) {
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent side={side} data-testid={testId}>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
