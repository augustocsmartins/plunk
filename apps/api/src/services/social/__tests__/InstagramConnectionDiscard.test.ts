import {describe, expect, it} from 'vitest';

import {factories} from '../../../../../../test/helpers';
import {redis} from '../../../database/redis.js';
import {InstagramConnectionSelection} from '../InstagramConnectionSelection.js';

const config = {tokenEncryptionKey: 'a'.repeat(64)} as never;
const candidate = {platformUserId: 'ig-1', username: 'one', displayName: 'One', avatarUrl: null, accessToken: 'token', refreshToken: null, tokenExpiresAt: null, scopes: [], meta: {pageId: 'page'}};

async function owner() {
  const {user, workspace} = await factories.createUserWithWorkspace();
  return {userId: user.id, workspaceId: workspace.id};
}

describe('abandoned Instagram offers', () => {
  it('starting a new connection drops the identities an abandoned one left', async () => {
    const who = await owner();
    const ticket = await InstagramConnectionSelection.issue(config, {...who, accountId: null} as never, 'UNIFIED', [candidate]);
    expect((await InstagramConnectionSelection.view(ticket, who)).identities).toHaveLength(1);

    await InstagramConnectionSelection.discard(who);

    await expect(InstagramConnectionSelection.view(ticket, who)).rejects.toMatchObject({code: 404});
    expect(await redis.get(`social:oauth:instagram:selection:${ticket}`)).toBeNull();
  });

  it('a newer login replaces the offer of the one before it, and other admins keep theirs', async () => {
    const [first, second] = [await owner(), await owner()];
    const old = await InstagramConnectionSelection.issue(config, {...first, accountId: null} as never, 'UNIFIED', [candidate]);
    const other = await InstagramConnectionSelection.issue(config, {...second, accountId: null} as never, 'UNIFIED', [candidate]);
    const fresh = await InstagramConnectionSelection.issue(config, {...first, accountId: null} as never, 'UNIFIED', [candidate]);

    await expect(InstagramConnectionSelection.view(old, first)).rejects.toMatchObject({code: 404});
    expect((await InstagramConnectionSelection.view(fresh, first)).identities).toHaveLength(1);
    expect((await InstagramConnectionSelection.view(other, second)).identities).toHaveLength(1);
  });

  it('discarding with nothing open is harmless', async () => {
    await expect(InstagramConnectionSelection.discard(await owner())).resolves.toBeUndefined();
  });
});
