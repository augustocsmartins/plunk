import {TooltipProvider} from '@plunk/ui';
import type {ReactNode} from 'react';

import type {CalendarDragEngine} from '../../../lib/calendar/dragEngine';
import {useCustomTimeDialog} from './CalendarCustomTimeDialog';
import {CalendarDragContext, CalendarEnvContext, type CalendarEnv} from './CalendarContext';

export function CalendarContextProviders({env, engine, moving, children}: {env: CalendarEnv; engine: CalendarDragEngine; moving: string[]; children: ReactNode}) {
  return (
    <CalendarEnvContext.Provider value={env}>
      <CalendarDragContext.Provider value={{engine, moving}}><TooltipProvider>{children}</TooltipProvider></CalendarDragContext.Provider>
    </CalendarEnvContext.Provider>
  );
}

/** Mounts the custom time question and hands its `confirm` to the page (the moves ask it while a drop is settling). */
export function CalendarCustomTimeDialogHost({userId, now, handle}: {userId: string | undefined; now?: () => Date; handle: {confirm: (from: string, to: string, timezone: string) => Promise<boolean>}}) {
  const {confirm, dialog} = useCustomTimeDialog(userId, now);
  handle.confirm = confirm;
  return <>{dialog}</>;
}
