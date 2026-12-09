import {POST_EVENT_TYPES} from '@plunk/types';
import type {CursorPageDto, WebhookDto, WebhookLogDto, WebhookStatus} from '@plunk/types';
import {Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, Label, Skeleton} from '@plunk/ui';
import {FlaskConical, History, KeyRound, Pause, Pencil, Play, Plus, Trash2, Webhook} from 'lucide-react';
import {type FormEvent, useState} from 'react';
import useSWR from 'swr';

import {useTranslation} from '../../lib/i18n';
import {network} from '../../lib/network';
import {CopyableSecret} from './CopyableSecret';

const STATUS_VARIANT: Record<WebhookStatus, 'success' | 'neutral' | 'warning'> = {enabled: 'success', disabled: 'neutral', paused: 'warning'};
const STATUS_LABEL: Record<WebhookStatus, string> = {enabled: 'Enabled', disabled: 'Disabled', paused: 'Paused'};

const EVENT_LABEL: Record<string, string> = {
  'post.created': 'Post created',
  'post.scheduled': 'Post scheduled',
  'post.unscheduled': 'Post unscheduled',
  'post.published': 'Post published',
  'post.failed': 'Post failed',
  'post.deleted': 'Post deleted',
  'post.deleted_on_network': 'Post deleted on network',
  'post.restored': 'Post back on network',
};
const EVENT_HELP: Record<string, string> = {
  'post.created': 'When a new post is created.',
  'post.scheduled': 'When a post is scheduled to publish.',
  'post.unscheduled': 'When a scheduled post goes back to drafts.',
  'post.published': 'When a post goes live on a channel.',
  'post.failed': 'When a post fails to publish.',
  'post.deleted': 'When a post is deleted.',
  'post.deleted_on_network': 'When a published post is deleted on its network.',
  'post.restored': 'When a post marked deleted is back on its network.',
};

/** The outgoing webhooks of the workspace (TryPost `pages/webhooks`): create, edit, enable or disable, test, rotate the secret, read and replay deliveries. */
export function WebhooksSection() {
  const {t} = useTranslation();
  const {data, mutate, isLoading} = useSWR<CursorPageDto<WebhookDto>>('/social/webhooks');
  const [editing, setEditing] = useState<{webhook: WebhookDto | null} | null>(null);
  const [endpoint, setEndpoint] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [secretOf, setSecretOf] = useState<WebhookDto | null>(null);
  const [deleting, setDeleting] = useState<WebhookDto | null>(null);
  const [rotating, setRotating] = useState<WebhookDto | null>(null);
  const [logsOf, setLogsOf] = useState<WebhookDto | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const open = (webhook: WebhookDto | null) => {
    setEditing({webhook});
    setEndpoint(webhook?.endpoint ?? '');
    setEvents(webhook?.events ?? []);
    setError(null);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const target = editing?.webhook;
      if (target) await network.fetch('PUT', `/social/webhooks/${target.id}`, {endpoint, events} as never);
      else {
        const res = await network.fetch<{data: WebhookDto}>('POST', '/social/webhooks', {endpoint, events} as never);
        setSecretOf(res.data);
      }
      setEditing(null);
      await mutate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('Something went wrong'));
    }
  };

  const toggle = async (webhook: WebhookDto) => {
    await network.fetch('PUT', `/social/webhooks/${webhook.id}`, {status: webhook.status === 'enabled' ? 'disabled' : 'enabled'} as never);
    await mutate();
  };

  const sendTest = async (webhook: WebhookDto) => {
    setNotice(null);
    try {
      await network.fetch('POST', `/social/webhooks/${webhook.id}/send-test`);
      setNotice(t('Test event sent.'));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : t('Something went wrong'));
    }
  };

  const reveal = async (webhook: WebhookDto) => {
    const res = await network.fetch<{data: WebhookDto}>('GET', `/social/webhooks/${webhook.id}`);
    setSecretOf(res.data);
  };

  return (
    <Card data-testid="webhooks-section">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>{t('Webhooks')}</CardTitle>
          <CardDescription>{t('Get real-time updates when your posts change.')}</CardDescription>
        </div>
        <Button data-testid="create-webhook" onClick={() => open(null)}>
          <Plus className="size-4" />
          {t('Create webhook')}
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && <p role="status" data-testid="webhook-notice" className="text-sm text-neutral-600">{notice}</p>}
        {isLoading && !data ? (
          <Skeleton className="h-16 w-full" />
        ) : data?.data.length === 0 ? (
          <div data-testid="webhooks-empty" className="text-sm text-neutral-500">
            <p className="font-medium text-neutral-700">{t('No webhooks yet')}</p>
            <p>{t('Create a webhook to receive real-time event notifications.')}</p>
          </div>
        ) : (
          <ul className="flex flex-col gap-2">
            {data?.data.map(webhook => (
              <li key={webhook.id} data-testid={`webhook-${webhook.id}`} className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-200 p-3">
                <Webhook className="size-5 shrink-0 text-neutral-500" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-neutral-900">{webhook.endpoint}</p>
                  <p className="truncate text-xs text-neutral-500">
                    {t('{count} events', {count: webhook.events.length})} · {webhook.last_sent_at ? t('Last sent {date}', {date: new Date(webhook.last_sent_at).toLocaleString()}) : t('Never')}
                    {webhook.consecutive_failures > 0 ? ` · ${t('{count} failures in a row', {count: webhook.consecutive_failures})}` : ''}
                  </p>
                </div>
                <Badge variant={STATUS_VARIANT[webhook.status]}>{t(STATUS_LABEL[webhook.status])}</Badge>
                <Button variant="ghost" size="sm" aria-label={webhook.status === 'enabled' ? t('Disable endpoint') : t('Enable endpoint')} data-testid={`toggle-${webhook.id}`} onClick={() => void toggle(webhook)}>
                  {webhook.status === 'enabled' ? <Pause className="size-4" /> : <Play className="size-4" />}
                </Button>
                <Button variant="ghost" size="sm" aria-label={t('Edit endpoint')} data-testid={`edit-${webhook.id}`} onClick={() => open(webhook)}><Pencil className="size-4" /></Button>
                <Button variant="ghost" size="sm" aria-label={t('Send test event')} data-testid={`test-${webhook.id}`} onClick={() => void sendTest(webhook)}><FlaskConical className="size-4" /></Button>
                <Button variant="ghost" size="sm" aria-label={t('Reveal secret')} data-testid={`secret-${webhook.id}`} onClick={() => void reveal(webhook)}><KeyRound className="size-4" /></Button>
                <Button variant="ghost" size="sm" aria-label={t('Deliveries')} data-testid={`logs-${webhook.id}`} onClick={() => setLogsOf(webhook)}><History className="size-4" /></Button>
                <Button variant="ghost" size="sm" aria-label={t('Delete')} data-testid={`delete-${webhook.id}`} onClick={() => setDeleting(webhook)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={editing !== null} onOpenChange={value => !value && setEditing(null)}>
        <DialogContent className="sm:max-w-lg" data-testid="webhook-form">
          <DialogHeader>
            <DialogTitle>{editing?.webhook ? t('Edit endpoint') : t('Create webhook')}</DialogTitle>
            <DialogDescription>{t('We’ll send a POST request with a JSON payload to this URL.')}</DialogDescription>
          </DialogHeader>
          <form onSubmit={event => void save(event)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="webhook-endpoint">{t('Endpoint URL')}</Label>
              <Input id="webhook-endpoint" value={endpoint} maxLength={255} onChange={event => setEndpoint(event.target.value)} placeholder="https://example.com/webhooks" />
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-sm font-medium">{t('Events')} <span className="font-normal text-neutral-500">({t('{count} of {total} selected', {count: events.length, total: POST_EVENT_TYPES.length})})</span></legend>
              {POST_EVENT_TYPES.map(type => (
                <label key={type} className="flex items-start gap-2 text-sm">
                  <Checkbox checked={events.includes(type)} onCheckedChange={checked => setEvents(current => (checked ? [...current, type] : current.filter(item => item !== type)))} aria-label={t(EVENT_LABEL[type] ?? type)} data-testid={`event-${type}`} />
                  <span>
                    <span className="block font-medium text-neutral-900">{t(EVENT_LABEL[type] ?? type)}</span>
                    <span className="block text-xs text-neutral-500">{t(EVENT_HELP[type] ?? '')}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>{t('Cancel')}</Button>
              <Button type="submit" disabled={endpoint.trim() === '' || events.length === 0}>{editing?.webhook ? t('Save changes') : t('Create webhook')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={secretOf !== null} onOpenChange={value => !value && setSecretOf(null)}>
        <DialogContent className="sm:max-w-md" data-testid="webhook-secret">
          <DialogHeader>
            <DialogTitle>{t('Signing secret')}</DialogTitle>
            <DialogDescription>{t('Every delivery carries an X-Webhook-Signature header: the HMAC-SHA256 of the JSON body with this secret.')}</DialogDescription>
          </DialogHeader>
          {secretOf?.signing_secret && <CopyableSecret value={secretOf.signing_secret} testId="webhook-secret-value" />}
          <div className="flex justify-between">
            <Button variant="outline" onClick={() => { setRotating(secretOf); setSecretOf(null); }}>{t('Rotate signing secret')}</Button>
            <Button onClick={() => setSecretOf(null)}>{t('Done')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <WebhookLogs webhook={logsOf} onClose={() => setLogsOf(null)} />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={value => !value && setDeleting(null)}
        variant="destructive"
        title={t('Delete webhook')}
        description={t('Are you sure you want to delete this webhook? You will no longer receive event notifications at this endpoint.')}
        confirmText={t('Delete webhook')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (deleting) await network.fetch('DELETE', `/social/webhooks/${deleting.id}`);
          await mutate();
        }}
      />
      <ConfirmDialog
        open={rotating !== null}
        onOpenChange={value => !value && setRotating(null)}
        variant="destructive"
        title={t('Rotate signing secret')}
        description={t('This will generate a new signing secret. The current secret will stop working immediately. Make sure to update your endpoint to use the new secret.')}
        confirmText={t('Rotate secret')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (!rotating) return;
          const res = await network.fetch<{data: WebhookDto}>('POST', `/social/webhooks/${rotating.id}/rotate-secret`);
          setSecretOf(res.data);
        }}
      />
    </Card>
  );
}

/** The deliveries of one webhook (kept 7 days), newest first by cursor, with a replay button. */
function WebhookLogs({webhook, onClose}: {webhook: WebhookDto | null; onClose: () => void}) {
  const {t} = useTranslation();
  const [cursor, setCursor] = useState<string | null>(null);
  const [pages, setPages] = useState<WebhookLogDto[]>([]);
  const path = webhook ? `/social/webhooks/${webhook.id}/logs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}` : null;
  const {data, mutate} = useSWR<CursorPageDto<WebhookLogDto>>(path, {onSuccess: page => setPages(current => (cursor ? [...current, ...page.data] : page.data))});
  const rows = cursor ? pages : (data?.data ?? []);

  return (
    <Dialog open={webhook !== null} onOpenChange={value => { if (!value) { setCursor(null); setPages([]); onClose(); } }}>
      <DialogContent className="sm:max-w-2xl" data-testid="webhook-logs">
        <DialogHeader>
          <DialogTitle>{t('Deliveries')}</DialogTitle>
          <DialogDescription>{t('Kept for 7 days.')}</DialogDescription>
        </DialogHeader>
        {data && rows.length === 0 ? (
          <p className="text-sm text-neutral-500">{t('No deliveries yet')}</p>
        ) : (
          <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto">
            {rows.map(log => (
              <li key={log.id} data-testid={`log-${log.id}`} className="flex items-center gap-3 rounded-lg border border-neutral-200 p-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-neutral-900">{log.event_type}</p>
                  <p className="truncate text-xs text-neutral-500">
                    {new Date(log.created_at).toLocaleString()} · {t('Attempts')}: {log.attempts}
                    {log.response_status ? ` · HTTP ${log.response_status}` : ''}
                  </p>
                </div>
                <Badge variant={log.delivered_at ? 'success' : log.failed_at ? 'destructive' : 'neutral'}>{log.delivered_at ? t('Delivered') : log.failed_at ? t('Failed') : t('Pending')}</Badge>
                <Button
                  variant="outline"
                  size="sm"
                  data-testid={`replay-${log.id}`}
                  onClick={async () => {
                    if (!webhook) return;
                    await network.fetch('POST', `/social/webhooks/${webhook.id}/logs/${log.id}/replay`);
                    await mutate();
                  }}
                >
                  {t('Replay')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {data?.nextCursor && <Button variant="outline" onClick={() => setCursor(data.nextCursor)}>{t('Load more')}</Button>}
      </DialogContent>
    </Dialog>
  );
}
