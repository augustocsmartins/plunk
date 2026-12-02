import {NextSeo} from 'next-seo';

import {CreateShell} from '../../components/create/CreateShell';
import {IdeasPage} from '../../components/create/ideas/IdeasPage';
import {DashboardLayout} from '../../components/DashboardLayout';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../../lib/hooks/useConfig';
import {useTranslation} from '../../lib/i18n';

/** Create > Ideas: the board and the gallery of content ideas. */
export default function CreateIdeasPage() {
  const {t} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  const {data: config} = useConfig();
  return (
    <DashboardLayout>
      <NextSeo title={t('Ideas')} />
      <CreateShell tab="ideas">{activeWorkspace?.id ? <IdeasPage workspaceId={activeWorkspace.id} aiEnabled={config?.features?.ai?.enabled === true} /> : null}</CreateShell>
    </DashboardLayout>
  );
}
