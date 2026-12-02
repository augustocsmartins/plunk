import type {SocialChannelDto, SocialPlatform} from '@plunk/types';
import {AtSign, CalendarClock, ChevronDown, Facebook, GripVertical, Instagram, Music2, Pin, Plus, Send, Settings, Youtube} from 'lucide-react';
import Link from 'next/link';
import {useRouter} from 'next/router';
import {useEffect, useRef, useState} from 'react';
import useSWR from 'swr';
import {toast} from 'sonner';

import {avatarGradient} from '../lib/avatar';
import {useActiveWorkspace} from '../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../lib/hooks/useConfig';
import {useSocialChannels} from '../lib/hooks/useSocialChannels';
import {useUser} from '../lib/hooks/useUser';
import {type ChannelDragPreview, useChannelOrder} from '../lib/channelOrder';
import {useTranslation} from '../lib/i18n';
import {usePublishView} from '../lib/publishView';
import {openPostComposer} from './publish/composer/composerStore';

const SETTINGS_HREF = '/settings?tab=social';

const PLATFORM_ICON: Record<SocialPlatform, React.ComponentType<{className?: string}>> = {
  INSTAGRAM: Instagram, FACEBOOK: Facebook, THREADS: AtSign, TIKTOK: Music2, YOUTUBE: Youtube, PINTEREST: Pin, TELEGRAM: Send,
};

const channelName = (channel: SocialChannelDto) => channel.displayName || (channel.username ? `@${channel.username}` : channel.platformUserId);

/** The channel's picture, or its initial on a colour of its own, with the network's mark on the corner (TryPost `ChannelAvatar`). */
function Avatar({channel, size = 28}: {channel: SocialChannelDto; size?: number}) {
  const Icon = PLATFORM_ICON[channel.platform] ?? Instagram;
  return (
    <span className="relative inline-flex shrink-0" style={{width: size, height: size}} data-testid={`sidebar-channel-avatar-${channel.id}`}>
      {channel.avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={channel.avatarUrl} alt="" referrerPolicy="no-referrer" className="size-full rounded-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center rounded-full text-[11px] font-semibold text-white" style={{background: avatarGradient(channel.id)}}>
          {channelName(channel).replace(/^@/, '').charAt(0).toUpperCase()}
        </span>
      )}
      <span className="absolute -bottom-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full bg-white text-neutral-700 ring-1 ring-neutral-200">
        <Icon className="size-2.5" />
      </span>
    </span>
  );
}

/** The connected channels in the sidebar (TryPost `NavChannels`): publish links, submenus, and for admins the order by drag. */
export function SidebarChannels({onNavigate}: {onNavigate?: () => void}) {
  const {t} = useTranslation();
  const router = useRouter();
  const {data: config} = useConfig();
  const {data: user} = useUser();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id ?? '';
  const enabled = !!config?.features.socialChannels?.enabled && !!workspaceId;
  const {channelPublishUrl} = usePublishView();
  const {data: members} = useSWR<{success: boolean; data: Array<{userId: string; role: string}>}>(enabled ? `/workspaces/${workspaceId}/members` : null, {revalidateOnFocus: false});
  const role = Array.isArray(members?.data) ? members.data.find(member => member.userId === user?.id)?.role : undefined;
  const canManage = role === 'OWNER' || role === 'ADMIN';
  const {channels: fetched, isLoading, error, mutate, reorder} = useSocialChannels(enabled ? workspaceId : '');
  const [override, setOverride] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const saving = useRef(false);
  const queued = useRef<string[] | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
  }, []);

  const saved = Array.isArray(fetched) ? fetched : [];
  const channels = override
    ? [...saved].sort((a, b) => (override.indexOf(a.id) + 1 || Number.MAX_SAFE_INTEGER) - (override.indexOf(b.id) + 1 || Number.MAX_SAFE_INTEGER))
    : saved;

  /** Shows the new order at once and saves it; a save in flight queues the latest order behind it, and a failure puts the saved order back. */
  function save(ids: string[]) {
    setOverride(ids);
    if (saving.current) {
      queued.current = ids;
      return;
    }
    saving.current = true;
    reorder(ids)
      .catch(() => {
        queued.current = null;
        toast.error(t('Could not reorder your channels. Try again.'));
        void mutate();
      })
      .finally(() => {
        saving.current = false;
        const next = queued.current;
        queued.current = null;
        if (next) save(next);
        else if (mounted.current) setOverride(null);
      });
  }

  const reorderable = canManage && channels.length > 1;
  const {dragPreview, listRef, beginPress, onHandleKeydown} = useChannelOrder({order: () => channels.map(channel => channel.id), onReorder: save});
  const dragged = dragPreview ? channels.find(channel => channel.id === dragPreview.channelId) ?? null : null;

  if (!enabled || isLoading || error) return null;

  const isCurrent = (channel: SocialChannelDto) => router.pathname.startsWith('/publish') && router.query.channel === channel.id;
  const isExpanded = (channel: SocialChannelDto) => expanded[channel.id] ?? isCurrent(channel);
  const entries = withPlaceholder(channels, dragPreview);
  const actionClass = 'rounded p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  const sublink = 'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&>svg]:size-4 [&>svg]:text-neutral-500';

  return (
    <section className="group/channels flex min-h-0 flex-1 flex-col px-3 pb-2" data-testid="sidebar-channels">
      <div className="relative flex items-center justify-between px-3 pb-1 pt-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-neutral-500" data-testid="sidebar-channels-label">
          {channels.length > 0 ? `${t('Channels')} · ${channels.length}` : canManage ? t('Connect channels') : t('Channels')}
        </p>
        {canManage && (
          <div className="flex items-center gap-0.5" data-testid="sidebar-channels-actions">
            <Link href={SETTINGS_HREF} onClick={onNavigate} className={actionClass} aria-label={t('Manage channels')} title={t('Manage channels')} data-testid="sidebar-channels-settings">
              <Settings className="size-4" />
            </Link>
            <Link href={`${SETTINGS_HREF}&connect=1`} onClick={onNavigate} className={actionClass} aria-label={t('Connect channel')} title={t('Connect channel')} data-testid="sidebar-channels-connect">
              <Plus className="size-4" />
            </Link>
          </div>
        )}
      </div>
      <ul ref={listRef} className="relative flex min-h-0 flex-col gap-1 overflow-y-auto pb-2" data-testid="sidebar-channels-list">
        {channels.length === 0 && (
          <li>
            {canManage ? (
              <Link href={`${SETTINGS_HREF}&connect=1`} onClick={onNavigate} className="flex items-center gap-2 rounded-md border border-dashed border-neutral-300 px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-50" data-testid="sidebar-channels-empty">
                <Plus className="size-4" />{t('Connect channel')}
              </Link>
            ) : (
              <p className="px-3 py-1.5 text-xs text-neutral-500" data-testid="sidebar-channels-empty">{t('No channels connected')}</p>
            )}
          </li>
        )}
        {entries.map(entry => {
          if (entry.channel === null) {
            return (
              <li key="placeholder" aria-hidden="true" className={`shrink-0 rounded-lg ${dragged ? '' : 'border border-dashed border-neutral-300 bg-neutral-100/60'}`}
                style={{height: dragPreview?.height ?? 0}} data-testid="sidebar-channel-placeholder">
                {dragged && (
                  <div className="flex h-9 items-center gap-2 rounded-lg bg-white px-2 shadow-md ring-1 ring-neutral-200" data-testid="sidebar-channel-placeholder-preview">
                    <Avatar channel={dragged} />
                    <span className="truncate text-sm">{channelName(dragged)}</span>
                  </div>
                )}
              </li>
            );
          }
          const channel = entry.channel;
          const lost = channel.status !== 'CONNECTED';
          const open = isExpanded(channel);
          const name = channelName(channel);
          return (
            <li key={channel.id} data-sortable-channel={reorderable ? channel.id : undefined} hidden={dragPreview?.channelId === channel.id}
              className="group/channel relative" data-testid={`sidebar-channel-row-${channel.id}`}>
              {reorderable && (
                <button type="button" onPointerDown={event => beginPress(event, channel.id)} onKeyDown={event => onHandleKeydown(event, channel.id)}
                  className="absolute -left-0.5 top-2 z-10 flex h-5 w-3.5 cursor-grab touch-none items-center justify-center rounded-sm text-neutral-400 opacity-0 outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing group-hover/channel:opacity-100 max-lg:hidden"
                  aria-label={t('Drag to reorder {name}', {name})} title={t('Drag to reorder {name}', {name})} data-testid={`sidebar-channel-handle-${channel.id}`}>
                  <GripVertical className="size-3.5" />
                </button>
              )}
              <Link href={channelPublishUrl(channel.id)} onClick={onNavigate} data-testid={`sidebar-channel-${channel.id}`}
                className={`flex h-9 items-center gap-2 rounded-lg py-1 pe-14 ps-3.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isCurrent(channel) ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                }`}>
                <Avatar channel={channel} />
                <span className="truncate" data-testid={`sidebar-channel-name-${channel.id}`}>{name}</span>
              </Link>
              {lost && (canManage ? (
                <Link href={SETTINGS_HREF} onClick={onNavigate} aria-label={t('Reconnect')} title={t('Reconnect this channel to keep publishing.')}
                  className="absolute left-1 top-0.5 z-10 size-2 rounded-full bg-red-500 ring-2 ring-white" data-testid={`sidebar-channel-${channel.id}-lost`} />
              ) : (
                <span title={t('Reconnect this channel to keep publishing.')} className="absolute left-1 top-0.5 z-10 size-2 rounded-full bg-red-500 ring-2 ring-white" data-testid={`sidebar-channel-${channel.id}-lost`} />
              ))}
              <div className="absolute right-1 top-1.5 flex items-center gap-0.5 lg:opacity-0 lg:transition-opacity lg:group-focus-within/channel:opacity-100 lg:group-hover/channel:opacity-100">
                <button type="button" className={actionClass} title={t('New post on this channel')} aria-label={t('New post on this channel')}
                  data-testid={`sidebar-channel-${channel.id}-new-post`} onClick={() => { onNavigate?.(); openPostComposer({socialAccountIds: [channel.id]}); }}>
                  <Plus className="size-4" />
                </button>
                <button type="button" className={actionClass} aria-label={t('{name} submenu', {name})} aria-expanded={open}
                  data-testid={`sidebar-channel-${channel.id}-toggle`} onClick={() => setExpanded(state => ({...state, [channel.id]: !open}))}>
                  <ChevronDown className={`size-4 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
                </button>
              </div>
              {open && (
                <ul className="ml-5 mt-1 space-y-0.5 border-l border-neutral-200 pl-2" data-testid={`sidebar-channel-${channel.id}-submenu`}>
                  <li>
                    <Link href={channelPublishUrl(channel.id)} onClick={onNavigate} className={sublink} data-testid={`sidebar-channel-${channel.id}-publish`}>
                      <CalendarClock />{t('Publish')}
                    </Link>
                  </li>
                  {canManage && (
                    <li>
                      <Link href={`${SETTINGS_HREF}&channel=${encodeURIComponent(channel.id)}`} onClick={onNavigate} className={sublink} data-testid={`sidebar-channel-${channel.id}-settings`}>
                        <Settings />{t('Channel settings')}
                      </Link>
                    </li>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type Entry = {channel: SocialChannelDto} | {channel: null};

/** The channels with the drop placeholder opened at the slot of the drag preview (the index counts the rows other than the dragged one). */
function withPlaceholder(channels: SocialChannelDto[], preview: ChannelDragPreview | null): Entry[] {
  const entries: Entry[] = channels.map(channel => ({channel}));
  if (!preview) return entries;
  const others = entries.filter(entry => entry.channel?.id !== preview.channelId);
  const anchor = others[preview.index];
  entries.splice(anchor ? entries.indexOf(anchor) : entries.length, 0, {channel: null});
  return entries;
}
