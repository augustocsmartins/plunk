/**
 * Which e-mails a user wants (TryPost `NotificationPreference`, `User::wantsEmailFor`). A user with no row gets every
 * e-mail; the account-disconnected switch also governs the "posts at risk" e-mail.
 */
import {prisma} from '../database/prisma.js';

export type NotificationType = 'post_published' | 'post_failed' | 'account_disconnected' | 'post_at_risk' | 'post_note_added' | 'collaboration' | 'post_ready' | 'mentioned_in_comment';

export const PREFERENCE_FIELDS = ['post_published', 'post_failed', 'account_disconnected', 'post_note_added', 'collaboration'] as const;
export type PreferenceField = (typeof PREFERENCE_FIELDS)[number];

export interface PreferenceRow {
  postPublished: boolean;
  postFailed: boolean;
  accountDisconnected: boolean;
  postNoteAdded: boolean;
  collaboration: boolean;
}

const COLUMN: Record<PreferenceField, keyof PreferenceRow> = {
  post_published: 'postPublished',
  post_failed: 'postFailed',
  account_disconnected: 'accountDisconnected',
  post_note_added: 'postNoteAdded',
  collaboration: 'collaboration',
};

export type PreferencesDto = Record<PreferenceField, boolean>;

export const toPreferencesDto = (row: PreferenceRow | null): PreferencesDto =>
  Object.fromEntries(PREFERENCE_FIELDS.map(field => [field, row ? row[COLUMN[field]] : true])) as PreferencesDto;

/** `User::wantsEmailFor`: post ready and mentions never e-mail; the rest follow the user's switches, on by default. */
export function wantsEmailFor(preference: PreferenceRow | null, type: NotificationType): boolean {
  switch (type) {
    case 'post_ready':
    case 'mentioned_in_comment':
      return false;
    case 'post_published':
      return preference?.postPublished ?? true;
    case 'post_failed':
      return preference?.postFailed ?? true;
    case 'account_disconnected':
    case 'post_at_risk':
      return preference?.accountDisconnected ?? true;
    case 'post_note_added':
      return preference?.postNoteAdded ?? true;
    case 'collaboration':
      return preference?.collaboration ?? true;
  }
}

export async function getPreferences(userId: string): Promise<PreferencesDto> {
  return toPreferencesDto(await prisma.notificationPreference.findUnique({where: {userId}}));
}

/** Creates the row with the defaults on first use, then applies only the fields received. */
export async function updatePreferences(userId: string, changes: Partial<PreferencesDto>): Promise<PreferencesDto> {
  const data = Object.fromEntries(Object.entries(changes).map(([field, value]) => [COLUMN[field as PreferenceField], value])) as Partial<PreferenceRow>;
  const row = await prisma.notificationPreference.upsert({where: {userId}, create: {userId, ...data}, update: data});
  return toPreferencesDto(row);
}
