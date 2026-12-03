import type {ApiKeyDto, CreatedApiKeyDto, CursorPageDto} from '@plunk/types';
import {Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Input, Label, Skeleton} from '@plunk/ui';
import {KeyRound, Plus, RefreshCw, Trash2} from 'lucide-react';
import {type FormEvent, useState} from 'react';
import useSWR from 'swr';

import {useTranslation} from '../../lib/i18n';
import {network} from '../../lib/network';
import {CopyableSecret} from './CopyableSecret';

const STATUS_LABEL = {active: 'Active', expiring_soon: 'Expiring soon', expired: 'Expired'} as const;
const STATUS_VARIANT = {active: 'success', expiring_soon: 'warning', expired: 'destructive'} as const;

/** The user API keys of the workspace (`ak_`): the key text is shown once, on create and regenerate. */
export function ApiKeysSection() {
  const {t} = useTranslation();
  const {data, mutate, isLoading} = useSWR<CursorPageDto<ApiKeyDto>>('/api-keys');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [expires, setExpires] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedApiKeyDto | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyDto | null>(null);
  const [regenerating, setRegenerating] = useState<ApiKeyDto | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const res = await network.fetch<{data: CreatedApiKeyDto}>('POST', '/api-keys', {name, ...(expires ? {expires_at: expires} : {})} as never);
      setCreating(false);
      setName('');
      setExpires('');
      setCreated(res.data);
      await mutate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('Something went wrong'));
    }
  };

  return (
    <Card data-testid="api-keys-section">
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>{t('API keys')}</CardTitle>
          <CardDescription>{t('Keys for the public API and the MCP server. A key acts as you, with your role in this workspace.')}</CardDescription>
        </div>
        <Button data-testid="create-api-key" onClick={() => setCreating(true)}>
          <Plus className="size-4" />
          {t('New key')}
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading && !data ? (
          <Skeleton className="h-16 w-full" />
        ) : data?.data.length === 0 ? (
          <p data-testid="api-keys-empty" className="text-sm text-neutral-500">{t('No API keys yet.')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data?.data.map(key => (
              <li key={key.id} data-testid={`api-key-${key.id}`} className="flex items-center gap-3 rounded-lg border border-neutral-200 p-3">
                <KeyRound className="size-5 shrink-0 text-neutral-500" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-neutral-900">{key.name}</p>
                  <p className="truncate text-xs text-neutral-500">
                    <code>{key.prefix}…</code> · {key.last_used_at ? t('Last used {date}', {date: new Date(key.last_used_at).toLocaleDateString()}) : t('Never used')}
                    {key.expires_at ? ` · ${t('Expires {date}', {date: new Date(key.expires_at).toLocaleDateString()})}` : ''}
                  </p>
                </div>
                <Badge variant={STATUS_VARIANT[key.status]}>{t(STATUS_LABEL[key.status])}</Badge>
                <Button variant="ghost" size="sm" aria-label={t('Regenerate')} data-testid={`regenerate-${key.id}`} onClick={() => setRegenerating(key)}><RefreshCw className="size-4" /></Button>
                <Button variant="ghost" size="sm" aria-label={t('Revoke')} data-testid={`revoke-${key.id}`} onClick={() => setRevoking(key)}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('New API key')}</DialogTitle>
            <DialogDescription>{t('The key is shown once. Copy it somewhere safe.')}</DialogDescription>
          </DialogHeader>
          <form onSubmit={event => void submit(event)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="api-key-name">{t('Name')}</Label>
              <Input id="api-key-name" value={name} maxLength={255} onChange={event => setName(event.target.value)} placeholder={t('Zapier, CI, MCP…')} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="api-key-expires">{t('Expires on (optional)')}</Label>
              <Input id="api-key-expires" type="date" value={expires} onChange={event => setExpires(event.target.value)} />
            </div>
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreating(false)}>{t('Cancel')}</Button>
              <Button type="submit" disabled={name.trim() === ''}>{t('Create key')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={created !== null} onOpenChange={open => !open && setCreated(null)}>
        <DialogContent className="sm:max-w-md" data-testid="api-key-created">
          <DialogHeader>
            <DialogTitle>{t('Your new API key')}</DialogTitle>
            <DialogDescription>{t('This is the only time the key is shown. Store it now.')}</DialogDescription>
          </DialogHeader>
          {created && <CopyableSecret value={created.token} testId="api-key-token" />}
          <div className="flex justify-end">
            <Button onClick={() => setCreated(null)}>{t('Done')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={regenerating !== null}
        onOpenChange={open => !open && setRegenerating(null)}
        variant="destructive"
        title={t('Regenerate this key?')}
        description={t('The current key stops working at once. The new key keeps the name and the expiry.')}
        confirmText={t('Regenerate')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (!regenerating) return;
          const res = await network.fetch<{data: CreatedApiKeyDto}>('POST', `/api-keys/${regenerating.id}/regenerate`);
          setCreated(res.data);
          await mutate();
        }}
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={open => !open && setRevoking(null)}
        variant="destructive"
        title={t('Revoke this key?')}
        description={t('Anything using it stops working at once.')}
        confirmText={t('Revoke')}
        cancelText={t('Cancel')}
        onConfirm={async () => {
          if (revoking) await network.fetch('DELETE', `/api-keys/${revoking.id}`);
          await mutate();
        }}
      />
    </Card>
  );
}
