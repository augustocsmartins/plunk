import type {Media, PrismaClient} from '@plunk/db';
import {
  type ChannelInfo,
  type Composition,
  type CompositionDestination,
  filled,
  isUuid,
  type MediaItemInput,
  onlyKnownMeta,
  type PostMeta,
  type SocialNetwork,
  validateComposition,
} from '@plunk/shared';
import type {PostQueuePosition} from '@plunk/types';

import {prisma} from '../../database/prisma.js';
import {type FieldError, ValidationError} from '../../exceptions/index.js';
import {ChannelPermissions} from '../social/ChannelPermissions.js';
import * as S3Service from '../S3Service.js';
import {fieldError, messageFor} from './PostErrors.js';
import {OWNER_META} from './PostMedia.js';
import {hasPostingSchedule, readSchedule} from './ReflowQueue.js';
import type {Db} from './QueueLock.js';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const SOURCE_FIELDS = ['source', 'source_meta'] as const;
const PLATFORM_LABELS: Record<string, string> = {INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', THREADS: 'Threads', TIKTOK: 'TikTok', YOUTUBE: 'YouTube', PINTEREST: 'Pinterest', TELEGRAM: 'Telegram'};

export interface ResolvedPostDestination {
  socialAccountId: string;
  network: SocialNetwork;
  contentType: string;
  content: string;
  meta: PostMeta;
  media: MediaItemInput[];
  /** Where item errors of this destination are keyed (`media`, or `destinations.{n}.media`). */
  mediaErrorKey: string;
}

export interface ResolvedComposition {
  status: 'draft' | 'scheduled' | 'publishing';
  scheduledAt: Date | null;
  queue: PostQueuePosition | null;
  queueSlot: Date | null;
  labelIds: string[];
  createdVia: 'web' | 'mcp' | 'api' | 'repurpose' | null;
  destinations: ResolvedPostDestination[];
}

export interface ResolveOptions {
  /** Stored media items of the post being replaced: they may pass through without a row (the post's own, a duplicate's). */
  existingMedia?: Json[];
  now?: Date;
  canManageAccounts?: boolean;
  /** Report errors under the post's own keys (`meta.title`, `content_type`) instead of `destinations.0.*`. */
  singlePost?: boolean;
}

const arrayOfRecords = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The item without what only describes it in the composer: compared to the stored items by their file. */
function comparableMedia(item: Json): string {
  const clean: Json = {...item};
  if (isRecord(clean.meta)) clean.meta = Object.fromEntries(Object.entries(clean.meta).filter(([key]) => !(OWNER_META as readonly string[]).includes(key)));
  const sorted = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(sorted) : isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
  return JSON.stringify(sorted(Object.fromEntries(Object.entries(clean).filter(([, value]) => value !== null && !(Array.isArray(value) && value.length === 0)))));
}

/** Rows a save in this workspace may use: owned by a post or idea, or a temporary upload (`ResolveWorkspaceMedia`). */
export async function resolveWorkspaceMedia(db: Db | PrismaClient, workspaceId: string, ids: string[]): Promise<Map<string, Media>> {
  if (ids.length === 0) return new Map();
  const rows = await db.media.findMany({
    where: {workspaceId, id: {in: [...new Set(ids)]}, OR: [{postId: {not: null}}, {ideaId: {not: null}}, {uploadToken: {not: null}}]},
  });
  return new Map(rows.map(row => [row.id, row]));
}

/** The meta with the media of its thread replies replaced by the stored rows' own file data (the client cannot invent one). */
function withCanonicalReplyMedia(meta: Json, canonical: (items: Json[]) => Json[]): Json {
  if (!Array.isArray(meta.thread_replies)) return meta;
  return {...meta, thread_replies: meta.thread_replies.map(reply => (isRecord(reply) && Array.isArray(reply.media) ? {...reply, media: canonical(reply.media.filter(isRecord))} : reply))};
}

/** Alt text of a shared item reaches a destination's own copy when it has none (`inheritSharedAltText`). */
function canonicalItem(item: Json, asset: Media | undefined): Json {
  if (!asset || asset.path !== item.path || S3Service.publicUrlFor(asset.path) !== item.url) return item;
  const rowMeta = isRecord(asset.meta) ? Object.fromEntries(Object.entries(asset.meta).filter(([key]) => key !== 'copied_from' && key !== 'uploadedAt')) : {};
  const edits = Object.fromEntries(Object.entries(isRecord(item.meta) ? item.meta : {}).filter(([key]) => (OWNER_META as readonly string[]).includes(key)));
  const meta = {...rowMeta, ...edits};
  const canonical: Json = {
    id: asset.id, path: asset.path, url: S3Service.publicUrlFor(asset.path), type: asset.type, mime_type: asset.mimeType,
    original_filename: asset.originalFilename, size: Number(asset.size), ...(Object.keys(meta).length > 0 ? {meta} : {}),
  };
  for (const field of SOURCE_FIELDS) if (field in item) canonical[field] = item[field];
  if (filled(item.upload_token)) canonical.upload_token = item.upload_token;
  return canonical;
}

/**
 * Validates a whole composition and resolves everything a write needs (TryPost `PostCompositionValidator::validate`):
 * the shape, the channels and labels of the workspace, the media against its stored rows, then the shared rules
 * (`validateComposition`) for schedule, content types, meta, text and media. Throws a 422 with every field error.
 */
export async function resolveComposition(workspaceId: string, input: Json, options: ResolveOptions = {}): Promise<ResolvedComposition> {
  const errors: FieldError[] = [];
  const add = (field: string, code: string): void => void errors.push(fieldError(field, code));
  const now = options.now ?? new Date();

  const status = input.status;
  if (typeof input.content !== 'undefined' && input.content !== null && typeof input.content !== 'string') add('content', 'validation.string');
  if (typeof input.media !== 'undefined' && !Array.isArray(input.media)) add('media', 'validation.array');
  if (!Array.isArray(input.destinations) || input.destinations.length < 1) add('destinations', 'validation.min.array');
  if (typeof input.label_ids !== 'undefined' && !Array.isArray(input.label_ids)) add('label_ids', 'validation.array');
  for (const key of ['scheduled_at', 'queue', 'queue_slot'] as const) {
    if (input[key] !== undefined && input[key] !== null && typeof input[key] !== 'string') add(key, key === 'queue' ? 'validation.in' : 'validation.date');
  }
  const rawDestinations = arrayOfRecords(input.destinations);
  if (Array.isArray(input.destinations) && rawDestinations.length !== input.destinations.length) add('destinations', 'validation.array');
  rawDestinations.forEach((destination, index) => {
    if (!isUuid(destination.social_account_id)) add(`destinations.${index}.social_account_id`, destination.social_account_id ? 'validation.uuid' : 'validation.required');
    if (destination.content_type !== undefined && destination.content_type !== null && typeof destination.content_type !== 'string') add(`destinations.${index}.content_type`, 'validation.in');
    if (destination.meta !== undefined && !isRecord(destination.meta)) add(`destinations.${index}.meta`, 'validation.array');
    if (destination.content !== undefined && destination.content !== null && typeof destination.content !== 'string') add(`destinations.${index}.content`, 'validation.string');
    if (destination.media !== undefined && !Array.isArray(destination.media)) add(`destinations.${index}.media`, 'validation.array');
  });
  if (errors.length > 0) return fail(errors, options);

  const labelIds = Array.isArray(input.label_ids) ? (input.label_ids as unknown[]).map(String) : [];
  labelIds.forEach((id, index) => {
    if (!isUuid(id)) add(`label_ids.${index}`, 'validation.uuid');
  });
  if (errors.length === 0 && labelIds.length > 0) {
    const found = await prisma.workspaceLabel.findMany({where: {id: {in: labelIds}, workspaceId, deletedAt: null}, select: {id: true}});
    const known = new Set(found.map(label => label.id));
    labelIds.forEach((id, index) => {
      if (!known.has(id)) add(`label_ids.${index}`, 'validation.exists');
    });
  }

  const accountIds = [...new Set(rawDestinations.map(destination => String(destination.social_account_id)).filter(isUuid))];
  const accounts = await prisma.socialAccount.findMany({where: {workspaceId, id: {in: accountIds}}});
  const byId = new Map(accounts.map(account => [account.id, account]));
  const channels = new Map<string, ChannelInfo>(
    accounts.map(account => {
      const subject = {platform: account.platform, metaLogin: account.metaLogin, scopes: account.scopes};
      return [
        account.id,
        {
          id: account.id,
          network: account.platform as SocialNetwork,
          metaLogin: account.metaLogin === 'UNIFIED' ? 'FACEBOOK' : 'INSTAGRAM',
          hasPostingSchedule: hasPostingSchedule({schedule: readSchedule(account.postingSchedule)}),
          repliesEnabled: ChannelPermissions.permits(subject, 'thread_replies'),
        } satisfies ChannelInfo,
      ];
    }),
  );

  // Media items that name a stored row are replaced by the row's own file data (the client cannot invent one).
  const sharedMedia = arrayOfRecords(input.media);
  const replyMediaOf = (meta: unknown): Json[] => (isRecord(meta) && Array.isArray(meta.thread_replies) ? meta.thread_replies.flatMap(reply => (isRecord(reply) ? arrayOfRecords(reply.media) : [])) : []);
  const ids = [...sharedMedia, ...rawDestinations.flatMap(destination => [...arrayOfRecords(destination.media), ...replyMediaOf(destination.meta)])].map(item => item.id).filter(isUuid);
  const assets = await resolveWorkspaceMedia(prisma, workspaceId, ids);
  const canonical = (items: Json[]): Json[] => items.map(item => canonicalItem(item, typeof item.id === 'string' ? assets.get(item.id) : undefined));

  const composition: Composition = {
    status: String(status ?? ''),
    content: (input.content as string | null | undefined) ?? undefined,
    media: canonical(sharedMedia) as MediaItemInput[],
    scheduled_at: (input.scheduled_at as string | null | undefined) ?? null,
    queue: (input.queue as string | null | undefined) ?? null,
    queue_slot: (input.queue_slot as string | null | undefined) ?? null,
    label_ids: labelIds,
    destinations: rawDestinations.map((destination): CompositionDestination => ({
      social_account_id: String(destination.social_account_id),
      content_type: (destination.content_type as string | null | undefined) ?? null,
      ...(destination.content !== undefined ? {content: destination.content as string | null} : {}),
      meta: isRecord(destination.meta) ? withCanonicalReplyMedia(onlyKnownMeta(destination.meta), canonical) : {},
      ...(destination.media !== undefined ? {media: canonical(arrayOfRecords(destination.media)) as MediaItemInput[]} : {}),
    })),
  };

  const result = validateComposition(composition, channels, now);
  for (const violation of result.errors) add(violation.field, violation.code);

  // Every media item must stand for a stored row of the workspace, unless it is one the post already stores.
  const existing = new Set((options.existingMedia ?? []).map(comparableMedia));
  const resolved = result.destinations.map((destination, index): ResolvedPostDestination => {
    const own = rawDestinations[index]!.media !== undefined;
    const mediaErrorKey = own ? `destinations.${index}.media` : 'media';
    destination.media.forEach((item, position) => {
      if (existing.has(comparableMedia(item as Json))) return;
      const asset = typeof item.id === 'string' ? assets.get(item.id) : undefined;
      if (!asset || asset.path !== item.path) add(`${mediaErrorKey}.${position}.id`, !asset && filled(item.upload_token) ? 'posts.errors.media_expired' : 'validation.exists');
      else if (S3Service.publicUrlFor(asset.path) !== item.url) add(`${mediaErrorKey}.${position}.url`, 'validation.in');
    });
    return {socialAccountId: destination.social_account_id, network: destination.network, contentType: destination.content_type, content: destination.content, meta: destination.meta, media: destination.media, mediaErrorKey};
  });

  // A reply's media stands for a stored row of the workspace too, so a file that is gone fails on that reply item.
  resolved.forEach((destination, index) => {
    const replies = Array.isArray(destination.meta.thread_replies) ? destination.meta.thread_replies : [];
    replies.forEach((reply, replyIndex) => {
      arrayOfRecords(isRecord(reply) ? reply.media : []).forEach((item, position) => {
        const asset = typeof item.id === 'string' ? assets.get(item.id) : undefined;
        const key = `destinations.${index}.meta.thread_replies.${replyIndex}.media.${position}`;
        if (!asset || asset.path !== item.path) add(`${key}.id`, !asset && filled(item.upload_token) ? 'posts.errors.media_expired' : 'validation.exists');
        else if (S3Service.publicUrlFor(asset.path) !== item.url) add(`${key}.url`, 'validation.in');
      });
    });
  });

  if (status !== 'draft') {
    resolved.forEach((destination, index) => {
      const account = byId.get(destination.socialAccountId);
      if (!account) return;
      const uses: Array<'publish' | 'thread_replies'> = ['publish'];
      if (Array.isArray(destination.meta.thread_replies) && destination.meta.thread_replies.length > 0) uses.push('thread_replies');
      const blocked = ChannelPermissions.blockingFeature({platform: account.platform, metaLogin: account.metaLogin, scopes: account.scopes}, uses);
      const formatField = `destinations.${index}.meta.thread_replies`;
      if (blocked === 'thread_replies' && errors.some(error => error.field === formatField || error.field.startsWith(`${formatField}.`))) return;
      if (blocked) {
        const label = PLATFORM_LABELS[account.platform] ?? account.platform;
        errors.push({
          field: `destinations.${index}.${blocked === 'thread_replies' ? 'meta.thread_replies' : 'social_account_id'}`,
          message: ChannelPermissions.reconnectMessage(label, blocked, options.canManageAccounts ?? true),
          code: `reconnect.${blocked}`,
        });
      }
    });
  }

  if (errors.length > 0) return fail(dedupe(errors), options);
  const valid = (value: string): value is 'draft' | 'scheduled' | 'publishing' => value === 'draft' || value === 'scheduled' || value === 'publishing';
  if (!valid(composition.status)) return fail([fieldError('status', 'validation.in')], options);
  return {
    status: composition.status,
    scheduledAt: filled(composition.scheduled_at) ? new Date(composition.scheduled_at) : null,
    queue: filled(composition.queue) ? (composition.queue as PostQueuePosition) : null,
    queueSlot: filled(composition.queue_slot) ? new Date(composition.queue_slot) : null,
    labelIds,
    createdVia: (['web', 'mcp', 'api', 'repurpose'] as const).find(via => via === input.created_via) ?? null,
    destinations: resolved,
  };
}

function dedupe(errors: FieldError[]): FieldError[] {
  const seen = new Set<string>();
  return errors.filter(error => !seen.has(`${error.field}|${error.code}`) && seen.add(`${error.field}|${error.code}`));
}

function fail(errors: FieldError[], options: ResolveOptions): never {
  const list = options.singlePost ? errors.map(error => ({...error, field: error.field.replace(/^destinations\.0\./, '')})) : errors;
  throw new ValidationError(list, list[0]?.message ?? messageFor('validation.required'));
}
