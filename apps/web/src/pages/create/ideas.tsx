import {NextSeo} from 'next-seo';

import {DashboardLayout} from '../../components/DashboardLayout';
import {CreatePlaceholder} from '../../components/publish/CreatePlaceholder';
import {useTranslation} from '../../lib/i18n';

/** Ideas board: the layout and tabs are final; the board itself is task D9 of stage 4. */
export default function CreateIdeasPage() {
  const {t} = useTranslation();
  return (
    <DashboardLayout>
      <NextSeo title={t('Ideas')} />
      <CreatePlaceholder tab="ideas" />
    </DashboardLayout>
  );
}
