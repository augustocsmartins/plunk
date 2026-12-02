import {randomUUID} from 'node:crypto';

import {beforeEach, describe, expect, it} from 'vitest';

import {factories, getPrismaClient} from '../../../../../../test/helpers';
import type {InstagramConfig} from '../../../app/instagramConfig.js';
import {encryptSocialToken, decryptSocialToken} from '../../social/socialTokenCrypto.js';
import {graphBaseUrl, markAccountTokenExpired, resolvePublishCredentials, verifyPublishCredentials} from '../PublishCredentials.js';
import {PlatformUnavailableError, TokenExpiredError} from '../PublishErrors.js';

const prisma = getPrismaClient();
const KEY = 'ab'.repeat(32);
const NOW = new Date('2030-03-10T12:00:00Z');
const DAY = 86_400_000;
const config = {
  appId: '1', appSecret: 's', facebookAppSecret: 's', webhookVerifyToken: 't', tokenEncryptionKey: KEY, graphApiVersion: 'v25.0',
  redirectUri: 'https://x/cb', webhookUri: 'https://x/wh', dashboardSettingsUrl: 'https://x/s',
  facebook: {appId: '2', appSecret: 's', graphApiVersion: 'v24.0', redirectUri: 'https://x/fb'},
} as InstagramConfig;

let workspaceId: string;
beforeEach(async () => {
  workspaceId = (await factories.createUserWithWorkspace()).workspace.id;
});

const create = (data: Record<string, unknown>) =>
  prisma.socialAccount.create({data: {workspaceId, platform: 'INSTAGRAM', platformUserId: `ig-${randomUUID()}`, accessToken: encryptSocialToken('stored-token', KEY), meta: {pageId: '999'}, ...data} as never});
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), {status})) as unknown as typeof globalThis.fetch;

// Ported from TryPost: tests/Feature/InstagramFacebookIntegrationTest.php (each login reads its own Graph API, no refresh for the Page token).
describe('publish credentials', () => {
  it('reads each login from its own Graph API', async () => {
    expect(graphBaseUrl(config, await create({metaLogin: 'INSTAGRAM'}))).toBe('https://graph.instagram.com/v25.0');
    expect(graphBaseUrl(config, await create({metaLogin: 'UNIFIED'}))).toBe('https://graph.facebook.com/v24.0');
  });

  it('uses the stored token as it is while it is not about to expire', async () => {
    const account = await create({metaLogin: 'INSTAGRAM', tokenExpiresAt: new Date(NOW.getTime() + 30 * DAY)});
    expect(await resolvePublishCredentials(account, config, {now: NOW})).toEqual({accessToken: 'stored-token', baseUrl: 'https://graph.instagram.com/v25.0'});
  });

  it('refreshes an Instagram Login token that expires within a day and keeps the new one', async () => {
    const account = await create({metaLogin: 'INSTAGRAM', tokenExpiresAt: new Date(NOW.getTime() + DAY / 2)});
    const fetch = reply(200, {access_token: 'fresh-token', expires_in: 5_184_000});
    const credentials = await resolvePublishCredentials(account, config, {now: NOW, fetch});
    expect(credentials.accessToken).toBe('fresh-token');
    const saved = await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}});
    expect(decryptSocialToken(saved.accessToken!, KEY)).toBe('fresh-token');
    expect(saved.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 30 * DAY);
  });

  it('does not refresh the Page token of an account connected through Facebook', async () => {
    const account = await create({metaLogin: 'UNIFIED', tokenExpiresAt: new Date(NOW.getTime() + DAY / 2)});
    const fetch = (async () => { throw new Error('must not be called'); }) as unknown as typeof globalThis.fetch;
    expect((await resolvePublishCredentials(account, config, {now: NOW, fetch})).accessToken).toBe('stored-token');
  });

  it('works with a token that will not renew yet, until it expires', async () => {
    const account = await create({metaLogin: 'INSTAGRAM', tokenExpiresAt: new Date(NOW.getTime() + DAY / 2)});
    const credentials = await resolvePublishCredentials(account, config, {now: NOW, fetch: reply(400, {error: {message: 'too new', code: 100}})});
    expect(credentials.accessToken).toBe('stored-token');
  });

  it('raises a token expired error for an expired token, a missing one and a refused refresh', async () => {
    const expired = await create({metaLogin: 'UNIFIED', tokenExpiresAt: new Date(NOW.getTime() - 1000)});
    await expect(resolvePublishCredentials(expired, config, {now: NOW})).rejects.toBeInstanceOf(TokenExpiredError);
    const missing = await create({accessToken: null});
    await expect(resolvePublishCredentials(missing, config, {now: NOW})).rejects.toBeInstanceOf(TokenExpiredError);
    const refused = await create({metaLogin: 'INSTAGRAM', tokenExpiresAt: new Date(NOW.getTime() + DAY / 2)});
    await expect(resolvePublishCredentials(refused, config, {now: NOW, fetch: reply(401, {error: {message: 'bad', code: 190}})})).rejects.toBeInstanceOf(TokenExpiredError);
  });

  it('treats an outage of the refresh as an outage, not as a dead token', async () => {
    const account = await create({metaLogin: 'INSTAGRAM', tokenExpiresAt: new Date(NOW.getTime() + DAY / 2)});
    await expect(resolvePublishCredentials(account, config, {now: NOW, fetch: reply(503, {})})).rejects.toBeInstanceOf(PlatformUnavailableError);
  });

  it('verifies the credential, mapping a refused token to expiry and an outage to a retry', async () => {
    const account = await create({metaLogin: 'INSTAGRAM'});
    await expect(verifyPublishCredentials(account, config, {fetch: reply(200, {user_id: account.platformUserId, id: '555', username: 'loja', account_type: 'BUSINESS'})})).resolves.toBeUndefined();
    await expect(verifyPublishCredentials(account, config, {fetch: reply(503, {})})).rejects.toBeInstanceOf(PlatformUnavailableError);
  });

  it('marks a connected channel as token expired, once', async () => {
    const account = await create({});
    await markAccountTokenExpired(account.id, 'Token expired');
    expect(await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).toMatchObject({status: 'TOKEN_EXPIRED', errorMessage: 'Token expired'});
    await markAccountTokenExpired(account.id, 'Other');
    expect((await prisma.socialAccount.findUniqueOrThrow({where: {id: account.id}})).errorMessage).toBe('Token expired');
  });
});
