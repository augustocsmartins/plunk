import {NextSeo} from 'next-seo';

import {DashboardLayout} from '../../components/DashboardLayout';
import {CreatePlaceholder} from '../../components/publish/CreatePlaceholder';
import {useTranslation} from '../../lib/i18n';

/** Post templates: the layout and tabs are final; the list, picker and library are task D10 of stage 4. */
export default function CreateTemplatesPage() {
  const {t} = useTranslation();
  return (
    <DashboardLayout>
      <NextSeo title={t('Templates')} />
      <CreatePlaceholder tab="templates" />
    </DashboardLayout>
  );
}
