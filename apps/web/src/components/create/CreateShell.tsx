import Link from 'next/link';
import type {ReactNode} from 'react';

import {useTranslation} from '../../lib/i18n';

/** The Create area (TryPost `create.tabs`): a title, the Ideas, Templates, Feeds and Repurpose tabs and the page of the tab (the tabs are links, the current one is marked). */
export function CreateShell({tab, children}: {tab: 'ideas' | 'templates' | 'feeds' | 'repurpose'; children: ReactNode}) {
  const {t} = useTranslation();
  const tabs = [
    {id: 'ideas' as const, label: t('Ideas'), href: '/create/ideas'},
    {id: 'templates' as const, label: t('Templates'), href: '/create/templates'},
    {id: 'feeds' as const, label: t('Feeds'), href: '/create/feeds'},
    {id: 'repurpose' as const, label: t('Repurpose'), href: '/create/repurpose'},
  ];
  return (
    <div className="space-y-6" data-testid={`create-${tab}`}>
      <h1 className="text-2xl font-bold text-neutral-900 sm:text-3xl">{t('Create')}</h1>
      <nav className="flex gap-1 border-b border-neutral-200" role="tablist" data-testid="create-tabs">
        {tabs.map(item => (
          <Link
            key={item.id}
            role="tab"
            aria-selected={item.id === tab}
            aria-current={item.id === tab ? 'page' : undefined}
            href={item.href}
            data-testid={`create-tab-${item.id}`}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${item.id === tab ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-900'}`}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {children}
    </div>
  );
}
