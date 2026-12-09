import {contentTypesForNetwork, supportsVideo, type ContentType, type SocialNetwork} from '@plunk/shared';
import type {RepurposeDestination, RepurposeDto, RepurposeItemDto, RepurposePublishMode, RepurposeSourceFormat} from '@plunk/types';
import {Badge, Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, EmptyState, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton} from '@plunk/ui';
import {Loader2, Plus, Repeat2} from 'lucide-react';
import {useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';

import {useSocialChannels} from '../../../lib/hooks/useSocialChannels';
import {useTranslation} from '../../../lib/i18n';
import {createRepurpose, deleteRepurpose, repurposeAction, repurposeItemsKey, repurposesKey} from '../../../lib/repurpose/repurposeApi';

const FORMATS: RepurposeSourceFormat[] = ['reel', 'video', 'story'];
const FORMAT_LABELS: Record<RepurposeSourceFormat, string> = {reel: 'Reels', video: 'Feed videos', story: 'Stories'};
const STATUS_LABELS: Record<string, string> = {draft: 'Draft', active: 'Active', paused: 'Paused', disabled: 'Turned off'};
const ITEM_LABELS: Record<string, string> = {pending: 'Waiting', processing: 'Processing', published: 'Published', drafted: 'Drafted', skipped: 'Skipped', failed: 'Failed'};
const REASON_LABELS: Record<string, string> = {
  published_via_plunk: 'Published with Plunk',
  media_url_missing: 'The video address was not available',
  download_failed: 'The video could not be downloaded',
  post_creation_failed: 'The posts could not be created',
  no_usable_destinations: 'No destination could receive it',
};
const PAUSE_LABELS: Record<string, string> = {source_removed: 'The account was removed', source_unavailable: 'The account is not connected', no_destinations: 'No destination is left'};

const messageOf = (error: unknown, fallback: string): string => (error instanceof Error && error.message ? error.message : fallback);

function NewRepurposeDialog({open, onOpenChange, workspaceId, onCreated}: {open: boolean; onOpenChange: (open: boolean) => void; workspaceId: string; onCreated: () => void}) {
  const {t} = useTranslation();
  const {channels} = useSocialChannels(workspaceId);
  const connected = channels.filter(channel => channel.status === 'CONNECTED');
  const sources = connected.filter(channel => channel.platform === 'INSTAGRAM' || channel.platform === 'FACEBOOK');
  const [source, setSource] = useState('');
  const [format, setFormat] = useState<RepurposeSourceFormat>('reel');
  const [mode, setMode] = useState<RepurposePublishMode>('publish');
  const [destinations, setDestinations] = useState<RepurposeDestination[]>([]);
  const [busy, setBusy] = useState(false);
  const videoTypes = (platform: string): ContentType[] => contentTypesForNetwork(platform as SocialNetwork).filter(type => supportsVideo(type));
  const toggle = (id: string, platform: string) =>
    setDestinations(current => (current.some(entry => entry.social_account_id === id) ? current.filter(entry => entry.social_account_id !== id) : [...current, {social_account_id: id, content_type: videoTypes(platform)[0] ?? '', meta: null}]));
  const submit = async () => {
    setBusy(true);
    try {
      await createRepurpose({source_social_account_id: source, source_format: format, publish_mode: mode, destinations});
      onCreated();
      onOpenChange(false);
    } catch (error) {
      toast.error(t(messageOf(error, 'Something went wrong.')));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg" data-testid="repurpose-new-dialog">
        <DialogHeader>
          <DialogTitle>{t('New repurpose')}</DialogTitle>
          <DialogDescription>{t('Videos this account publishes from now on are copied to the channels you pick.')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('Account to watch')}</Label>
            <Select value={source} onValueChange={value => { setSource(value); setDestinations(current => current.filter(entry => entry.social_account_id !== value)); }}>
              <SelectTrigger data-testid="repurpose-source"><SelectValue placeholder={t('Choose an account')} /></SelectTrigger>
              <SelectContent>{sources.map(channel => <SelectItem key={channel.id} value={channel.id}>{channel.displayName || channel.username || channel.platformUserId} ({channel.platform})</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t('What to watch')}</Label>
              <Select value={format} onValueChange={value => setFormat(value as RepurposeSourceFormat)}>
                <SelectTrigger data-testid="repurpose-format"><SelectValue /></SelectTrigger>
                <SelectContent>{FORMATS.map(value => <SelectItem key={value} value={value}>{t(FORMAT_LABELS[value])}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t('Copies')}</Label>
              <Select value={mode} onValueChange={value => setMode(value as RepurposePublishMode)}>
                <SelectTrigger data-testid="repurpose-mode"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="publish">{t('Publish now')}</SelectItem><SelectItem value="draft">{t('Save as drafts')}</SelectItem></SelectContent>
              </Select>
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('Destinations')}</legend>
            {connected.filter(channel => channel.id !== source && videoTypes(channel.platform).length > 0).map(channel => {
              const chosen = destinations.find(entry => entry.social_account_id === channel.id);
              return (
                <div key={channel.id} className="flex items-center justify-between gap-3 text-sm">
                  <label className="flex min-w-0 items-center gap-2"><input type="checkbox" checked={!!chosen} onChange={() => toggle(channel.id, channel.platform)} data-testid={`repurpose-destination-${channel.id}`} /><span className="truncate">{channel.displayName || channel.username || channel.platformUserId} ({channel.platform})</span></label>
                  {chosen && (
                    <Select value={chosen.content_type} onValueChange={value => setDestinations(current => current.map(entry => (entry.social_account_id === channel.id ? {...entry, content_type: value} : entry)))}>
                      <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
                      <SelectContent>{videoTypes(channel.platform).map(type => <SelectItem key={type} value={type}>{type.replace(/_/g, ' ')}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                </div>
              );
            })}
          </fieldset>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          <Button disabled={busy || source === ''} onClick={() => void submit()} data-testid="repurpose-create">{busy ? <Loader2 className="size-4 animate-spin" /> : t('Create')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ItemsList({id}: {id: string}) {
  const {t} = useTranslation();
  const {data} = useSWR<{success: true; data: RepurposeItemDto[]}>(repurposeItemsKey(id), {revalidateOnFocus: false});
  if (!data) return <Skeleton className="h-10 w-full" />;
  if (data.data.length === 0) return <p className="text-sm text-neutral-500">{t('No videos yet.')}</p>;
  return (
    <ul className="divide-y divide-neutral-100 text-sm" data-testid={`repurpose-items-${id}`}>
      {data.data.map(item => (
        <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
          <span className="min-w-0 truncate">{item.source_permalink ? <a className="underline" href={item.source_permalink} target="_blank" rel="noopener noreferrer">{item.source_media_id}</a> : item.source_media_id}</span>
          <span className="flex items-center gap-2"><Badge variant={item.status === 'failed' ? 'destructive' : 'secondary'}>{t(ITEM_LABELS[item.status] ?? item.status)}</Badge>{item.reason && <span className="text-xs text-neutral-500">{t(REASON_LABELS[item.reason] ?? item.reason)}</span>}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Repurpose tab of the Create area (TryPost `pages/repurpose`): the rules that copy the videos an Instagram or Facebook account publishes onto other
 * channels, with their status, why one stopped, the videos handled and the actions the lifecycle allows (activate, pause, resume, turn off, delete).
 */
export function RepurposePage({workspaceId}: {workspaceId: string}) {
  const {t} = useTranslation();
  const {channels} = useSocialChannels(workspaceId);
  const {data, mutate, isLoading} = useSWR<{success: true; data: RepurposeDto[]}>(repurposesKey, {revalidateOnFocus: false});
  const [creating, setCreating] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<RepurposeDto | null>(null);
  const nameOf = (id: string | null) => {
    const channel = channels.find(entry => entry.id === id);
    return channel ? channel.displayName || channel.username || channel.platformUserId : t('Removed account');
  };
  const act = async (id: string, action: 'activate' | 'pause' | 'resume' | 'disable') => {
    try {
      await repurposeAction(id, action);
      await mutate();
    } catch (error) {
      toast.error(t(messageOf(error, 'Something went wrong.')));
    }
  };
  const rows = data?.data ?? [];
  return (
    <div className="space-y-4" data-testid="repurpose-page">
      <div className="flex items-center justify-between">
        <p className="text-sm text-neutral-600">{t('Copy the videos you publish on Instagram or Facebook to your other channels.')}</p>
        <Button onClick={() => setCreating(true)} data-testid="repurpose-new"><Plus className="size-4" />{t('New repurpose')}</Button>
      </div>
      {isLoading && !data ? <Skeleton className="h-24 w-full" /> : rows.length === 0 ? (
        <EmptyState icon={Repeat2} title={t('No repurposes yet')} description={t('Create one to copy new videos automatically.')} />
      ) : (
        <ul className="space-y-3">
          {rows.map(row => (
            <li key={row.id} className="space-y-3 rounded-xl border border-neutral-200 p-4" data-testid={`repurpose-${row.id}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium">{nameOf(row.source_social_account_id)} <span className="text-neutral-500">· {t(FORMAT_LABELS[row.source_format])}</span></p>
                  <p className="text-sm text-neutral-500">{t('{count} destinations', {count: row.destinations.length})} · {row.publish_mode === 'draft' ? t('Save as drafts') : t('Publish now')}</p>
                </div>
                <Badge variant={row.status === 'active' ? 'default' : 'secondary'} data-testid={`repurpose-status-${row.id}`}>{t(STATUS_LABELS[row.status] ?? row.status)}</Badge>
              </div>
              {row.paused_reason && <p className="text-sm text-amber-700">{t(PAUSE_LABELS[row.paused_reason] ?? row.paused_reason)}</p>}
              {row.last_error && <p className="text-sm text-red-700" data-testid={`repurpose-error-${row.id}`}>{row.last_error}</p>}
              <div className="flex flex-wrap gap-2">
                {(row.status === 'draft' || row.status === 'disabled') && <Button size="sm" onClick={() => void act(row.id, 'activate')}>{t('Activate')}</Button>}
                {row.status === 'active' && <Button size="sm" variant="outline" onClick={() => void act(row.id, 'pause')}>{t('Pause')}</Button>}
                {row.status === 'paused' && <Button size="sm" onClick={() => void act(row.id, 'resume')}>{t('Resume')}</Button>}
                {(row.status === 'active' || row.status === 'paused') && <Button size="sm" variant="outline" onClick={() => void act(row.id, 'disable')}>{t('Turn off')}</Button>}
                <Button size="sm" variant="ghost" onClick={() => setOpened(opened === row.id ? null : row.id)}>{t('Videos')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setDeleting(row)}>{t('Delete')}</Button>
              </div>
              {opened === row.id && <ItemsList id={row.id} />}
            </li>
          ))}
        </ul>
      )}
      <NewRepurposeDialog open={creating} onOpenChange={setCreating} workspaceId={workspaceId} onCreated={() => void mutate()} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={open => !open && setDeleting(null)}
        title={t('Delete this repurpose?')}
        description={t('Its history is removed. The posts it already created stay.')}
        confirmText={t('Delete')}
        variant="destructive"
        onConfirm={async () => {
          const target = deleting;
          setDeleting(null);
          if (!target) return;
          try {
            await deleteRepurpose(target.id);
            await mutate();
          } catch (error) {
            toast.error(t(messageOf(error, 'Something went wrong.')));
          }
        }}
      />
    </div>
  );
}
