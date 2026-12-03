import {Tabs, TabsContent, TabsList, TabsTrigger} from '@plunk/ui';
import {NextSeo} from 'next-seo';

import {AnalyticsFilters} from '../../components/analytics/AnalyticsFilters';
import {AudienceTab} from '../../components/analytics/AudienceTab';
import {DeliverabilityTab} from '../../components/analytics/DeliverabilityTab';
import {EngagementTab} from '../../components/analytics/EngagementTab';
import {OverviewTab} from '../../components/analytics/OverviewTab';
import {SocialInsightsTab} from '../../components/analytics/social/SocialInsightsTab';
import {DashboardLayout} from '../../components/DashboardLayout';
import {type AnalyticsTab, useAnalyticsFilters} from '../../lib/hooks/useAnalytics';
import {t} from '../../lib/i18n';

const TABS: {value: AnalyticsTab; label: string}[] = [
  {value: 'overview', label: t('Overview')},
  {value: 'deliverability', label: t('Deliverability')},
  {value: 'engagement', label: t('Engagement')},
  {value: 'audience', label: t('Audience')},
  {value: 'social', label: t('Social networks')},
];

export default function AnalyticsPage() {
  const filters = useAnalyticsFilters();
  const {bounds} = filters;

  const sameYear = bounds.first.year() === bounds.last.year();
  const period =
    bounds.days === 1
      ? t('{value}, compared with the day before.', {value: bounds.last.format('MMMM D, YYYY')})
      : t('{value} to {value2}, compared with the {days} days before.', {value: bounds.first.format(sameYear ? 'MMMM D' : 'MMMM D, YYYY'), value2: bounds.last.format('MMMM D, YYYY'), days: bounds.days});

  return (
    <>
      <NextSeo title={t('Analytics')} />
      <DashboardLayout>
        <div className="space-y-6">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-neutral-900">{t('Analytics')}</h1>
            {filters.tab !== 'social' && <p className="mt-2 text-sm text-neutral-500">{period}</p>}
          </div>

          <Tabs value={filters.tab} onValueChange={value => void filters.setState({tab: value as AnalyticsTab})}>
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="-mx-1 overflow-x-auto px-1">
                <TabsList>
                  {TABS.map(tab => (
                    <TabsTrigger key={tab.value} value={tab.value}>
                      {tab.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
              {/* Contacts are not tied to a stream, so the stream filter would do nothing there */}
              {/* The social networks tab brings its own period and channel filters */}
              {filters.tab !== 'social' && <AnalyticsFilters filters={filters} showStream={filters.tab !== 'audience'} />}
            </div>

            <TabsContent value="overview" className="mt-6">
              <OverviewTab filters={filters} />
            </TabsContent>
            <TabsContent value="deliverability" className="mt-6">
              <DeliverabilityTab filters={filters} />
            </TabsContent>
            <TabsContent value="engagement" className="mt-6">
              <EngagementTab filters={filters} />
            </TabsContent>
            <TabsContent value="audience" className="mt-6">
              <AudienceTab filters={filters} />
            </TabsContent>
            <TabsContent value="social" className="mt-6">
              <SocialInsightsTab />
            </TabsContent>
          </Tabs>
        </div>
      </DashboardLayout>
    </>
  );
}
