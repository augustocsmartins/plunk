import {NextSeo} from 'next-seo';

import {CreateShell} from '../../components/create/CreateShell';
import {FeedsPage} from '../../components/create/feeds/FeedsPage';
import {DashboardLayout} from '../../components/DashboardLayout';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useTranslation} from '../../lib/i18n';

/** Create > Feeds: RSS, Atom and JSON feeds whose items become ideas. */
export default function CreateFeedsPage() {
  const {t} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  return (
    <DashboardLayout>
      <NextSeo title={t('Feeds')} />
      <CreateShell tab="feeds">{activeWorkspace?.id ? <FeedsPage /> : null}</CreateShell>
    </DashboardLayout>
  );
}
