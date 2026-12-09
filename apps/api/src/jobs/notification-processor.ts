/** The `notifications` queue: the inbox entries (3 tries, 10 s apart) and the daily sweep of old entries. */
import type {SendNotificationJobData} from '@plunk/types';
import signale from 'signale';

import {pruneInAppNotifications, sendNotification} from '../services/notifications/Notifications.js';
import {registerStage6Handler} from './stage6-processors.js';

let registered = false;

export function registerNotificationHandlers(): void {
  if (registered) return;
  registered = true;
  registerStage6Handler('notifications', 'send', job => sendNotification(job.data as SendNotificationJobData));
  registerStage6Handler('notifications', 'retention-sweep', async () => {
    const removed = await pruneInAppNotifications();
    if (removed > 0) signale.info(`[NOTIFICATIONS] Removed ${removed} old inbox entries`);
  });
}

export function resetNotificationHandlers(): void {
  registered = false;
}
