import type {SocialAccount} from '@plunk/db';
import type {PostCardLabel, PublishChannelHeader, WeekStartValue} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {NotFound} from '../../exceptions/index.js';
import {CHANNEL_SUMMARY_SELECT, channelSummary} from './PostCards.js';
import {currentWeek} from './PublishRange.js';

/** What the calendar, the board and the Publish page share: the page's channel, the channel filter list, the labels and the goal header. */

export type PageChannel = Pick<SocialAccount, 'id' | 'platform' | 'username' | 'displayName' | 'avatarUrl' | 'status' | 'timezone' | 'postingSchedule' | 'postingGoal'>;

/** The channel a page is scoped to; a channel of another workspace is a 404 (`ChannelController` route binding). */
export async function pageChannel(workspaceId: string, channelId: string | null): Promise<PageChannel | null> {
  if (channelId === null) return null;
  const channel = await prisma.socialAccount.findFirst({where: {id: channelId, workspaceId, status: {not: 'DISCONNECTED'}}, select: {...CHANNEL_SUMMARY_SELECT, postingGoal: true}});
  if (!channel) throw new NotFound('Social channel');
  return channel;
}

/** Every channel of the workspace in the sidebar order, the list the channel filter offers (empty on a channel page). */
export const workspaceChannels = (workspaceId: string): Promise<PageChannel[]> =>
  prisma.socialAccount.findMany({
    where: {workspaceId, status: {not: 'DISCONNECTED'}},
    select: {...CHANNEL_SUMMARY_SELECT, postingGoal: true},
    orderBy: [{position: 'asc'}, {createdAt: 'asc'}, {id: 'asc'}],
  });

export const workspaceLabels = async (workspaceId: string): Promise<PostCardLabel[]> =>
  prisma.workspaceLabel.findMany({where: {workspaceId, deletedAt: null}, orderBy: [{name: 'asc'}, {id: 'asc'}], select: {id: true, name: true, color: true}});

/** The channel's weekly goal and where the viewer's week stands (`BuildPostingGoalProgress::forChannel`): the week follows the channel's zone. */
export async function channelHeader(channel: PageChannel, weekStartsOn: WeekStartValue, now: Date = new Date()): Promise<PublishChannelHeader> {
  const {start, end} = currentWeek(channel.timezone, weekStartsOn, now);
  const [sentThisWeek, scheduledThisWeek] = await Promise.all([
    // Posts the network published, including those deleted there since (`scopeWentOut`).
    prisma.post.count({where: {socialAccountId: channel.id, publishStatus: {in: ['published', 'deleted']}, publishedAt: {gte: start, lt: end}}}),
    prisma.post.count({where: {socialAccountId: channel.id, status: 'scheduled', scheduledAt: {gt: now, lt: end}}}),
  ]);
  return {...channelSummary(channel), postingGoal: channel.postingGoal, sentThisWeek, scheduledThisWeek, hasGrid: channel.platform === 'INSTAGRAM'};
}
