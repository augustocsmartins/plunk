import type {PostCardDto, PostCardLabel, PostScheduleActionValue} from '@plunk/types';
import {createContext, useContext} from 'react';

/** What a card does to its post. The Publish page provides the real ones (network, toasts, reloads); the cards only ask. */
export interface PostActions {
  workspaceId: string;
  /** The zone the cards show times in. */
  timezone: string;
  /** The labels of the workspace, for each card's picker. */
  labels: PostCardLabel[];
  canCreatePost: boolean;
  canPublishDirectly: boolean;
  canManageAccounts: boolean;
  schedule: (post: PostCardDto, action: Exclude<PostScheduleActionValue, 'reschedule'>) => Promise<void>;
  duplicate: (post: PostCardDto) => Promise<void>;
  /** Queues a failed post to be published again; one whose Instagram comment is unconfirmed first asks the user to check it. */
  retry: (post: PostCardDto) => Promise<void>;
  remove: (post: PostCardDto) => void;
  edit: (post: PostCardDto) => void;
  /** Saves a card's labels; it rejects when the server refuses so the card can roll back. */
  setLabels: (postId: string, labelIds: string[]) => Promise<void>;
  shareLink: (post: PostCardDto) => void;
  copyLink: (post: PostCardDto) => void;
  loadGroup: (post: PostCardDto) => Promise<PostCardDto[]>;
  postingTimesHref: (channelId: string) => string;
}

const noop = async (): Promise<void> => undefined;

export const defaultPostActions: PostActions = {
  workspaceId: '',
  timezone: 'UTC',
  labels: [],
  canCreatePost: true,
  canPublishDirectly: true,
  canManageAccounts: true,
  schedule: noop,
  duplicate: noop,
  retry: noop,
  remove: () => undefined,
  edit: () => undefined,
  setLabels: noop,
  shareLink: () => undefined,
  copyLink: () => undefined,
  loadGroup: async () => [],
  postingTimesHref: channelId => `/settings?tab=social&channel=${encodeURIComponent(channelId)}`,
};

export const PostActionsContext = createContext<PostActions>(defaultPostActions);
export const usePostActions = (): PostActions => useContext(PostActionsContext);
