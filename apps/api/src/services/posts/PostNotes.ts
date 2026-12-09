import {extractNoteMentions, isSingleEmoji, NOTE_MAX_LENGTH, noteMentionsEveryone, noteParts, noteToPlainText, withoutMentionsOutside} from '@plunk/shared';
import {PostCollaborationEmail, postMailText} from '@plunk/email';
import type {PostNoteDto, PostNoteMentionableDto, PostNotesPageDto} from '@plunk/types';
import React from 'react';

import {DASHBOARD_URI} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {NotAllowed, NotFound, ValidationError} from '../../exceptions/index.js';
import {wantsEmailFor} from '../NotificationPreferences.js';
import {notify} from '../notifications/Notifications.js';
import {mailPlatformUser, postPreview} from '../publishing/PostNotifications.js';
import {approvalRequesterId, publishesDirectly} from './PostApproval.js';
import {fieldError, messageFor} from './PostErrors.js';
import {networkLabelOf, postDisplayName} from './PostPublication.js';

/** Notes per page of a thread, newest first (the app page size). */
export const NOTES_PAGE_SIZE = 20;

const NOTE_INCLUDE = {
  mentions: {select: {user: {select: {id: true, email: true}}}},
  reactions: {orderBy: [{createdAt: 'asc' as const}, {id: 'asc' as const}], select: {emoji: true, user: {select: {id: true, email: true}}}},
  user: {select: {id: true, email: true}},
};
type NoteRow = NonNullable<Awaited<ReturnType<typeof findNote>>>;

const findNote = (postId: string, noteId: string) => prisma.postNote.findFirst({where: {id: noteId, postId}, include: NOTE_INCLUDE});

/** Who hears about a note change; the realtime layer (and tests) subscribe. */
export type PostNoteChange = {postId: string; workspaceId: string; action: 'created' | 'updated' | 'deleted'; noteId: string};
const listeners = new Set<(change: PostNoteChange) => void>();
export const onPostNoteChange = (listener: (change: PostNoteChange) => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const broadcast = (change: PostNoteChange): void => listeners.forEach(listener => listener(change));

export interface NotePost {
  id: string;
  workspaceId: string;
  status: string;
  userId: string | null;
  approvalRequestedBy: string | null;
}

const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Loads the post for a viewer; a pending request of another member is not found for a member who needs approval. */
export async function notePostFor(workspaceId: string, postId: string, viewerId: string): Promise<NotePost> {
  const [post, membership] = await Promise.all([
    prisma.post.findFirst({where: {id: postId, workspaceId}, select: {id: true, workspaceId: true, status: true, userId: true, approvalRequestedBy: true}}),
    prisma.membership.findUnique({where: {userId_workspaceId: {userId: viewerId, workspaceId}}, select: {role: true, requiresApproval: true}}),
  ]);
  if (!membership) throw new NotFound('Workspace');
  if (!post) throw new NotFound('Post');
  if (post.status === 'pending_approval' && !publishesDirectly(membership) && approvalRequesterId(post) !== viewerId) throw new NotFound('Post');
  return post;
}

/**
 * The members who see the post's notes: every member of its workspace and, on a pending request, only the approvers and
 * the member who asked (`ListPostNoteAudience`). They are the people a note may mention and e-mail; the viewer is in the list
 * too. Sorted by name ignoring case and accents. Plunk members are named by their e-mail.
 */
export async function noteAudience(post: NotePost): Promise<Array<{id: string; email: string; notificationPreference: Awaited<ReturnType<typeof prisma.notificationPreference.findFirst>>}>> {
  const memberships = await prisma.membership.findMany({where: {workspaceId: post.workspaceId}, select: {role: true, requiresApproval: true, user: {select: {id: true, email: true, notificationPreference: true}}}});
  const pending = post.status === 'pending_approval';
  const requesterId = pending ? approvalRequesterId(post) : null;
  return memberships
    .filter(member => !pending || member.user.id === requesterId || publishesDirectly(member))
    .map(member => member.user)
    .sort((a, b) => (fold(a.email) < fold(b.email) ? -1 : fold(a.email) > fold(b.email) ? 1 : a.email < b.email ? -1 : a.email > b.email ? 1 : a.id < b.id ? -1 : 1));
}

export async function listMentionables(post: NotePost): Promise<PostNoteMentionableDto[]> {
  const [audience, workspace] = await Promise.all([noteAudience(post), prisma.workspace.findUnique({where: {id: post.workspaceId}, select: {timezone: true}})]);
  return audience.map(user => ({id: user.id, name: user.email, photoUrl: null, timezone: workspace?.timezone ?? 'UTC'}));
}

export function toNoteDto(note: NoteRow): PostNoteDto {
  const people = note.mentions.map(mention => ({id: mention.user.id, name: mention.user.email}));
  const byEmoji = new Map<string, Array<{id: string; name: string}>>();
  for (const reaction of note.reactions) byEmoji.set(reaction.emoji, [...(byEmoji.get(reaction.emoji) ?? []), {id: reaction.user.id, name: reaction.user.email}]);
  return {
    id: note.id,
    body: note.body,
    userId: note.userId,
    mentions: people,
    parts: noteParts(note.body, people),
    reactions: [...byEmoji].map(([emoji, users]) => ({emoji, count: users.length, users})),
    createdAt: note.createdAt.toISOString(),
    updatedAt: note.updatedAt.toISOString(),
    user: note.user ? {id: note.user.id, name: note.user.email, photoUrl: null} : null,
  };
}

/** One page of a thread, newest first, by cursor so notes added or deleted while it is open never shift it. `note` loads pages until that note is in (at most 10). */
export async function listNotes(post: NotePost, options: {cursor?: string | null; noteId?: string | null} = {}): Promise<PostNotesPageDto> {
  const wanted = options.noteId && /^[0-9a-f-]{36}$/i.test(options.noteId) ? options.noteId.toLowerCase() : null;
  const highlighted = wanted ? await prisma.postNote.findFirst({where: {id: wanted, postId: post.id}, select: {id: true}}) : null;
  let cursor = decodeCursor(options.cursor ?? null);
  const data: PostNoteDto[] = [];
  let nextCursor: string | null = null;
  for (let page = 0; page < 10; page++) {
    const rows: NoteRow[] = await prisma.postNote.findMany({
      where: {postId: post.id, ...(cursor ? {OR: [{createdAt: {lt: cursor.at}}, {createdAt: cursor.at, id: {lt: cursor.id}}]} : {})},
      include: NOTE_INCLUDE,
      orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
      take: NOTES_PAGE_SIZE + 1,
    });
    const slice = rows.slice(0, NOTES_PAGE_SIZE);
    data.push(...slice.map(toNoteDto));
    const last = slice.at(-1);
    nextCursor = rows.length > NOTES_PAGE_SIZE && last ? encodeCursor(last.createdAt, last.id) : null;
    cursor = nextCursor ? decodeCursor(nextCursor) : null;
    if (!highlighted || nextCursor === null || data.some(note => note.id === highlighted.id)) break;
  }
  return {data, nextCursor, highlightedNoteId: highlighted && data.some(note => note.id === highlighted.id) ? highlighted.id : null};
}

const encodeCursor = (at: Date, id: string): string => Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
function decodeCursor(value: string | null): {at: Date; id: string} | null {
  if (!value) return null;
  const [at, id] = Buffer.from(value, 'base64url').toString().split('|');
  const date = new Date(at ?? '');
  return id && !Number.isNaN(date.getTime()) ? {at: date, id} : null;
}

function validBody(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw new ValidationError([fieldError('body', value === undefined || value === null || value === '' || (typeof value === 'string' && value.trim() === '') ? 'validation.required' : 'validation.string')], messageFor('validation.required'));
  if ([...value].length > NOTE_MAX_LENGTH) throw new ValidationError([{field: 'body', message: messageFor('notes.errors.too_long'), code: 'notes.errors.too_long'}], messageFor('notes.errors.too_long'));
  return value;
}

type Audience = Awaited<ReturnType<typeof noteAudience>>;

const mentionedIn = (body: string, audience: Audience): Audience => {
  if (noteMentionsEveryone(body)) return audience;
  const ids = extractNoteMentions(body);
  return audience.filter(member => ids.includes(member.id));
};

async function sendNoteMail(member: Audience[number], note: NoteRow, postId: string, author: {email: string}, kind: 'post_note_added' | 'post_note_mentioned', audience: Audience): Promise<void> {
  if (!wantsEmailFor(member.notificationPreference, 'post_note_added')) return;
  // A note deleted before its e-mail goes out is dropped, not failed.
  const fresh = await prisma.postNote.findUnique({where: {id: note.id}, select: {id: true}});
  const post = await prisma.post.findUnique({where: {id: postId}, include: {socialAccount: {select: {displayName: true, username: true}}, workspace: {select: {name: true}}}});
  if (!fresh || !post) return;
  await notify({type: 'post_note_added', userId: member.id, subjectId: note.id, data: {kind}});
  const people = audience.map(user => ({id: user.id, name: user.email}));
  const search = new URLSearchParams();
  if (post.socialAccountId) search.set('channel', post.socialAccountId);
  search.set('post', post.id);
  search.set('note', note.id);
  const tab = post.status === 'pending_approval' ? 'approvals' : post.status === 'draft' ? 'drafts' : post.status === 'scheduled' || post.status === 'publishing' ? 'queue' : 'sent';
  const element = React.createElement(PostCollaborationEmail, {
    kind,
    replacements: {author: author.email, workspace: post.workspace.name},
    channelName: postDisplayName(post) ?? '',
    networkLabel: networkLabelOf(post.platform),
    preview: postPreview(post),
    noteText: noteToPlainText(note.body, people, postMailText('en', 'post_note.everyone'), postMailText('en', 'post_note.unknown')),
    url: `${DASHBOARD_URI}/publish/${tab}?${search.toString()}`,
  });
  await mailPlatformUser(member.email, postMailText('en', `${kind}.subject`, {author: author.email}), element);
}

/** `NotifyPostNoteRecipients::created`: mentioned people get the mention e-mail instead; the post's other participants get the note e-mail. */
async function notifyCreated(note: NoteRow, post: NotePost, author: {id: string; email: string}, audience: Audience): Promise<void> {
  const recipients = audience.filter(member => member.id !== author.id);
  const mentioned = mentionedIn(note.body, recipients);
  const writers = await prisma.postNote.findMany({where: {postId: post.id, userId: {not: null}}, distinct: ['userId'], select: {userId: true}});
  const participants = new Set<string>([...writers.map(row => row.userId!), ...(post.userId ? [post.userId] : []), ...(approvalRequesterId(post) ? [approvalRequesterId(post)!] : [])]);
  for (const member of mentioned) await sendNoteMail(member, note, post.id, author, 'post_note_mentioned', audience);
  for (const member of recipients.filter(item => !mentioned.includes(item) && participants.has(item.id))) await sendNoteMail(member, note, post.id, author, 'post_note_added', audience);
}

/** `NotifyPostNoteRecipients::edited`: an edit only e-mails the people it adds as mentions. */
async function notifyEdited(note: NoteRow, post: NotePost, author: {id: string; email: string}, previousBody: string, audience: Audience): Promise<void> {
  const recipients = audience.filter(member => member.id !== author.id);
  const before = new Set(mentionedIn(previousBody, recipients).map(member => member.id));
  for (const member of mentionedIn(note.body, recipients).filter(item => !before.has(item.id))) await sendNoteMail(member, note, post.id, author, 'post_note_mentioned', audience);
}

async function actorOf(userId: string) {
  return prisma.user.findUniqueOrThrow({where: {id: userId}, select: {id: true, email: true}});
}

export async function createNote(post: NotePost, authorId: string, input: {body?: unknown}): Promise<PostNoteDto> {
  const body = validBody(input.body);
  const audience = await noteAudience(post);
  const clean = withoutMentionsOutside(body, audience.map(member => member.id));
  const created = await prisma.$transaction(async tx => {
    const row = await tx.postNote.create({data: {postId: post.id, userId: authorId, body: clean}});
    const ids = extractNoteMentions(clean);
    if (ids.length > 0) await tx.postNoteMention.createMany({data: ids.map(userId => ({postNoteId: row.id, userId}))});
    return row;
  });
  const note = (await findNote(post.id, created.id))!;
  await notifyCreated(note, post, await actorOf(authorId), audience);
  broadcast({postId: post.id, workspaceId: post.workspaceId, action: 'created', noteId: note.id});
  return toNoteDto(note);
}

async function ownNote(post: NotePost, noteId: string, userId: string): Promise<NoteRow> {
  const note = /^[0-9a-f-]{36}$/i.test(noteId) ? await findNote(post.id, noteId) : null;
  if (!note) throw new NotFound('Note');
  if (note.userId !== userId) throw new NotAllowed('Only the author can change this note.');
  return note;
}

export async function updateNote(post: NotePost, noteId: string, userId: string, input: {body?: unknown}): Promise<PostNoteDto> {
  const note = await ownNote(post, noteId, userId);
  const body = validBody(input.body);
  const audience = await noteAudience(post);
  const clean = withoutMentionsOutside(body, audience.map(member => member.id));
  await prisma.$transaction(async tx => {
    await tx.postNote.update({where: {id: note.id}, data: {body: clean}});
    await tx.postNoteMention.deleteMany({where: {postNoteId: note.id}});
    const ids = extractNoteMentions(clean);
    if (ids.length > 0) await tx.postNoteMention.createMany({data: ids.map(id => ({postNoteId: note.id, userId: id}))});
  });
  const fresh = (await findNote(post.id, note.id))!;
  await notifyEdited(fresh, post, await actorOf(userId), note.body, audience);
  broadcast({postId: post.id, workspaceId: post.workspaceId, action: 'updated', noteId: note.id});
  return toNoteDto(fresh);
}

export async function deleteNote(post: NotePost, noteId: string, userId: string): Promise<void> {
  const note = await ownNote(post, noteId, userId);
  await prisma.postNote.delete({where: {id: note.id}});
  broadcast({postId: post.id, workspaceId: post.workspaceId, action: 'deleted', noteId: note.id});
}

export async function showNote(post: NotePost, noteId: string): Promise<PostNoteDto> {
  const note = /^[0-9a-f-]{36}$/i.test(noteId) ? await findNote(post.id, noteId) : null;
  if (!note) throw new NotFound('Note');
  return toNoteDto(note);
}

function validEmoji(value: unknown): string {
  if (!isSingleEmoji(value)) throw new ValidationError([{field: 'emoji', message: messageFor('notes.errors.invalid_emoji'), code: 'notes.errors.invalid_emoji'}], messageFor('notes.errors.invalid_emoji'));
  return value;
}

/** Reacts with an emoji; reacting again with the same one changes nothing (one per member and emoji). */
export async function addReaction(post: NotePost, noteId: string, userId: string, emoji: unknown): Promise<PostNoteDto> {
  const value = validEmoji(emoji);
  const note = /^[0-9a-f-]{36}$/i.test(noteId) ? await findNote(post.id, noteId) : null;
  if (!note) throw new NotFound('Note');
  const result = await prisma.postNoteReaction.createMany({data: [{postNoteId: note.id, userId, emoji: value}], skipDuplicates: true});
  if (result.count > 0) broadcast({postId: post.id, workspaceId: post.workspaceId, action: 'updated', noteId: note.id});
  return toNoteDto((await findNote(post.id, note.id))!);
}

/** Takes back a reaction; one you do not have changes nothing. */
export async function removeReaction(post: NotePost, noteId: string, userId: string, emoji: unknown): Promise<PostNoteDto> {
  const value = validEmoji(emoji);
  const note = /^[0-9a-f-]{36}$/i.test(noteId) ? await findNote(post.id, noteId) : null;
  if (!note) throw new NotFound('Note');
  const result = await prisma.postNoteReaction.deleteMany({where: {postNoteId: note.id, userId, emoji: value}});
  if (result.count > 0) broadcast({postId: post.id, workspaceId: post.workspaceId, action: 'updated', noteId: note.id});
  return toNoteDto((await findNote(post.id, note.id))!);
}
