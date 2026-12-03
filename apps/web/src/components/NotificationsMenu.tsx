import type {CursorPageDto, InAppNotificationDto} from '@plunk/types';
import {Button, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '@plunk/ui';
import {Bell} from 'lucide-react';
import {useState} from 'react';
import useSWR from 'swr';

import {useTranslation} from '../lib/i18n';
import {network} from '../lib/network';

/**
 * The notification inbox of the member (decision D6 of stage 6): the same notices that are e-mailed (post published or failed, channel disconnected,
 * posts at risk, notes, approvals), newest first. The count refreshes every minute; opening a notice marks it read and goes to its page.
 */
export function NotificationsMenu() {
  const {t} = useTranslation();
  const [open, setOpen] = useState(false);
  const {data: unread, mutate: refreshCount} = useSWR<{success: true; data: {count: number}}>('/users/@me/notifications/unread-count', {refreshInterval: 60_000});
  const {data: page, mutate: refreshList} = useSWR<CursorPageDto<InAppNotificationDto>>(open ? '/users/@me/notifications?limit=15' : null);
  const count = unread?.data.count ?? 0;

  const markRead = async (notification: InAppNotificationDto) => {
    if (notification.read_at === null) await network.fetch('POST', `/users/@me/notifications/${notification.id}/read`);
    await Promise.all([refreshCount(), refreshList()]);
  };

  const markAll = async () => {
    await network.fetch('POST', '/users/@me/notifications/read-all');
    await Promise.all([refreshCount(), refreshList()]);
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        data-testid="notifications-trigger"
        className="group flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-neutral-600 transition-colors hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <Bell className="h-5 w-5" />
        <span className="flex-1 text-left">{t('Notifications')}</span>
        {count > 0 && (
          <span data-testid="notifications-count" className="min-w-5 rounded-full bg-neutral-900 px-1.5 text-center text-[10px] font-semibold leading-5 text-white">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-80 p-0" data-testid="notifications-list">
        <div className="flex items-center justify-between border-b border-neutral-200 px-3 py-2">
          <span className="text-sm font-semibold text-neutral-900">{t('Notifications')}</span>
          {count > 0 && (
            <Button variant="ghost" size="sm" data-testid="notifications-read-all" onClick={() => void markAll()}>
              {t('Mark all as read')}
            </Button>
          )}
        </div>
        <ul className="max-h-96 overflow-y-auto">
          {page && page.data.length === 0 && <li className="px-3 py-6 text-center text-sm text-neutral-500">{t('No notifications yet')}</li>}
          {page?.data.map(notification => (
            <li key={notification.id} data-testid={`notification-${notification.id}`} className="border-b border-neutral-100 last:border-0">
              <a
                href={notification.url ?? '#'}
                onClick={() => void markRead(notification)}
                className={`block px-3 py-2 text-sm hover:bg-neutral-50 ${notification.read_at === null ? 'bg-neutral-50/60 font-medium text-neutral-900' : 'text-neutral-600'}`}
              >
                <span className="block">{notification.title}</span>
                {notification.body && <span className="block truncate text-xs font-normal text-neutral-500">{notification.body}</span>}
                <span className="block text-[11px] font-normal text-neutral-400">{new Date(notification.created_at).toLocaleString()}</span>
              </a>
            </li>
          ))}
        </ul>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
