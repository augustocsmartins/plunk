import type {WorkspaceWithRole} from '@plunk/types';
import type {Response} from 'express';
import dayjs from 'dayjs';
import {getDomain} from 'tldts';

import {API_URI, DASHBOARD_URI, DISABLE_SIGNUPS, NODE_ENV} from '../app/constants.js';
import {prisma} from '../database/prisma.js';
import {wrapRedis} from '../database/redis.js';

import {InvitationService} from './InvitationService.js';
import {Keys} from './keys.js';

/**
 * Extract the registrable domain from URL for cookie sharing across subdomains.
 * Uses the Public Suffix List: taking the last two labels would scope the cookie
 * to a public suffix such as ".com.br" or ".co.uk", which browsers reject.
 * e.g., "http://api.example.com" -> ".example.com"
 * e.g., "http://api.example.com.br" -> ".example.com.br"
 * e.g., "http://api.localhost" -> no domain (host-only cookie)
 * e.g., "http://app.plunk.local" -> ".plunk.local"
 * e.g., "http://localhost" or an IP address -> no domain
 * When the dashboard shares the API hostname, the cookie is host-only (no domain) instead.
 */
function getCookieDomain(): string | undefined {
  if (NODE_ENV === 'development') {
    return undefined;
  }

  // Dashboard and API on one host: a host-only cookie reaches both, and no sibling subdomain receives it
  if (sharesHostname()) {
    return undefined;
  }

  return getRegistrableCookieDomain();
}

function sharesHostname(): boolean {
  try {
    return new URL(API_URI).hostname === new URL(DASHBOARD_URI).hostname;
  } catch {
    return false;
  }
}

/** The ".registrable.domain" a domain-wide cookie would use for API_URI, if any. */
function getRegistrableCookieDomain(): string | undefined {
  try {
    const {hostname} = new URL(API_URI);

    // Browsers reject a Domain=localhost cookie from a subdomain. Keep it
    // host-only; local HTTP deployments should proxy the API on the dashboard origin.
    if (hostname.endsWith('.localhost')) {
      return undefined;
    }

    // Private suffixes (e.g. up.railway.app) are included, since browsers reject cookies scoped to them too
    const domain = getDomain(hostname, {allowPrivateDomains: true});
    return domain ? `.${domain}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the dashboard and API are the same site (same scheme and registrable domain), as browsers define it
 * for SameSite. When they are, the session cookie can be `Lax`, which stops browsers from attaching it to
 * cross-site form submissions. Only split-domain deployments need `None`.
 */
function isDashboardSameSite(): boolean {
  try {
    const api = new URL(API_URI);
    const dashboard = new URL(DASHBOARD_URI);

    if (api.protocol !== dashboard.protocol) {
      return false;
    }

    const apiSite = getDomain(api.hostname, {allowPrivateDomains: true}) ?? api.hostname;
    const dashboardSite = getDomain(dashboard.hostname, {allowPrivateDomains: true}) ?? dashboard.hostname;

    return apiSite === dashboardSite;
  } catch {
    return false;
  }
}

export class UserService {
  public static readonly COOKIE_NAME = 'next_token';

  /**
   * Whether new accounts may be created right now.
   * With DISABLE_SIGNUPS=true, signups stay open only until the first user exists,
   * so a private instance can still bootstrap its initial admin account. The one other
   * way in is a valid invitation: `inviteToken` must be a PENDING, unexpired invitation
   * issued to this same (normalized) e-mail, and then only that e-mail may sign up.
   */
  public static async signupsAllowed(email?: string, inviteToken?: string): Promise<boolean> {
    if (!DISABLE_SIGNUPS) {
      return true;
    }

    const existing = await prisma.user.findFirst({select: {id: true}});

    if (!existing) {
      return true;
    }

    if (!email || !inviteToken) {
      return false;
    }

    const invitation = await InvitationService.findValid(inviteToken);
    return invitation !== null && invitation.email === InvitationService.normalizeEmail(email);
  }

  public static async id(id: string) {
    return wrapRedis(Keys.User.id(id), async () => {
      return prisma.user.findUnique({where: {id}});
    });
  }

  public static async email(email: string) {
    if (!email) {
      return null;
    }

    return wrapRedis(Keys.User.email(email), async () => {
      return prisma.user.findFirst({
        where: {
          email: {
            equals: email,
            mode: 'insensitive',
          },
        },
      });
    });
  }

  /**
   * The workspaces this user belongs to, each carrying the user's role in it.
   *
   * The role rides along on the membership rows we already read, so the account
   * page can show it without a per-workspace members lookup.
   */
  public static async workspaces(userId: string): Promise<WorkspaceWithRole[]> {
    const memberships = await prisma.user.findUnique({where: {id: userId}}).memberships({
      include: {
        workspace: true,
      },
    });

    return memberships ? memberships.map(({workspace, role, requiresApproval}) => ({...workspace, role, requiresApproval})) : [];
  }

  /**
   * Browsers that logged in before the cookie became host-only still hold a domain-wide `next_token`, and send
   * it alongside the new one (the older cookie first, so it wins). Expire it under its old domain. A no-op
   * when the session cookie is itself domain-wide, or when no domain-wide cookie could ever have existed.
   */
  public static expireLegacyCookie(res: Pick<Response, 'cookie'>) {
    const legacyDomain = NODE_ENV === 'development' ? undefined : getRegistrableCookieDomain();

    if (!legacyDomain || legacyDomain === getCookieDomain()) {
      return;
    }

    res.cookie(UserService.COOKIE_NAME, '', {...UserService.cookieOptions(new Date(0)), domain: legacyDomain});
  }

  /**
   * Generates cookie options
   * @param expires An optional expiry for this cookie (useful for a logout)
   */
  public static cookieOptions(expires?: Date) {
    // Check if using HTTPS from API_URI
    const isHttps = NODE_ENV === 'development' ? false : API_URI.startsWith('https://');

    return {
      httpOnly: true,
      expires: expires ?? dayjs().add(7, 'days').toDate(),
      secure: isHttps,
      sameSite: isHttps && !isDashboardSameSite() ? 'none' : 'lax',
      path: '/',
      domain: getCookieDomain(),
    } as const;
  }
}
