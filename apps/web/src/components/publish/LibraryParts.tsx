import {Button, Input} from '@plunk/ui';
import {Plus, Search} from 'lucide-react';
import type {ReactNode} from 'react';

/** The header of a settings list: title, description, the create action and the search field (TryPost `SettingsLayout` header, `SettingsSearch`). */
export function LibraryHeader({title, description, search, onSearch, searchPlaceholder, createLabel, createTestId, onCreate}: {
  title: string; description: string; search: string; onSearch: (value: string) => void; searchPlaceholder: string; createLabel: string; createTestId: string; onCreate: () => void;
}) {
  return (
    <div data-testid="settings-page" className="space-y-4">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-neutral-900" data-testid="header-title">{title}</h2>
          <p className="mt-1 text-sm text-neutral-500" data-testid="settings-page-description">{description}</p>
        </div>
        <Button data-testid={createTestId} aria-label={createLabel} onClick={onCreate}>
          <Plus className="size-4" />
          <span className="hidden sm:inline">{createLabel}</span>
        </Button>
      </header>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-400" />
        <Input value={search} aria-label={searchPlaceholder} placeholder={searchPlaceholder} className="h-9 pl-9" data-testid="header-search-input" onChange={event => onSearch(event.target.value)} />
      </div>
    </div>
  );
}

/** The empty state of a list: an illustration, a title and an optional action. `centered` fills the page and centers it. */
export function LibraryEmptyState({testId, illustration, title, description, action, centered = false}: {
  testId: string; illustration: ReactNode; title: string; description?: string; action?: ReactNode; centered?: boolean;
}) {
  return (
    <div data-testid={testId} className={`flex min-h-0 flex-1 flex-col items-center justify-center p-12 text-center ${centered ? 'min-h-[24rem]' : ''}`}>
      <div className="mb-6 w-full max-w-md">{illustration}</div>
      <h3 className="mb-1 text-base font-medium text-neutral-900">{title}</h3>
      {description && <p className="max-w-xs text-sm text-neutral-500">{description}</p>}
      {action && <div className="mt-6 flex gap-2">{action}</div>}
    </div>
  );
}

const frame = 'h-auto w-full max-w-md text-neutral-300';

export function LabelsEmptyIllustration() {
  return (
    <svg viewBox="0 0 420 260" className={frame} fill="none" aria-hidden="true" data-testid="labels-empty-illustration">
      <g transform="translate(20 52) rotate(-12 48 15)" opacity="0.8">
        <path d="M0 15 L14 0 H86 a8 8 0 0 1 8 8 V22 a8 8 0 0 1-8 8 H14 Z" fill="white" stroke="currentColor" />
        <circle cx="16" cy="15" r="3.5" fill="#7c3aed" fillOpacity="0.4" />
        <rect x="28" y="12" width="50" height="6" rx="3" fill="#e5e5e5" />
      </g>
      <g transform="translate(36 168) rotate(9 40 13)" opacity="0.7">
        <path d="M0 13 L12 0 H72 a7 7 0 0 1 7 7 V19 a7 7 0 0 1-7 7 H12 Z" fill="white" stroke="currentColor" />
        <circle cx="14" cy="13" r="3" fill="#22c55e" fillOpacity="0.5" />
        <rect x="24" y="10" width="40" height="6" rx="3" fill="#e5e5e5" />
      </g>
      <g transform="translate(306 40) rotate(10 48 15)" opacity="0.8">
        <path d="M0 15 L14 0 H86 a8 8 0 0 1 8 8 V22 a8 8 0 0 1-8 8 H14 Z" fill="white" stroke="currentColor" />
        <circle cx="16" cy="15" r="3.5" fill="#f59e0b" fillOpacity="0.6" />
        <rect x="28" y="12" width="44" height="6" rx="3" fill="#e5e5e5" />
      </g>
      <g transform="translate(312 176) rotate(-8 40 13)" opacity="0.7">
        <path d="M0 13 L12 0 H72 a7 7 0 0 1 7 7 V19 a7 7 0 0 1-7 7 H12 Z" fill="white" stroke="currentColor" />
        <circle cx="14" cy="13" r="3" fill="#ef4444" fillOpacity="0.4" />
        <rect x="24" y="10" width="40" height="6" rx="3" fill="#e5e5e5" />
      </g>
      <g transform="translate(140 86)">
        <path d="M0 44 L40 0 H120 a12 12 0 0 1 12 12 V76 a12 12 0 0 1-12 12 H40 Z" fill="white" stroke="currentColor" strokeWidth="2" />
        <circle cx="42" cy="44" r="8" fill="#7c3aed" fillOpacity="0.5" />
        <rect x="62" y="38" width="46" height="10" rx="5" fill="#e5e5e5" />
      </g>
    </svg>
  );
}

export function SignaturesEmptyIllustration() {
  return (
    <svg viewBox="0 0 420 260" className={frame} fill="none" aria-hidden="true" data-testid="signatures-empty-illustration">
      <rect x="90" y="40" width="240" height="180" rx="14" fill="white" stroke="currentColor" strokeWidth="2" />
      <rect x="116" y="68" width="110" height="10" rx="5" fill="#e5e5e5" />
      <rect x="116" y="92" width="188" height="8" rx="4" fill="#e5e5e5" />
      <rect x="116" y="110" width="160" height="8" rx="4" fill="#e5e5e5" />
      <rect x="116" y="128" width="176" height="8" rx="4" fill="#e5e5e5" />
      <path d="M116 190 C140 160 150 200 170 176 S206 168 214 184 S244 196 292 170" stroke="#7c3aed" strokeOpacity="0.6" strokeWidth="3" strokeLinecap="round" />
      <text x="116" y="156" fontSize="14" fill="#7c3aed" fillOpacity="0.5">#launch #brand</text>
    </svg>
  );
}
