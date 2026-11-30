import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('../../database/prisma.js', () => ({prisma: {}}));
vi.mock('../../database/redis.js', () => ({wrapRedis: vi.fn()}));

// constants.ts reads API_URI at import time, so each case imports a fresh copy.
async function load(apiUri: string, dashboardUri = 'http://localhost:3000') {
  vi.resetModules();
  vi.stubEnv('API_URI', apiUri);
  vi.stubEnv('DASHBOARD_URI', dashboardUri);

  const {UserService} = await import('../UserService.js');
  return UserService;
}

async function cookieDomainFor(apiUri: string, dashboardUri = 'http://localhost:3000') {
  vi.resetModules();
  vi.stubEnv('API_URI', apiUri);
  vi.stubEnv('DASHBOARD_URI', dashboardUri);

  const {UserService} = await import('../UserService.js');
  return UserService.cookieOptions().domain;
}

describe('UserService.cookieOptions domain', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['https://api.example.com', '.example.com'],
    ['https://api.example.com.br', '.example.com.br'],
    ['https://api.plunk.example.com.br', '.example.com.br'],
    ['https://api.example.co.uk', '.example.co.uk'],
    ['https://api.example.com.au', '.example.com.au'],
    ['https://plunk-api.up.railway.app', '.plunk-api.up.railway.app'],
    ['http://app.plunk.local', '.plunk.local'],
  ])('scopes the cookie for %s to %s', async (apiUri, expected) => {
    expect(await cookieDomainFor(apiUri, 'https://dashboard.elsewhere.test')).toBe(expected);
  });

  it('keeps the cookie host-only when API and dashboard share a hostname', async () => {
    expect(await cookieDomainFor('https://forge-2.versaware.com.br', 'https://forge-2.versaware.com.br')).toBeUndefined();
    expect(await cookieDomainFor('https://forge-2.versaware.com.br/api', 'https://forge-2.versaware.com.br:443')).toBeUndefined();
  });

  it('still scopes to the registrable domain for split subdomains', async () => {
    expect(await cookieDomainFor('https://api.versaware.com.br', 'https://app.versaware.com.br')).toBe('.versaware.com.br');
  });

  describe('legacy domain-wide cookie', () => {
    it('is expired under the old domain when the session cookie is now host-only', async () => {
      const UserService = await load('https://forge-2.versaware.com.br', 'https://forge-2.versaware.com.br');
      const res = {cookie: vi.fn()};

      UserService.expireLegacyCookie(res as never);

      expect(res.cookie).toHaveBeenCalledTimes(1);
      const [name, value, options] = res.cookie.mock.calls[0]!;
      expect(name).toBe('next_token');
      expect(value).toBe('');
      expect(options.domain).toBe('.versaware.com.br');
      expect(options.expires.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('is a no-op when the session cookie already uses the registrable domain', async () => {
      const UserService = await load('https://api.versaware.com.br', 'https://app.versaware.com.br');
      const res = {cookie: vi.fn()};

      UserService.expireLegacyCookie(res as never);

      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('is a no-op for hosts that never had a domain-wide cookie', async () => {
      const UserService = await load('http://localhost:8080', 'http://localhost:3000');
      const res = {cookie: vi.fn()};

      UserService.expireLegacyCookie(res as never);

      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('logout-style clearing uses the same options as the login cookie, apart from expiry', async () => {
      const UserService = await load('https://forge-2.versaware.com.br', 'https://forge-2.versaware.com.br');
      const {expires: _a, ...login} = UserService.cookieOptions();
      const {expires: _b, ...logout} = UserService.cookieOptions(new Date());

      expect(logout).toEqual(login);
      expect(login.domain).toBeUndefined();
    });
  });

  it.each(['http://localhost:8080', 'http://127.0.0.1:8080', 'http://api.localhost', 'http://app.localhost:9000/api'])('sets no domain for %s', async apiUri => {
    expect(await cookieDomainFor(apiUri)).toBeUndefined();
  });
});
