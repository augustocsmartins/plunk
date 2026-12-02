import {NextSeo} from 'next-seo';

import {CreateShell} from '../../components/create/CreateShell';
import {TemplatesPage} from '../../components/create/templates/TemplatesPage';
import {DashboardLayout} from '../../components/DashboardLayout';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {useTranslation} from '../../lib/i18n';

/** Create > Templates: the library, the team's and the personal templates for the composer. */
export default function CreateTemplatesPage() {
  const {t} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  return (
    <DashboardLayout>
      <NextSeo title={t('Templates')} />
      <CreateShell tab="templates">{activeWorkspace?.id ? <TemplatesPage workspaceId={activeWorkspace.id} /> : null}</CreateShell>
    </DashboardLayout>
  );
}
