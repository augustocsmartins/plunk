/**
 * TryPost `ImportExternalPostsTest`, `ImportedPostActionsTest`, `PurgeImportedPostsTest` (block G3): publications made outside Plunk become posts of origin
 * network, a post of ours is linked and never imported twice, the match window and the dismissal rules hold. Decision of the user: the media of an
 * imported post is not downloaded; only references (`meta.imported`) are kept, so nothing here writes to the bucket.
 */
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import {EXTERNAL_POSTS_IMPORT_LIMIT, EXTERNAL_POSTS_MATCH_WINDOW_MINUTES} from '../../../app/constants.js';
import {contentTypeFromPublication, importedReferences, importExternalPosts} from '../ImportExternalPosts.js';
import {deletePost} from '../DeletePost.js';
import {PostEvents} from '../PostEvents.js';
import {purgeImportedPosts} from '../PurgeImportedPosts.js';
import * as S3Service from '../../S3Service.js';

const prisma = getPrismaClient();
const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000);

async function scene(platform = 'INSTAGRAM') {
  const {workspace, user} = await factories.createUserWithWorkspace();
  const account = await prisma.socialAccount.create({data: {workspaceId: workspace.id, platform, platformUserId: `u${Math.random().toString(36).slice(2)}`, username: 'acme', displayName: 'Acme', avatarUrl: 'https://cdn.example.com/a.png'}});
  return {workspace, user, account};
}

let seq = 0;
async function publication(account: {id: string; workspaceId: string; platform: string; platformUserId: string}, over: Record<string, unknown> = {}) {
  seq += 1;
  return prisma.analyticsPublication.create({
    data: {workspaceId: account.workspaceId, socialAccountId: account.id, socialAccountKey: account.id, network: account.platform.toLowerCase(), platformUserId: account.platformUserId, platform: account.platform.toLowerCase(), remoteId: `r${seq}${Math.random().toString(36).slice(2)}`, providerPublishedAt: ago(60), origin: 'external', contentType: 'image', availability: 'available', firstSeenAt: ago(60), lastSeenAt: ago(1), excerpt: 'Hello from the network', permalink: 'https://example.com/p/1', previewMetadata: {thumbnail_url: 'https://cdn.example.com/t.jpg'}, ...over} as never,
  });
}
const run = (account: Awaited<ReturnType<typeof scene>>['account']) => importExternalPosts(account);

beforeEach(() => void vi.restoreAllMocks());

describe('importExternalPosts', () => {
  it('creates a published post of origin network with the network data and only references to media', async () => {
    const put = vi.spyOn(S3Service, 'putObject');
    const {workspace, account} = await scene();
    const pub = await publication(account);
    const created = await run(account);
    expect(created).toHaveLength(1);
    const post = await prisma.post.findUniqueOrThrow({where: {id: created[0]!}});
    expect(post).toMatchObject({workspaceId: workspace.id, origin: 'network', status: 'published', publishStatus: 'published', userId: null, content: 'Hello from the network', socialAccountId: account.id, platform: 'INSTAGRAM', platformName: 'Acme', platformUsername: 'acme', platformPostId: pub.remoteId, platformUrl: 'https://example.com/p/1', contentType: 'instagram_feed', media: []});
    expect(post.publishedAt!.getTime()).toBe(pub.providerPublishedAt.getTime());
    expect(post.meta).toEqual({imported: {permalink: 'https://example.com/p/1', cover_url: 'https://cdn.example.com/t.jpg', content_type: 'image'}});
    expect((await prisma.analyticsPublication.findUniqueOrThrow({where: {id: pub.id}})).postId).toBe(post.id);
    expect(await prisma.media.count({where: {postId: post.id}})).toBe(0);
    expect(put).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run imports nothing and creates no duplicate', async () => {
    const {account} = await scene();
    await publication(account);
    expect(await run(account)).toHaveLength(1);
    expect(await run(account)).toHaveLength(0);
    expect(await prisma.post.count({where: {socialAccountId: account.id}})).toBe(1);
  });

  it.each([
    ['text', 'THREADS', 'threads_post'],
    ['video', 'INSTAGRAM', 'instagram_reel'],
    ['reel', 'INSTAGRAM', 'instagram_reel'],
    ['story', 'INSTAGRAM', 'instagram_story'],
    ['carousel', 'INSTAGRAM', 'instagram_feed'],
    ['image', 'FACEBOOK', 'facebook_post'],
    ['reel', 'FACEBOOK', 'facebook_reel'],
    ['video', 'TIKTOK', 'tiktok_video'],
    ['carousel', 'TIKTOK', 'tiktok_photo'],
    ['short', 'YOUTUBE', 'youtube_short'],
    ['video', 'YOUTUBE', 'youtube_video'],
    ['video', 'PINTEREST', 'pinterest_video_pin'],
    ['carousel', 'PINTEREST', 'pinterest_carousel'],
    ['image', 'PINTEREST', 'pinterest_pin'],
  ])('maps the publication type %s on %s to %s', (type, platform, expected) => {
    expect(contentTypeFromPublication(platform, type)).toBe(expected);
  });

  it('a poll without options is an ordinary post; with options it keeps them', async () => {
    expect(contentTypeFromPublication('THREADS', 'poll', false)).toBe('threads_post');
    const {account} = await scene('THREADS');
    await publication(account, {contentType: 'poll', providerMetadata: {poll: {options: ['a', 'b']}}});
    const [id] = await run(account);
    const post = await prisma.post.findUniqueOrThrow({where: {id: id!}});
    expect(post).toMatchObject({contentType: 'threads_poll', meta: expect.objectContaining({poll: {options: ['a', 'b']}})});
  });

  it('skips a publication already linked, dismissed, deleted on the network, too old, or of Telegram', async () => {
    const {user, account, workspace} = await scene();
    const linkedPost = await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, status: 'published'}});
    await publication(account, {postId: linkedPost.id});
    await publication(account, {postDismissedAt: new Date()});
    await publication(account, {availability: 'deleted'});
    await publication(account, {providerPublishedAt: new Date(NOW - 800 * 86_400_000)});
    expect(await run(account)).toHaveLength(0);
    const telegram = await scene('TELEGRAM');
    await publication(telegram.account);
    expect(await run(telegram.account)).toHaveLength(0);
  });

  it('only imports from the account asked, and never from another workspace', async () => {
    const a = await scene();
    const b = await scene();
    await publication(a.account);
    await publication(b.account);
    const created = await run(a.account);
    expect(created).toHaveLength(1);
    expect((await prisma.post.findUniqueOrThrow({where: {id: created[0]!}})).workspaceId).toBe(a.workspace.id);
    expect(await prisma.post.count({where: {workspaceId: b.workspace.id}})).toBe(0);
  });

  it('looks at the newest publications up to the limit, stories counted apart', async () => {
    const {account} = await scene();
    for (let i = 0; i < EXTERNAL_POSTS_IMPORT_LIMIT + 3; i++) await publication(account, {providerPublishedAt: ago(10 + i), excerpt: `post ${i}`});
    await publication(account, {contentType: 'story', excerpt: 'a story'});
    const created = await run(account);
    expect(created).toHaveLength(EXTERNAL_POSTS_IMPORT_LIMIT + 1);
    expect(await prisma.post.count({where: {socialAccountId: account.id, content: 'post 0'}})).toBe(1);
    expect(await prisma.post.count({where: {socialAccountId: account.id, content: `post ${EXTERNAL_POSTS_IMPORT_LIMIT + 2}`}})).toBe(0);
  });

  it('links to the post of ours that was published under the same remote id instead of importing it', async () => {
    const {user, account, workspace} = await scene('FACEBOOK');
    const ours = await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, status: 'published', publishStatus: 'published', platformPostId: 'fb-1', publishedAt: ago(30)}});
    const pub = await publication(account, {remoteId: 'fb-1'});
    expect(await run(account)).toHaveLength(0);
    expect((await prisma.analyticsPublication.findUniqueOrThrow({where: {id: pub.id}})).postId).toBe(ours.id);
    expect(await prisma.post.count({where: {socialAccountId: account.id}})).toBe(1);
  });

  it('a segment of one of our threads is not imported', async () => {
    const {user, account, workspace} = await scene('THREADS');
    await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, status: 'published', threadReplyIds: ['reply-1']}});
    await publication(account, {remoteId: 'reply-1'});
    expect(await run(account)).toHaveLength(0);
  });
});

describe('the match window (Instagram and TikTok publish with a provisional id)', () => {
  const mine = (workspaceId: string, userId: string, accountId: string, over: Record<string, unknown> = {}) =>
    prisma.post.create({data: {workspaceId, userId, socialAccountId: accountId, platform: 'INSTAGRAM', status: 'published', publishStatus: 'published', contentType: 'instagram_feed', content: 'New launch today with everyone', platformPostId: 'provisional', publishedAt: ago(60), ...over} as never});

  it('a published post of ours with the same text inside the window adopts the publication: its remote id becomes the real one and nothing is imported', async () => {
    const {user, account, workspace} = await scene();
    const ours = await mine(workspace.id, user.id, account.id);
    const pub = await publication(account, {excerpt: 'New launch today with everyone', providerPublishedAt: ago(60 - EXTERNAL_POSTS_MATCH_WINDOW_MINUTES + 10)});
    expect(await run(account)).toHaveLength(0);
    expect(await prisma.post.count({where: {socialAccountId: account.id}})).toBe(1);
    expect((await prisma.post.findUniqueOrThrow({where: {id: ours.id}})).platformPostId).toBe(pub.remoteId);
    expect((await prisma.analyticsPublication.findUniqueOrThrow({where: {id: pub.id}})).postId).toBe(ours.id);
  });

  it('a truncated excerpt of at least 20 characters matches the start of our text', async () => {
    const {user, account, workspace} = await scene();
    const ours = await mine(workspace.id, user.id, account.id);
    await publication(account, {excerpt: 'New launch today with…'});
    expect(await run(account)).toHaveLength(0);
    expect((await prisma.post.findUniqueOrThrow({where: {id: ours.id}})).platformPostId).not.toBe('provisional');
  });

  it('outside the window, with other text, on another content type or on another account it is a different post and is imported', async () => {
    const {user, account, workspace} = await scene();
    await mine(workspace.id, user.id, account.id);
    await publication(account, {excerpt: 'New launch today with everyone', providerPublishedAt: ago(60 - EXTERNAL_POSTS_MATCH_WINDOW_MINUTES - 30)});
    await publication(account, {excerpt: 'Something else entirely'});
    await publication(account, {excerpt: 'New launch today with everyone', contentType: 'story'});
    expect(await run(account)).toHaveLength(3);
  });

  it('two posts of ours with the same text make it ambiguous: not imported, not linked', async () => {
    const {user, account, workspace} = await scene();
    await mine(workspace.id, user.id, account.id);
    await mine(workspace.id, user.id, account.id, {platformPostId: 'provisional-2'});
    const pub = await publication(account, {excerpt: 'New launch today with everyone'});
    expect(await run(account)).toHaveLength(0);
    expect((await prisma.analyticsPublication.findUniqueOrThrow({where: {id: pub.id}})).postId).toBeNull();
  });

  it('a post that was not published through Plunk (origin network) never claims a publication', async () => {
    const {user, account, workspace} = await scene();
    await mine(workspace.id, user.id, account.id, {origin: 'network'});
    await publication(account, {excerpt: 'New launch today with everyone'});
    expect(await run(account)).toHaveLength(1);
  });

  it('a network that gives the real id at publish time (Facebook) is not matched by text', async () => {
    const {user, account, workspace} = await scene('FACEBOOK');
    await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, platform: 'FACEBOOK', status: 'published', publishStatus: 'published', contentType: 'facebook_post', content: 'Same text here for the page', platformPostId: 'a', publishedAt: ago(60)}});
    await publication(account, {excerpt: 'Same text here for the page'});
    expect(await run(account)).toHaveLength(1);
  });
});

describe('imported post actions', () => {
  it('a deleted imported post is never imported again and announces nothing; a deleted Plunk post is never imported back', async () => {
    const emit = vi.spyOn(PostEvents, 'emit').mockResolvedValue(undefined as never);
    const {user, account, workspace} = await scene('FACEBOOK');
    const pub = await publication(account);
    const [id] = await run(account);
    expect(await deletePost(workspace.id, id!, {respectStatus: true})).toBe(true);
    expect(emit).not.toHaveBeenCalled();
    expect((await prisma.analyticsPublication.findUniqueOrThrow({where: {id: pub.id}})).postDismissedAt).not.toBeNull();
    expect(await run(account)).toHaveLength(0);

    const ours = await prisma.post.create({data: {workspaceId: workspace.id, userId: user.id, socialAccountId: account.id, status: 'draft'}});
    const linked = await publication(account, {postId: ours.id});
    await deletePost(workspace.id, ours.id);
    expect(emit).toHaveBeenCalledWith('post.deleted', expect.objectContaining({id: ours.id}));
    expect((await prisma.analyticsPublication.findUniqueOrThrow({where: {id: linked.id}})).postDismissedAt).not.toBeNull();
    expect(await run(account)).toHaveLength(0);
  });

  it('keeps references without a cover when the network returned none', () => {
    const base = {permalink: 'https://x/p', contentType: 'video', previewMetadata: {media_count: 3, thumbnail_url: 'not a url'}} as never;
    expect(importedReferences(base)).toEqual({imported: {permalink: 'https://x/p', cover_url: null, content_type: 'video', media_count: 3}});
  });
});

describe('purgeImportedPosts', () => {
  it('deletes only network posts, keeps analytics and the posts made in Plunk, and can be limited to a workspace', async () => {
    const a = await scene();
    const b = await scene();
    const pa = await publication(a.account);
    await publication(b.account);
    await run(a.account);
    await run(b.account);
    const ours = await prisma.post.create({data: {workspaceId: a.workspace.id, userId: a.user.id, socialAccountId: a.account.id, status: 'draft'}});
    expect(await purgeImportedPosts(a.workspace.id)).toBe(1);
    expect(await prisma.post.count({where: {workspaceId: b.workspace.id, origin: 'network'}})).toBe(1);
    expect(await prisma.post.findUnique({where: {id: ours.id}})).not.toBeNull();
    expect(await prisma.analyticsPublication.findUnique({where: {id: pa.id}})).not.toBeNull();
    expect(await purgeImportedPosts(b.workspace.id)).toBe(1);
    expect(await prisma.post.count({where: {workspaceId: b.workspace.id, origin: 'network'}})).toBe(0);
  });

  it('a workspace that is not a uuid stops the purge with a clear error', async () => {
    await expect(purgeImportedPosts('nope')).rejects.toThrow('valid id');
  });
});
