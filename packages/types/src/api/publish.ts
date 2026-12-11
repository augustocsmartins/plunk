import type {PostDto, PostPublishStatusValue, QueueTimelineDay} from './post.js';
import type {SocialChannelStatus, SocialPlatform} from './social.js';

/** Data of the Publish page, calendar, board and composer (TryPost `BuildPublishPageProps`, `BuildCalendarPageProps`, `BuildBoardPageProps`). */

export type PublishTab = 'queue' | 'drafts' | 'sent' | 'approvals';
export type CalendarView = 'days' | 'week' | 'month';
export type CalendarStatusFilter = 'all' | 'drafts' | 'scheduled' | 'sent';
/** Which kinds of card the calendar and the board list: posts, e-mail campaigns (read-only, decision D8) or both. */
export type CardTypeFilter = 'all' | 'post' | 'campaign';
export type BoardGroup = 'status' | 'tag' | 'channel';
export type WeekStartValue = 'monday' | 'sunday';

/** The filters every view reads from the query string. */
export interface PublishFiltersDto {
  labels: string[];
  untagged: boolean;
  channels: string[];
}

export interface PublishChannelSummary {
  id: string;
  platform: SocialPlatform;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  status: SocialChannelStatus;
  timezone: string;
  hasPostingSchedule: boolean;
}

/** The page header of a channel: its goal and where the viewer's week stands (`BuildPostingGoalProgress`). */
export interface PublishChannelHeader extends PublishChannelSummary {
  postingGoal: number | null;
  sentThisWeek: number;
  scheduledThisWeek: number;
  hasGrid: boolean;
}

export interface PostCardLabel {
  id: string;
  name: string;
  color: string;
}

/** A post as the cards of the pages read it: the author carries only what a card shows, never account data (`PostCardPrivacyTest`). */
export interface PostCardDto extends PostDto {
  type: 'post';
  labels: PostCardLabel[];
  socialAccount: PublishChannelSummary | null;
  author: {id: string; email: string} | null;
  /** The member who asked for approval of a pending post (the author when nobody else did). */
  approvalRequester?: {id: string; email: string} | null;
  groupPostsCount: number;
  canDelete: boolean;
  retryAt: string | null;
  /** A failed post with a channel that "Try again" may queue (not one whose Instagram comment is unconfirmed and was never published). */
  canRetry: boolean;
  /** The retry first asks the user to confirm the first comment is missing on Instagram. */
  retryAsksCommentCheck: boolean;
  failure: {category: string | null; failedAt: string | null} | null;
  instagramCommentSkipped: boolean;
  /** A Facebook video kept Facebook's own cover instead of the one picked for it (the post is published). */
  facebookCoverWarning: boolean;
  /** Why YouTube kept its own thumbnail instead of the cover picked for the video (the post is published). */
  youtubeThumbnailWarning: 'forbidden' | 'daily_limit' | 'invalid_image' | 'failed' | null;
  /** The instant the calendar places the card at: when it went out for a sent post, else when it is scheduled. */
  calendarAt: string | null;
}

/** An e-mail campaign shown read-only next to the posts (decision D8): no dragging, no editing from the page. */
export interface CampaignCardDto {
  type: 'campaign';
  id: string;
  name: string;
  subject: string;
  status: 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED';
  scheduledFor: string | null;
  sentAt: string | null;
  calendarAt: string | null;
  totalRecipients: number;
}

export type CalendarCard = PostCardDto | CampaignCardDto;

export interface CursorPage<T> {
  data: T[];
  /** Pass it back as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
}

export interface CalendarSlot {
  at: string;
  channelId: string;
  /** Whether a queued post may take the slot (it lies inside the queue window). */
  queueable: boolean;
}

export interface CalendarPageDto {
  scope: 'all' | 'channel';
  channel: PublishChannelHeader | null;
  view: CalendarView;
  currentDay: string;
  currentWeekStart: string;
  currentMonth: string;
  displayTimezone: string;
  weekStartsOn: WeekStartValue;
  /** Cards by day of the display time zone (`YYYY-MM-DD`). */
  posts: Record<string, CalendarCard[]>;
  labels: PostCardLabel[];
  filters: PublishFiltersDto & {status: CalendarStatusFilter; type: CardTypeFilter};
  filterAccounts: PublishChannelSummary[];
  /** Only with `undated=1`. */
  undatedDrafts?: CursorPage<PostCardDto>;
  /** Only with `slots=1`: the free posting times of the visible range by day. */
  slots?: Record<string, CalendarSlot[]>;
}

export interface PublishQueueDto {
  days: QueueTimelineDay[];
  pending: PostCardDto[];
  publishing: PostCardDto[];
  queueDays: number;
  maxQueueDays: number;
}

export interface PublishPageDto {
  scope: 'all' | 'channel';
  channel: PublishChannelHeader | null;
  tab: PublishTab;
  counts?: {queue: number; drafts: number; sent: number; approvals?: number};
  displayTimezone: string;
  labels?: PostCardLabel[];
  filters: PublishFiltersDto;
  filterAccounts?: PublishChannelSummary[];
  hasData?: boolean;
  hasQueueSlots?: boolean;
  queue?: PublishQueueDto;
  posts?: CursorPage<PostCardDto>;
  openPostDetails?: PostCardDto | null;
}

export type BoardColumnDefinition =
  | {key: string; type: 'status'}
  | {key: string; type: 'label'; label: PostCardLabel}
  | {key: 'untagged'; type: 'untagged'}
  | {key: string; type: 'channel'; channel: PublishChannelSummary};

export interface BoardColumnDto {
  posts: CursorPage<PostCardDto>;
  total: number;
  /** E-mail campaigns of the column (status grouping only, read-only). */
  campaigns?: CursorPage<CampaignCardDto> & {total: number};
}

export interface BoardPageDto {
  scope: 'all' | 'channel';
  channel: PublishChannelHeader | null;
  group: BoardGroup;
  groups: BoardGroup[];
  boardColumns: BoardColumnDefinition[];
  columns: Record<string, BoardColumnDto>;
  displayTimezone: string;
  labels: PostCardLabel[];
  filters: PublishFiltersDto & {type: CardTypeFilter};
  filterAccounts: PublishChannelSummary[];
  hasChannels: boolean;
}

/** `GET composer/channels/:accountId/taken-slots` (`ComposerTakenSlotsResource`): the instants already held on the channel, as UTC strings. */
export interface ComposerTakenSlotsDto {
  takenSlots: string[];
}

/** What the composer needs of a channel beyond its card: the schedule it posts on and its limits (`ComposerResource::make`, `PlatformConfigResource`). */
export interface ComposerChannelData {
  timezone: string;
  postingSchedule: unknown;
  hasPostingSchedule: boolean;
  /** Whether the network publishes (`NETWORKS_ENABLED`): Instagram only until each stage 5 network is turned on. */
  live: boolean;
  /** TikTok and Pinterest settings read the channel's own account data (creator info, boards): the composer waits for it before it enables them. */
  waitsForLiveData?: boolean;
  platformConfig: {
    platform: SocialPlatform;
    contentTypes: string[];
    maxContentLength: number;
    maxHashtags: number | null;
    altTextMaxLength: number | null;
    missingPermissions: Record<string, {message: string; memberMessage: string}>;
  };
}

export interface ComposerBundle {
  accounts: Record<string, ComposerChannelData>;
  labels: PostCardLabel[];
  signatures: Array<{id: string; name: string; content: string}>;
}

/** `GET composer`: the bundle only when the client's key is stale (`ComposerLiveDataResource`). */
export interface ComposerDataDto {
  composerKey: string;
  composer: ComposerBundle | null;
}

/** An Instagram audio asset as `GET .../instagram/audio` returns it and the composer stores it in `meta.audio` (`InstagramAudio::present`; snake case like the post meta). */
export interface InstagramAudioDto {
  id: string;
  type: string | null;
  title: string;
  artist: string | null;
  cover_url: string | null;
  duration_ms: number | null;
  preview_url: string | null;
}

export type {PostPublishStatusValue};

/** A workspace label as the labels list returns it; `postsCount` counts the posts that carry it (`withCount('posts')`). */
export interface LabelDto extends PostCardLabel {
  postsCount: number;
}

export interface SignatureDto {
  id: string;
  name: string;
  content: string;
}

/** `GET labels` and `GET signatures`: a keyset page plus whether the workspace has any row at all, independent of the search (`hasData`). */
export interface LibraryPageDto<T> extends CursorPage<T> {
  hasData: boolean;
  filters: {search: string};
}

export type TemplateVisibility = 'personal' | 'team';

/** A built-in template (TryPost `LibraryTemplate`), its copy already resolved to the reader's language. */
export interface LibraryTemplateDto {
  key: string;
  emoji: string;
  type: string;
  audiences: string[];
  format: string;
  goal: string;
  featured: boolean;
  title: string;
  description: string;
  body: string;
}

/** A template of the workspace (TryPost `PostTemplate` as the picker resource returns it). */
export interface PostTemplateDto {
  id: string;
  emoji: string | null;
  title: string;
  description: string | null;
  body: string;
  visibility: TemplateVisibility;
  author: string | null;
  canEdit: boolean;
  canChangeVisibility: boolean;
  createdAt: string | null;
}

/** `GET post-templates/picker`: the library, the team's and the reader's own templates (the first page of each, capped) and whether more exist. */
export interface TemplatePickerDto {
  library: LibraryTemplateDto[];
  team: PostTemplateDto[];
  personal: PostTemplateDto[];
  hasMore: {team: boolean; personal: boolean};
}

/** A label as an idea card and the editor show it. */
export interface IdeaLabelDto {
  id: string;
  name: string;
  color: string;
}

/** A stage (column) of the ideas board with how many ideas it holds under the current label filter. */
export interface IdeaStageDto {
  id: string;
  name: string;
  position: number;
  ideasCount: number;
}

/** An idea as a board or gallery card shows it: light, with the body cut to an excerpt in SQL (TryPost `IdeaCardResource`). */
export interface IdeaCardDto {
  id: string;
  title: string | null;
  excerpt: string;
  ideaStageId: string | null;
  cover: Record<string, unknown> | null;
  mediaCount: number;
  /** Link of the source image, shown as a preview when the idea has no file. */
  imageUrl: string | null;
  labels: IdeaLabelDto[];
  postId: string | null;
  emailCampaignId: string | null;
  createdAt: string;
}

/** The whole idea, for the editor (TryPost `IdeaResource`). */
export interface IdeaDto {
  id: string;
  title: string | null;
  body: string | null;
  ideaStageId: string | null;
  media: Array<Record<string, unknown>>;
  /** Link of the source image, when the idea has no file of its own (a preview, never stored). */
  imageUrl: string | null;
  labelIds: string[];
  labels: IdeaLabelDto[];
  postId: string | null;
  emailCampaignId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IdeaColumnDto {
  data: IdeaCardDto[];
  nextCursor: string | null;
}

export interface IdeaFiltersDto {
  stages: string[];
  labels: string[];
  untagged: boolean;
  unassigned: boolean;
}

/** `GET create/ideas`: the board (a first page of ten per column) or the gallery (newest first, a keyset page). */
export interface IdeasPageDto {
  view: 'board' | 'gallery';
  stages: IdeaStageDto[];
  unassignedCount: number;
  hasData: boolean;
  labels: IdeaLabelDto[];
  filters: IdeaFiltersDto;
  columns?: Record<string, IdeaColumnDto>;
  ideas?: IdeaColumnDto;
}

/** `GET create/templates`: the Templates page, by view (TryPost `BuildTemplatesPageProps`). */
export interface TemplatesPageDto {
  view: 'discover' | 'team' | 'personal';
  counts?: {discover: number; team: number; personal: number};
  filters: {search: string | null; types: string[]; audiences: string[]; formats: string[]; goals: string[]};
  facets: {types: string[]; audiences: string[]; formats: string[]; goals: string[]};
  library?: {featured: LibraryTemplateDto[]; rows: Array<{type: string; templates: LibraryTemplateDto[]; total: number}>} | {results: LibraryTemplateDto[]};
  templates?: {data: PostTemplateDto[]; nextCursor: string | null};
}
