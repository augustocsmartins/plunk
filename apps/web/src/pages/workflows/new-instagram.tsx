import {Button, Card, CardContent, IconSpinner} from '@plunk/ui';
import {ArrowLeft, Instagram} from 'lucide-react';
import {NextSeo} from 'next-seo';
import Link from 'next/link';
import {useRouter} from 'next/router';
import useSWR from 'swr';

import {DashboardLayout} from '../../components/DashboardLayout';
import {InstagramWorkflowForm, type InstagramWorkflowFormRecord} from '../../components/InstagramWorkflowForm';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../../lib/hooks/useConfig';
import {t} from '../../lib/i18n';

export default function InstagramWorkflowPage() {
  const router = useRouter();
  const {activeWorkspace} = useActiveWorkspace();
  const {data: config} = useConfig();
  const available = config?.features.socialChannels?.enabled;
  const id = typeof router.query.id === 'string' ? router.query.id : undefined;
  const path = available && activeWorkspace && id ? `/workflows/${encodeURIComponent(id)}` : null;
  const {data: workflow, error, isLoading} = useSWR<InstagramWorkflowFormRecord>(path, {
    keepPreviousData: false,
    revalidateOnFocus: false,
  });
  const title = id ? t('Instagram workflow') : t('Comment LINK');

  return (
    <>
      <NextSeo title={title} />
      <DashboardLayout>
        <div className="space-y-6">
          <Button asChild variant="ghost" size="sm">
            <Link href="/workflows"><ArrowLeft className="h-4 w-4" />{t('Workflows')}</Link>
          </Button>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-neutral-900 sm:text-3xl">
            <Instagram className="h-6 w-6" aria-hidden="true" />
            {title}
          </h1>
          {!router.isReady || !activeWorkspace || !config || isLoading ? (
            <IconSpinner />
          ) : !available || error ? (
            <Card><CardContent className="pt-6 text-sm" role="alert">
              {error ? t('Could not load the Instagram workflow.') : t('Instagram is unavailable in this workspace.')}
            </CardContent></Card>
          ) : (!id || workflow) && (
            <InstagramWorkflowForm key={`${activeWorkspace.id}:${id ?? 'new'}`} workspaceId={activeWorkspace.id} workflow={workflow} />
          )}
        </div>
      </DashboardLayout>
    </>
  );
}
