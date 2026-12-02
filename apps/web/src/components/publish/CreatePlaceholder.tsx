import {EmptyState} from '@plunk/ui';
import {Lightbulb, LayoutTemplate} from 'lucide-react';
import Link from 'next/link';

import {useTranslation} from '../../lib/i18n';

/** The Create area (TryPost `create.tabs`: Ideas, Templates). PLACEHOLDER BODY until D9 (ideas board) and D10 (templates) fill it. */
export function CreatePlaceholder({tab}: {tab: 'ideas' | 'templates'}) {
  const {t} = useTranslation();
  const tabs = [{id: 'ideas' as const, label: t('Ideas'), href: '/create/ideas'}, {id: 'templates' as const, label: t('Templates'), href: '/create/templates'}];
  return (
    <div className="space-y-6" data-testid={`create-${tab}`}>
      <div>
        <h1 className="text-2xl font-bold text-neutral-900 sm:text-3xl">{t('Create')}</h1>
        <p className="mt-1 text-sm text-neutral-500">{tab === 'ideas' ? t('Capture and organize your content ideas.') : t('Reusable starting points for your posts.')}</p>
      </div>
      <div className="flex gap-1 border-b border-neutral-200" role="tablist">
        {tabs.map(item => (
          <Link key={item.id} role="tab" aria-selected={item.id === tab} href={item.href} data-testid={`create-tab-${item.id}`}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${item.id === tab ? 'border-neutral-900 text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-900'}`}>
            {item.label}
          </Link>
        ))}
      </div>
      <EmptyState icon={tab === 'ideas' ? Lightbulb : LayoutTemplate} title={tab === 'ideas' ? t('Your ideas will appear here.') : t('Your templates will appear here.')} />
    </div>
  );
}
