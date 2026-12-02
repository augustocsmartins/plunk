import {NextSeo} from 'next-seo';
import {useRouter} from 'next/router';

import {MediaSourcePopup} from '../../components/integrations/MediaSourcePopup';
import {useTranslation} from '../../lib/i18n';

const first = (value: string | string[] | undefined): string | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

/** The page the media source sign-in popups (Google, Canva) end on; the API redirects here with the outcome in the query. */
export default function MediaSourcePage() {
  const {t} = useTranslation();
  const {query, isReady} = useRouter();
  if (!isReady) return null;
  return (
    <>
      <NextSeo title={t('Media source')} noindex />
      <MediaSourcePopup
        source={first(query.source) ?? ''}
        nonce={first(query.nonce)}
        success={first(query.success) === '1'}
        importId={first(query.import_id)}
        replaces={first(query.replaces)}
        message={first(query.message)}
        pickerUri={first(query.picker_uri)}
      />
    </>
  );
}
