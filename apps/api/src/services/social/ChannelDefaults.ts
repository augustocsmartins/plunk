import type {Prisma} from '@plunk/db';
import type {SocialPlatform} from '@plunk/types';
import {DEFAULT_POSTING_GOAL, generatePostingSchedule} from '@plunk/shared';

/** The time zone a channel starts in: Plunk keeps no time zone per user, so the owner picks one in the channel settings. */
export const DEFAULT_CHANNEL_TIMEZONE = 'UTC';

type Client = Pick<Prisma.TransactionClient, 'socialAccount'>;

/**
 * What a brand new channel starts with: the default time zone, a posting goal of three with a schedule that matches it,
 * and the position after every channel of the workspace. A reconnect never takes these, so a customised schedule, goal
 * and time zone, and the position, survive it.
 */
export async function newChannelDefaults(client: Client, workspaceId: string, platform: SocialPlatform) {
  const last = await client.socialAccount.aggregate({where: {workspaceId}, _max: {position: true}});
  return {
    timezone: DEFAULT_CHANNEL_TIMEZONE,
    postingGoal: DEFAULT_POSTING_GOAL,
    postingSchedule: generatePostingSchedule(platform, DEFAULT_POSTING_GOAL) as unknown as Prisma.InputJsonValue,
    position: last._max.position === null ? 0 : last._max.position + 1,
  };
}
