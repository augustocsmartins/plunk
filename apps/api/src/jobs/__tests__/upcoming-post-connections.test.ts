import {randomUUID} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {factories, getPrismaClient} from '../../../../../test/helpers';
import {setPlatformMailer} from '../../services/publishing/PostNotifications.js';
import {PlatformUnavailableError, TokenExpiredError} from '../../services/publishing/PublishErrors.js';
import {
  checkUpcomingPostConnections,
  defaultUpcomingDeps,
  UPCOMING_JOB_TIMEOUT_SECONDS,
  upcomingJobOptions,
  type UpcomingDeps,
  verifyUpcomingPostConnections,
} from '../upcoming-post-connections.js';

const prisma = getPrismaClient();
const mins = (n: number): Date => new Date(Date.now() + n * 60_000);
const EXPIRED = 'Instagram access token is invalid or expired';

type Notice = {workspaceId: string; ownerId: string; postIds: string[]};
let notices: Notice[];
let sent: Array<{to: string; subject: string}>;

interface World {
  workspaceId: string;
  owner: {id: string; email: string};
}

async function world(withOwner = true): Promise<World> {
  const {workspace, user} = await factories.createUserWithWorkspace({}, {name: 'Acme Co'});
  await prisma.membership.deleteMany({where: {workspaceId: workspace.id}});
  if (withOwner) await prisma.membership.create({data: {userId: user.id, workspaceId: workspace.id, role: 'OWNER'}});
  return {workspaceId: workspace.id, owner: user};
}

const account = (workspaceId: string, data: Record<string, unknown> = {}) =>
  prisma.socialAccount.create({data: {workspaceId, platform: 'INSTAGRAM', platformUserId: `ig-${randomUUID()}`, accessToken: 'enc', status: 'CONNECTED', ...data} as never});
const post = (workspaceId: string, socialAccountId: string | null, inMinutes: number, data: Record<string, unknown> = {}) =>
  prisma.post.create({data: {workspaceId, socialAccountId, platform: 'INSTAGRAM', contentType: 'instagram_feed', content: 'x', status: 'scheduled', scheduledAt: mins(inMinutes), media: [], meta: {}, ...data} as never});
const reloadPost = (id: string) => prisma.post.findUnique({where: {id}});
const reloadAccount = (id: string) => prisma.socialAccount.findUnique({where: {id}});

const deps = (overrides: Partial<UpcomingDeps> = {}): UpcomingDeps => ({
  ...defaultUpcomingDeps(),
  verify: vi.fn(async () => undefined),
  notify: vi.fn(async (workspaceId, ownerId, postIds) => void notices.push({workspaceId, ownerId, postIds})),
  ...overrides,
});
const expires = () => vi.fn(async () => { throw new TokenExpiredError(EXPIRED); });
const ids = (notice: Notice | undefined) => [...(notice?.postIds ?? [])].sort();

beforeEach(() => {
  notices = [];
  sent = [];
  setPlatformMailer(async (to, subject) => void sent.push({to, subject}));
});
afterEach(() => vi.useRealTimers());

// Ported from TryPost: tests/Feature/Jobs/VerifyUpcomingPostConnectionsTest.php.
describe('verifying the connections of upcoming posts', () => {
  it('marks the account expired and queues a notification when verify throws TokenExpiredException', async () => {
    const {workspaceId, owner} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    await verifyUpcomingPostConnections(workspaceId, deps({verify: expires()}));
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).not.toBeNull();
    expect((await reloadAccount(acc.id))).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: EXPIRED});
    expect((await reloadAccount(acc.id))!.disconnectedAt).not.toBeNull();
    expect(notices).toEqual([{workspaceId, ownerId: owner.id, postIds: [scheduled.id]}]);
  });

  it('emails the workspace owner with the dispatch-time post count', async () => {
    const {workspaceId, owner} = await world();
    const acc = await account(workspaceId);
    await post(workspaceId, acc.id, 20);
    await verifyUpcomingPostConnections(workspaceId, {...defaultUpcomingDeps(), verify: expires()});
    expect(sent).toEqual([{to: owner.email, subject: '1 post is at risk in Acme Co'}]);
  });

  it('defers to the next run instead of warning when markAsTokenExpired loses the account status lock', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    await verifyUpcomingPostConnections(workspaceId, deps({verify: expires(), markExpired: async () => false}));
    expect((await reloadAccount(acc.id))!.status).toBe('CONNECTED');
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('verifies a distinct account only once even with multiple at-risk posts', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const posts = await Promise.all([20, 40, 60].map(n => post(workspaceId, acc.id, n - 0.5)));
    const verify = expires();
    await verifyUpcomingPostConnections(workspaceId, deps({verify}));
    expect(verify).toHaveBeenCalledTimes(1);
    for (const scheduled of posts) expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).not.toBeNull();
    expect(ids(notices[0])).toEqual(posts.map(scheduled => scheduled.id).sort());
  });

  it('ignores posts outside the 1-hour window', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    await post(workspaceId, acc.id, 180);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it('ignores draft posts even with a scheduled_at inside the window', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    await post(workspaceId, acc.id, 30, {status: 'draft'});
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it('ignores posts already warned', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    await post(workspaceId, acc.id, 30, {connectionWarningSentAt: mins(-5)});
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it.each(['TOKEN_EXPIRED', 'DISCONNECTED'] as const)('does not re-verify an account already known %s, but still warns about new posts', async status => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {status, errorMessage: 'Broken'});
    const scheduled = await post(workspaceId, acc.id, 30);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).not.toBeNull();
    expect(notices).toHaveLength(1);
  });

  it('does not re-notify about an already-broken account within the cooldown, even for a brand-new at-risk post', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {status: 'TOKEN_EXPIRED'});
    await post(workspaceId, acc.id, 10, {connectionWarningSentAt: mins(-10)});
    const fresh = await post(workspaceId, acc.id, 30);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    // Left unstamped so it is picked up once the cooldown expires, not absorbed without being mentioned.
    expect((await reloadPost(fresh.id))!.connectionWarningSentAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('re-notifies about an already-broken account once the cooldown has passed', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {status: 'TOKEN_EXPIRED'});
    await post(workspaceId, acc.id, 10, {connectionWarningSentAt: mins(-90)});
    const fresh = await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, deps());
    expect((await reloadPost(fresh.id))!.connectionWarningSentAt).not.toBeNull();
    expect(notices).toHaveLength(1);
  });

  it('skips notifying about a freshly-disconnected account to avoid a duplicate with AccountDisconnected', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {status: 'TOKEN_EXPIRED', disconnectedAt: mins(-2)});
    const scheduled = await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, deps());
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('notifies about an already-broken account once the disconnection grace period has passed', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {status: 'TOKEN_EXPIRED', disconnectedAt: mins(-10)});
    const scheduled = await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, deps());
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).not.toBeNull();
    expect(notices).toHaveLength(1);
  });

  it('trusts a recently successful verification and does not re-verify within the same run window', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {lastVerifiedAt: mins(-10)});
    await post(workspaceId, acc.id, 30);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it('re-verifies an account once the last successful verification has aged out', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {lastVerifiedAt: mins(-56)});
    await post(workspaceId, acc.id, 30);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).toHaveBeenCalledTimes(1);
    expect((await reloadAccount(acc.id))!.lastVerifiedAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('records last_verified_at after a successful verification', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId, {lastVerifiedAt: null});
    await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, deps());
    expect((await reloadAccount(acc.id))!.lastVerifiedAt).not.toBeNull();
  });

  it('defers verification until the post is within 30 minutes of publishing', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 55);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect((await reloadAccount(acc.id))!.lastVerifiedAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('verifies once the nearest post in the group crosses the 30-minute lead, even if others are farther out', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    await post(workspaceId, acc.id, 25);
    await post(workspaceId, acc.id, 58);
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).toHaveBeenCalledTimes(1);
    expect((await reloadAccount(acc.id))!.lastVerifiedAt).not.toBeNull();
  });

  it('defers to the next run instead of duplicating AccountDisconnected when another process wins the race', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    const verify = vi.fn(async () => {
      await prisma.socialAccount.update({where: {id: acc.id}, data: {status: 'TOKEN_EXPIRED', disconnectedAt: new Date()}});
      throw new TokenExpiredError(EXPIRED);
    });
    await verifyUpcomingPostConnections(workspaceId, deps({verify}));
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('skips notifying when a concurrent run already claimed the warning window', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    const verify = vi.fn(async () => {
      await prisma.post.update({where: {id: scheduled.id}, data: {connectionWarningSentAt: new Date()}});
      throw new TokenExpiredError(EXPIRED);
    });
    await verifyUpcomingPostConnections(workspaceId, deps({verify}));
    expect((await reloadAccount(acc.id))!.status).toBe('TOKEN_EXPIRED');
    expect(notices).toEqual([]);
  });

  it('narrows the notification to only the rows this run actually claimed when a concurrent run claims some but not all', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const other = await post(workspaceId, acc.id, 20);
    const mine = await post(workspaceId, acc.id, 25);
    const verify = vi.fn(async () => {
      await prisma.post.update({where: {id: other.id}, data: {connectionWarningSentAt: new Date()}});
      throw new TokenExpiredError(EXPIRED);
    });
    await verifyUpcomingPostConnections(workspaceId, deps({verify}));
    expect(notices.map(ids)).toEqual([[mine.id]]);
  });

  it('does not crash when the account is deleted between being loaded and the TokenExpiredException being handled', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    const verify = vi.fn(async () => {
      await prisma.socialAccount.delete({where: {id: acc.id}});
      throw new TokenExpiredError(EXPIRED);
    });
    await verifyUpcomingPostConnections(workspaceId, deps({verify}));
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('a deleted account does not abort the run for other accounts in the same workspace', async () => {
    const {workspaceId} = await world();
    const gone = await account(workspaceId);
    const gonePost = await post(workspaceId, gone.id, 15);
    const alive = await account(workspaceId);
    const alivePost = await post(workspaceId, alive.id, 20);
    const verify = vi.fn(async (target: {id: string}) => {
      if (target.id === gone.id) await prisma.socialAccount.delete({where: {id: gone.id}});
      throw new TokenExpiredError(EXPIRED);
    });
    await verifyUpcomingPostConnections(workspaceId, deps({verify: verify as never}));
    expect((await reloadPost(gonePost.id))!.connectionWarningSentAt).toBeNull();
    expect((await reloadPost(alivePost.id))!.connectionWarningSentAt).not.toBeNull();
    expect((await reloadAccount(alive.id))!.status).toBe('TOKEN_EXPIRED');
    expect(notices.map(ids)).toEqual([[alivePost.id]]);
  });

  it('a post deleted right after the main query does not crash the run', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const doomed = await post(workspaceId, acc.id, 15);
    const survivor = await post(workspaceId, acc.id, 20);
    const real = defaultUpcomingDeps();
    const loadPosts: UpcomingDeps['loadPosts'] = async (id, now) => {
      const loaded = await real.loadPosts(id, now);
      await prisma.post.delete({where: {id: doomed.id}});
      return loaded;
    };
    await verifyUpcomingPostConnections(workspaceId, deps({verify: expires(), loadPosts}));
    expect(await reloadPost(doomed.id)).toBeNull();
    expect((await reloadPost(survivor.id))!.connectionWarningSentAt).not.toBeNull();
    expect((await reloadAccount(acc.id))!.status).toBe('TOKEN_EXPIRED');
    expect(notices.map(ids)).toEqual([[survivor.id]]);
  });

  it('does not crash or warn when the account is hard-deleted mid-run, after the posts were already selected', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    const real = defaultUpcomingDeps();
    const loadAccount: UpcomingDeps['loadAccount'] = async id => {
      await prisma.socialAccount.delete({where: {id: acc.id}});
      return real.loadAccount(id);
    };
    const d = deps({loadAccount});
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect(notices).toEqual([]);
  });

  it('does not warn and does not mark connection_warning_sent_at on PlatformUnavailableException', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, deps({verify: vi.fn(async () => { throw new PlatformUnavailableError('Instagram API returned 503'); })}));
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect((await reloadAccount(acc.id))!.status).toBe('CONNECTED');
    expect(notices).toEqual([]);
  });

  it('does nothing when the account verifies successfully', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, deps());
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect((await reloadAccount(acc.id))!.status).toBe('CONNECTED');
    expect(notices).toEqual([]);
  });

  it('an unexpected exception verifying one account does not abort the run for other accounts', async () => {
    const {workspaceId} = await world();
    const broken = await account(workspaceId);
    const brokenPost = await post(workspaceId, broken.id, 20);
    const expired = await account(workspaceId);
    const expiredPost = await post(workspaceId, expired.id, 20);
    const verify = vi.fn(async (target: {id: string}) => {
      if (target.id === broken.id) throw new Error('Could not resolve host');
      throw new TokenExpiredError(EXPIRED);
    });
    await verifyUpcomingPostConnections(workspaceId, deps({verify: verify as never}));
    expect((await reloadPost(brokenPost.id))!.connectionWarningSentAt).toBeNull();
    expect((await reloadAccount(broken.id))!.status).toBe('CONNECTED');
    expect((await reloadPost(expiredPost.id))!.connectionWarningSentAt).not.toBeNull();
    expect((await reloadAccount(expired.id))!.status).toBe('TOKEN_EXPIRED');
    expect(notices.map(ids)).toEqual([[expiredPost.id]]);
  });

  it("does not leak another workspace's at-risk posts into this workspace's notification", async () => {
    const a = await world();
    const b = await world();
    const accA = await account(a.workspaceId);
    const accB = await account(b.workspaceId);
    const postA = await post(a.workspaceId, accA.id, 30);
    const postB = await post(b.workspaceId, accB.id, 30);
    const verify = vi.fn(async () => { throw new TokenExpiredError(EXPIRED); });
    await verifyUpcomingPostConnections(a.workspaceId, deps({verify}));
    expect((await reloadPost(postA.id))!.connectionWarningSentAt).not.toBeNull();
    expect((await reloadPost(postB.id))!.connectionWarningSentAt).toBeNull();
    expect((await reloadAccount(accB.id))!.status).toBe('CONNECTED');
    expect(notices).toEqual([{workspaceId: a.workspaceId, ownerId: a.owner.id, postIds: [postA.id]}]);
  });

  it('re-evaluates a post warned more than a day ago instead of skipping it forever', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 30, {connectionWarningSentAt: new Date(Date.now() - 86_400_000 - 60_000)});
    await verifyUpcomingPostConnections(workspaceId, deps({verify: expires()}));
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(notices).toHaveLength(1);
  });

  it('still skips a post warned less than a day ago', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const warnedAt = new Date(Date.now() - 2 * 3_600_000);
    const scheduled = await post(workspaceId, acc.id, 30, {connectionWarningSentAt: warnedAt});
    const d = deps();
    await verifyUpcomingPostConnections(workspaceId, d);
    expect(d.verify).not.toHaveBeenCalled();
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toEqual(warnedAt);
    expect(notices).toEqual([]);
  });

  it('does not re-warn a re-armed post when the account has since been reconnected', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    const warnedAt = new Date(Date.now() - 86_400_000 - 60_000);
    const scheduled = await post(workspaceId, acc.id, 30, {connectionWarningSentAt: warnedAt});
    await verifyUpcomingPostConnections(workspaceId, deps());
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toEqual(warnedAt);
    expect((await reloadAccount(acc.id))!.status).toBe('CONNECTED');
    expect(notices).toEqual([]);
  });

  it('does not crash the run on a scheduled post without a channel', async () => {
    const {workspaceId} = await world();
    await post(workspaceId, null, 20);
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 20);
    await verifyUpcomingPostConnections(workspaceId, deps({verify: expires()}));
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).not.toBeNull();
    expect((await reloadAccount(acc.id))!.status).toBe('TOKEN_EXPIRED');
    expect(notices.map(ids)).toEqual([[scheduled.id]]);
  });

  it('leaves posts unwarned and does not send an email when the workspace has no owner', async () => {
    const {workspaceId} = await world(false);
    const acc = await account(workspaceId);
    const scheduled = await post(workspaceId, acc.id, 30);
    await verifyUpcomingPostConnections(workspaceId, {...defaultUpcomingDeps(), verify: expires()});
    expect((await reloadPost(scheduled.id))!.connectionWarningSentAt).toBeNull();
    expect(sent).toEqual([]);
  });

  it('job is unique per workspace with a window covering its timeout', () => {
    const options = upcomingJobOptions('workspace-uuid');
    expect(options.jobId).toBe('verify-upcoming.workspace-uuid');
    expect(options.removeOnComplete.age).toBeGreaterThanOrEqual(UPCOMING_JOB_TIMEOUT_SECONDS);
    expect(upcomingJobOptions('other').jobId).not.toBe(options.jobId);
  });
});

// Ported from TryPost: tests/Feature/Commands/CheckUpcomingPostConnectionsTest.php.
describe('the sweep that hands workspaces to the job', () => {
  const sweep = async () => {
    const queued: string[] = [];
    await checkUpcomingPostConnections(async id => void queued.push(id));
    return queued;
  };

  it('dispatches the job once per workspace with at-risk posts, even with multiple posts', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    for (const n of [10, 20, 30, 40, 50]) await post(workspaceId, acc.id, n);
    expect((await sweep()).filter(id => id === workspaceId)).toEqual([workspaceId]);
  });

  it('dispatches nothing for a workspace whose posts are outside the window, already warned today or still drafts', async () => {
    const {workspaceId} = await world();
    const acc = await account(workspaceId);
    await post(workspaceId, acc.id, 300);
    await post(workspaceId, acc.id, 30, {connectionWarningSentAt: mins(-120)});
    await post(workspaceId, acc.id, 30, {status: 'draft'});
    expect(await sweep()).not.toContain(workspaceId);
  });

  it('dispatches one job per distinct workspace when several have at-risk posts', async () => {
    const a = await world();
    const b = await world();
    await post(a.workspaceId, (await account(a.workspaceId)).id, 30);
    await post(b.workspaceId, (await account(b.workspaceId)).id, 30);
    const queued = await sweep();
    expect(queued).toContain(a.workspaceId);
    expect(queued).toContain(b.workspaceId);
  });
});
