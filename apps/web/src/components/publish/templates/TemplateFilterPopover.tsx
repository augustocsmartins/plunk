import {Button, Checkbox, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {Filter} from 'lucide-react';

import {activeFacetCount, type TemplateFacetFilters} from '../../../lib/composer/templatesPanel';
import {useTranslation} from '../../../lib/i18n';

const GROUPS = [
  {facet: 'type', key: 'types'},
  {facet: 'audience', key: 'audiences'},
  {facet: 'format', key: 'formats'},
  {facet: 'goal', key: 'goals'},
] as const;

const FACET_TITLES = {type: 'Type', audience: 'Made for', format: 'Format', goal: 'Goal'} as const;
const VALUE_LABELS: Record<string, string> = {
  tip: 'Tip', case_study: 'Case study', story: 'Story', how_to: 'How-to', question: 'Question', opinion: 'Opinion', list: 'List', behind_the_scenes: 'Behind the scenes',
  business: 'Business', individual: 'Individual', single: 'Single text', thread: 'Threaded',
  engagement: 'Engagement', connection: 'Connection', reflection: 'Reflection', expertise: 'Expertise', promotion: 'Promotion', education: 'Education', celebration: 'Celebration',
};

/** The library filter of the Templates panel (TryPost `TemplateFilterPopover.vue`, icon-only): AND across the four facets, OR within one. */
export function TemplateFilterPopover({facets, value, onChange, testId}: {facets: TemplateFacetFilters; value: TemplateFacetFilters; onChange: (next: TemplateFacetFilters) => void; testId: string}) {
  const {t} = useTranslation();
  const active = activeFacetCount(value);
  const toggle = (key: keyof TemplateFacetFilters, item: string) => onChange({...value, [key]: value[key].includes(item) ? value[key].filter(current => current !== item) : [...value[key], item]});
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="relative size-8 shrink-0 text-neutral-500" aria-label={t('Filter')} data-testid={testId}>
          <Filter className="size-4" />
          {active > 0 && <span aria-hidden="true" className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70dvh] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto p-3">
        {GROUPS.map(group => (
          <section key={group.facet} className="mb-3" aria-label={t(FACET_TITLES[group.facet])}>
            <h4 className="px-2 pb-1 text-xs font-medium text-neutral-500">{t(FACET_TITLES[group.facet])}</h4>
            {facets[group.key].map(item => (
              <label key={item} className="flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-neutral-100" data-testid={`${testId}-${group.facet}-${item}`}>
                <Checkbox checked={value[group.key].includes(item)} onCheckedChange={() => toggle(group.key, item)} aria-label={t(VALUE_LABELS[item] ?? item)} />
                <span>{t(VALUE_LABELS[item] ?? item)}</span>
              </label>
            ))}
          </section>
        ))}
        {active > 0 && <Button type="button" variant="ghost" size="sm" className="w-full" data-testid={`${testId}-reset`} onClick={() => onChange({types: [], audiences: [], formats: [], goals: []})}>{t('Reset filters')}</Button>}
      </PopoverContent>
    </Popover>
  );
}
