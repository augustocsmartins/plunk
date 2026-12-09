import {NextSeo} from 'next-seo';

import {CreateShell} from '../../components/create/CreateShell';
import {RepurposePage} from '../../components/create/repurpose/RepurposePage';
import {DashboardLayout} from '../../components/DashboardLayout';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useTranslation} from '../../lib/i18n';

/** Create > Repurpose: the videos an Instagram or Facebook account publishes are replicated onto other channels. */
export default function CreateRepurposePage() {
  const {t} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  return (
    <DashboardLayout>
      <NextSeo title={t('Repurpose')} />
      <CreateShell tab="repurpose">{activeWorkspace?.id ? <RepurposePage workspaceId={activeWorkspace.id} /> : null}</CreateShell>
    </DashboardLayout>
  );
}
