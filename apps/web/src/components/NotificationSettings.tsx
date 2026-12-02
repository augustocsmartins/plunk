import {Card, CardContent, CardDescription, CardHeader, CardTitle, Label, Switch} from '@plunk/ui';
import {toast} from 'sonner';
import useSWR from 'swr';

import {t} from '../lib/i18n';
import {network} from '../lib/network';

type Preferences = Record<'post_published' | 'post_failed' | 'account_disconnected', boolean>;

const OPTIONS: Array<{field: keyof Preferences; title: string; description: string}> = [
  {field: 'post_published', title: 'Post published', description: 'Receive an email when your post is published successfully'},
  {field: 'post_failed', title: 'Post failed', description: 'Receive an email when your post fails to publish'},
  {field: 'account_disconnected', title: 'Account disconnected', description: 'Receive an email when a social account is disconnected'},
];

/** Which publishing e-mails this user gets (TryPost `settings/profile/Notifications`): each switch saves at once. */
export function NotificationSettings() {
  const {data, mutate} = useSWR<{success: boolean; data: Preferences}>('/users/@me/notification-preferences', {revalidateOnFocus: false});

  const toggle = async (field: keyof Preferences, value: boolean) => {
    const previous = data;
    void mutate(current => (current ? {...current, data: {...current.data, [field]: value}} : current), {revalidate: false});
    try {
      await network.fetch('PATCH', '/users/@me/notification-preferences', {[field]: value} as never);
    } catch (error) {
      void mutate(previous, {revalidate: false});
      toast.error(error instanceof Error && error.message ? error.message : t('Something went wrong!'));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Notifications')}</CardTitle>
        <CardDescription>{t('Choose which email notifications you want to receive')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {OPTIONS.map(option => (
          <div key={option.field} className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor={`notification-${option.field}`}>{t(option.title)}</Label>
              <p className="text-sm text-neutral-500">{t(option.description)}</p>
            </div>
            <Switch id={`notification-${option.field}`} data-testid={`notification-${option.field}`} checked={data?.data[option.field] ?? true} disabled={!data} onCheckedChange={value => void toggle(option.field, value)} />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
