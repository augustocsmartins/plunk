import type {PublicReportDto} from '@plunk/types';
import {IconSpinner} from '@plunk/ui';
import {NextSeo} from 'next-seo';
import {useRouter} from 'next/router';
import useSWR from 'swr';

import {AutomationBars, KeywordList, MetricCard} from '../../components/analytics/automation/AutomationBars';
import {getIntlLocale, t} from '../../lib/i18n';

const formatDate = (iso: string | null, locale: string) => (iso ? new Date(iso).toLocaleDateString(locale, {month: 'short', day: 'numeric', year: 'numeric'}) : t('No sends yet'));

/** The client report of an automation (OpenReply `/reports/[shareSlug]`): public, read-only, `noindex`, no private log data. */
export default function Report() {
  const router = useRouter();
  const slug = typeof router.query.slug === 'string' ? router.query.slug : null;
  const {data, error, isLoading} = useSWR<{success: true; data: PublicReportDto}>(slug ? `/public/reports/${encodeURIComponent(slug)}` : null, {revalidateOnFocus: false, shouldRetryOnError: false});
  const locale = getIntlLocale();

  if (error || (!isLoading && slug && !data)) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-neutral-50 px-4">
        <NextSeo title={t('Report Not Found')} noindex nofollow />
        <p className="text-neutral-600">{t('Report Not Found')}</p>
      </main>
    );
  }
  if (!data) {
    return <main className="flex min-h-screen items-center justify-center"><NextSeo title={t('Client campaign report')} noindex nofollow /><IconSpinner /></main>;
  }

  const report = data.data;
  const {campaign, metrics} = report;
  return (
    <main className="min-h-screen bg-neutral-50 text-neutral-900">
      <NextSeo title={t('{name} Campaign Report', {name: campaign.name})} description={t('Read-only Instagram comment-to-DM campaign report for {name}.', {name: campaign.name})} noindex nofollow />
      <section className="border-b border-neutral-200 bg-white">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-10 sm:px-6 md:flex-row md:items-start md:justify-between lg:px-8">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wide text-neutral-500">{t('Client campaign report')}</p>
            <h1 className="mt-3 max-w-3xl text-3xl font-bold sm:text-4xl">{campaign.name}</h1>
            <p className="mt-4 flex flex-wrap items-center gap-2 text-sm text-neutral-500">
              {campaign.instagramUsername && <span>@{campaign.instagramUsername}</span>}
              {campaign.goal && <><span>·</span><span>{campaign.goal}</span></>}
              <span>·</span>
              <span>{campaign.isActive ? t('Active campaign') : t('Paused campaign')}</span>
            </p>
          </div>
          <div className="rounded-lg border border-neutral-200 p-4 text-sm md:min-w-64">
            <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{t('Workspace')}</p>
            <p className="mt-2 font-bold">{report.workspace.name}</p>
            <p className="mt-4 text-xs text-neutral-500">{t('Generated')} {formatDate(report.generatedAt, locale)}</p>
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl space-y-8 px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <MetricCard label={t('DMs sent')} value={metrics.sent} helper={t('Private replies successfully sent.')} />
          <MetricCard label={t('Skipped')} value={metrics.skipped} helper={t('Duplicates, limits, or no-send outcomes.')} />
          <MetricCard label={t('Failed')} value={metrics.failed} helper={t('Replies that need operational review.')} />
          <MetricCard label={t('Clicks')} value={metrics.clicks} helper={t('Tracked link visits from replies.')} />
          <MetricCard label={t('CTR')} value={`${metrics.ctr}%`} helper={t('Clicks divided by sent replies.')} />
        </div>

        <div className="grid gap-6 lg:grid-cols-[1.35fr_0.65fr]">
          <section className="rounded-lg border border-neutral-200 bg-white p-4 sm:p-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-xl font-bold">{t('Last 7 Days')}</h2>
                <p className="mt-1 text-sm text-neutral-500">{t('Sent replies and tracked clicks by day.')}</p>
              </div>
              <p className="text-xs text-neutral-500">{t('Last send:')} {formatDate(metrics.latestSentAt, locale)}</p>
            </div>
            <div className="mt-6"><AutomationBars daily={report.daily} /></div>
          </section>
          <aside className="space-y-6">
            <section className="rounded-lg border border-neutral-200 bg-white p-4 sm:p-6">
              <h2 className="text-xl font-bold">{t('Top Keywords')}</h2>
              <div className="mt-4"><KeywordList keywords={report.topKeywords} /></div>
            </section>
            <section className="rounded-lg border border-neutral-200 bg-white p-4 sm:p-6">
              <h2 className="text-xl font-bold">{t('Tracked Links')}</h2>
              <div className="mt-4 space-y-3">
                {report.trackedLinks.length === 0 && <p className="text-sm text-neutral-500">{t('This campaign does not have a tracked link.')}</p>}
                {report.trackedLinks.map((link, index) => (
                  <div key={`${link.destinationHost}-${index}`} className="flex items-center justify-between gap-4">
                    <span className="min-w-0 truncate text-sm text-neutral-600">{link.destinationHost}</span>
                    <span className="text-sm font-semibold">{link.clicks}</span>
                  </div>
                ))}
              </div>
            </section>
          </aside>
        </div>

        <section className="rounded-lg border border-neutral-200 bg-white p-4 sm:p-6">
          <h2 className="text-xl font-bold">{t('Campaign Setup')}</h2>
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{t('Keywords')}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {campaign.keywords.length === 0 && <span className="text-sm text-neutral-500">{t('Any comment')}</span>}
                {campaign.keywords.map(keyword => <span key={keyword} className="rounded border border-neutral-200 px-2 py-1 text-xs font-semibold">{keyword}</span>)}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{t('Created')}</p>
              <p className="mt-3 text-sm">{formatDate(campaign.createdAt, locale)}</p>
            </div>
          </div>
        </section>
      </section>
    </main>
  );
}
