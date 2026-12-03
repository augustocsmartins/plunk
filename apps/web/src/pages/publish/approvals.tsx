import {NextSeo} from 'next-seo';

import {DashboardLayout} from '../../components/DashboardLayout';
import {PublishPage} from '../../components/publish/PublishPage';
import {useTranslation} from '../../lib/i18n';

export default function PublishApprovalsPage() {
  const {t} = useTranslation();
  return (
    <DashboardLayout>
      <NextSeo title={t('Publish')} />
      <PublishPage kind="approvals" />
    </DashboardLayout>
  );
}
