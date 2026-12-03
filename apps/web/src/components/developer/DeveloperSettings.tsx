import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@plunk/ui';

import {useTranslation} from '../../lib/i18n';
import {ApiKeysSection} from './ApiKeysSection';
import {WebhooksSection} from './WebhooksSection';

/**
 * Settings, Developer tab (stage 6, blocks E and F): the API keys of the workspace and its outgoing webhooks, for admins (TryPost
 * `ApiKeyController` and `WebhookController`, which need `manageTeam`). The e-mail keys (`sk_` and `pk_`) stay in General.
 */
export function DeveloperSettings({canManage}: {canManage: boolean}) {
  const {t} = useTranslation();
  if (!canManage) {
    return (
      <Card data-testid="developer-members-only">
        <CardHeader>
          <CardTitle>{t('Developer')}</CardTitle>
          <CardDescription>{t('Only admins can manage API keys and webhooks.')}</CardDescription>
        </CardHeader>
        <CardContent />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <ApiKeysSection />
      <WebhooksSection />
    </div>
  );
}
