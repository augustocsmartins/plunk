import type {PostCardDto, PostCardLabel, PostScheduleActionValue} from '@plunk/types';
import {createContext, useContext} from 'react';

import type {ApprovalChoice} from '../../../lib/publish/approvals';
import type {RecurrenceInput} from '../../../lib/publish/recurrence';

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
  /** Stage 6: whoever publishes directly may approve, reject and set a recurrence; a member who needs approval may only request, revert and stop one. */
  canApprove: boolean;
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
  /** Approves a pending post as asked, at a new time or now; it rejects when the server refuses so the dialog can say why. */
  approve: (post: PostCardDto, choice?: ApprovalChoice) => Promise<void>;
  reject: (post: PostCardDto) => Promise<void>;
  setRecurrence: (post: PostCardDto, rule: RecurrenceInput | null) => Promise<void>;
}

const noop = async (): Promise<void> => undefined;

export const defaultPostActions: PostActions = {
  workspaceId: '',
  timezone: 'UTC',
  labels: [],
  canCreatePost: true,
  canPublishDirectly: true,
  canManageAccounts: true,
  canApprove: true,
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
  approve: noop,
  reject: noop,
  setRecurrence: noop,
};

export const PostActionsContext = createContext<PostActions>(defaultPostActions);
export const usePostActions = (): PostActions => useContext(PostActionsContext);
