import {describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({findMany: vi.fn().mockResolvedValue([]), set: vi.fn(), get: vi.fn(), eval: vi.fn().mockResolvedValue(1), save: vi.fn(), verify: vi.fn()}));
vi.mock('../../../database/prisma.js', () => ({prisma: {socialAccount: {findMany: mocks.findMany}}}));
vi.mock('../../../database/redis.js', () => ({redis: {set: mocks.set, get: mocks.get, eval: mocks.eval}}));
vi.mock('../socialTokenCrypto.js', () => ({encryptSocialToken: (token: string) => `encrypted:${token}`, decryptSocialToken: (token: string) => token.replace('encrypted:', '')}));
vi.mock('../InstagramAdapter.js', async importOriginal => ({...await importOriginal<typeof import('../InstagramAdapter.js')>(), instagramAdapterForAccount: () => ({verifyConnection: mocks.verify})}));
vi.mock('../SocialAccountService.js', () => ({SocialAccountService: {saveConnections: mocks.save}}));

import {InstagramConnectionSelection} from '../InstagramConnectionSelection.js';

describe('Instagram via Facebook confirmation', () => {
  it('retains and verifies pages that share an Instagram identity', async () => {
    const config = {tokenEncryptionKey: 'key'} as never;
    const payload = {userId: 'user', workspaceId: 'workspace'};
    const candidate = {platformUserId: 'ig', username: null, displayName: 'Instagram', avatarUrl: null,
      accessToken: 'token', refreshToken: null, tokenExpiresAt: null, scopes: [], meta: {pageId: 'first'}};
    const ticket = await InstagramConnectionSelection.issue(config, payload as never, 'UNIFIED', [
      candidate, {...candidate, accessToken: 'other', meta: {pageId: 'second'}},
    ]);
    const raw = mocks.set.mock.calls[0]![1] as string;
    const stored = JSON.parse(raw);
    expect(stored.candidates.map((item: typeof candidate) => item.meta.pageId)).toEqual(['first', 'second']);
    mocks.get.mockResolvedValue(raw);
    expect((await InstagramConnectionSelection.view(ticket, payload)).identities).toHaveLength(2);
    await InstagramConnectionSelection.finish(config, ticket, payload, ['ig']);
    expect(mocks.verify).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls[0]![3]).toMatchObject([{accessToken: 'other', meta: {pageId: 'second'}}]);
  });
  it('refuses a mismatched identity at confirmation when reconnecting', async () => {
    const config = {tokenEncryptionKey: 'key'} as never;
    const owner = {userId: 'user', workspaceId: 'workspace'};
    const candidate = {platformUserId: 'other', username: 'other', displayName: 'Other', avatarUrl: null,
      accessToken: 'encrypted:page-token', refreshToken: null, tokenExpiresAt: null, scopes: [], meta: {pageId: 'page'}};
    mocks.findMany.mockResolvedValueOnce([]);
    mocks.get.mockResolvedValueOnce(JSON.stringify({payload: {...owner, accountId: 'original'}, method: 'UNIFIED',
      candidates: [candidate], expiresAt: Date.now() + 60_000}));
    mocks.save.mockClear();
    mocks.verify.mockClear();

    await expect(InstagramConnectionSelection.finish(config, 'a'.repeat(64), owner, ['other']))
      .rejects.toMatchObject({message: 'Invalid Instagram account selection'});
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

});
