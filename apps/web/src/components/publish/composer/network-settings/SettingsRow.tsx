import type {ReactNode} from 'react';

/** The band of option rows under a card's editor (TryPost `SettingsSection`). */
export function SettingsSection({children}: {children: ReactNode}) {
  return (
    <div className="space-y-4 border-t pt-4" data-testid="channel-settings-rows">
      {children}
    </div>
  );
}

/** One label and control row of a network's options (TryPost `SettingsRow`). */
export function SettingsRow({label, labelContent, alignTop = false, children}: {label: string; labelContent?: ReactNode; alignTop?: boolean; children: ReactNode}) {
  return (
    <div className={`grid grid-cols-1 gap-1.5 sm:grid-cols-[130px_minmax(0,1fr)] sm:gap-3 ${alignTop ? 'sm:items-start' : 'sm:items-center'}`} data-testid="channel-settings-row">
      <span className={`text-[13px] font-medium ${alignTop ? 'sm:pt-1.5' : ''}`}>{labelContent ?? label}</span>
      <div className="min-w-0 space-y-1.5">{children}</div>
    </div>
  );
}

export function RowError({message}: {message?: string | null}) {
  return message ? <p className="text-sm text-red-600" role="alert">{message}</p> : null;
}
