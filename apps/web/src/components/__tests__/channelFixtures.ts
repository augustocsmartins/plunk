import {emptySchedule, scheduleWithTime} from '@plunk/shared';
import type {ChannelSettingsDto, PostingDay, SocialChannelDto} from '@plunk/types';

/** A connected TikTok channel with a Monday and Wednesday posting time; override anything. */
export function makeChannel(overrides: Partial<SocialChannelDto> = {}): SocialChannelDto {
  return {
    id: 'channel-1', platform: 'TIKTOK', platformUserId: 'tt-1', username: 'studio_tt', displayName: 'Studio TikTok', avatarUrl: null,
    status: 'CONNECTED', connectedAt: '2026-10-30T12:00:00Z', tokenExpiresAt: '2026-12-29T12:00:00Z', lastVerifiedAt: '2026-11-29T12:00:00Z',
    webhookSubscribed: false, capabilities: {refresh: true, webhooks: false, publish: true, insights: true},
    automation: {mode: 'OFF', available: false, draining: false, activatedAt: null},
    timezone: 'UTC', postingGoal: 3, postingSchedule: scheduleWithTime(scheduleWithTime(emptySchedule(), 1, '09:00'), 3, '18:30'), position: 0,
    missingPermissions: {},
    ...overrides,
  };
}

export const slotTotal = (schedule: PostingDay[] | null) => (schedule ?? []).reduce((total, day) => total + (day.enabled ? day.times.length : 0), 0);

export function settingsOf(channel: SocialChannelDto, channels: SocialChannelDto[]): ChannelSettingsDto {
  return {
    channel,
    otherChannels: channels.filter(other => other.id !== channel.id && other.postingSchedule).map(other => ({
      id: other.id, platform: other.platform, displayName: other.displayName, username: other.username, avatarUrl: other.avatarUrl, slotCount: slotTotal(other.postingSchedule),
    })),
  };
}
