import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

import type {Prisma, TrackedLink} from '@plunk/db';
import type {InstagramWorkflowLink} from '@plunk/types';
import signale from 'signale';

import {API_URI, JWT_SECRET} from '../../app/constants.js';
import {prisma} from '../../database/prisma.js';
import {BadRequest, NotFound} from '../../exceptions/index.js';

type VersionScope = {
  workspaceId: string;
  workflowId: string;
  workflowVersionId: string;
  socialAccountId: string;
};

type ClickRequest = {
  recipientToken?: string;
  ip?: string;
  userAgent?: string;
  referrer?: string;
};

function httpUrl(value: string): URL | null {
  const input = value.trim();
  // eslint-disable-next-line no-control-regex -- rejecting control characters is intentional
  if (!/^https?:\/\/[^/\\]/i.test(input) || /[\x00-\x1f\x7f]/.test(input)) return null;
  try {
    const url = new URL(input);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

/** Call once per new Instagram version, inside the publication transaction. The input is in button order. */
export async function createInstagramTrackedLinks(
  tx: Prisma.TransactionClient,
  {links, ...scope}: VersionScope & {links: readonly InstagramWorkflowLink[]},
): Promise<TrackedLink[]> {
  if (links.length === 0) return [];

  const rows = links.map(({url, label}, position) => {
    const destination = httpUrl(url);
    if (!destination) throw new BadRequest('Invalid tracked link destination');
    return {...scope, label, position, destinationUrl: destination.href, slug: randomBytes(16).toString('base64url')};
  });

  const version = await tx.workflowVersion.findFirst({
    where: {
      id: scope.workflowVersionId,
      workflowId: scope.workflowId,
      workflow: {workspaceId: scope.workspaceId, triggerType: 'INSTAGRAM'},
    },
    select: {id: true},
  });
  if (!version) throw new NotFound('Instagram workflow version');

  const account = await tx.socialAccount.findFirst({
    where: {id: scope.socialAccountId, workspaceId: scope.workspaceId, platform: 'INSTAGRAM'},
    select: {id: true},
  });
  if (!account) throw new NotFound('Social channel');

  const created = await tx.trackedLink.createManyAndReturn({data: rows});
  return created.sort((a, b) => a.position - b.position);
}

export function listInstagramTrackedLinks(tx: Prisma.TransactionClient, scope: VersionScope): Promise<TrackedLink[]> {
  return tx.trackedLink.findMany({where: scope, orderBy: [{position: 'asc'}, {id: 'asc'}]});
}

function trackingDigest(context: string, ...values: string[]): Buffer {
  return createHmac('sha256', JWT_SECRET).update(JSON.stringify([context, ...values])).digest();
}

function recipientSignature(slug: string, recipientHash: string): string {
  return trackingDigest('instagram-tracking:recipient-signature', slug, recipientHash).subarray(0, 16).toString('base64url');
}

export function buildInstagramTrackedUrl(slug: string, recipientId?: string): string {
  const url = `${API_URI.replace(/\/+$/, '')}/r/${encodeURIComponent(slug)}`;
  if (!recipientId) return url;
  // The pseudonym is scoped to one link. Signing it separately prevents swapping the digest or link.
  const hash = trackingDigest('instagram-tracking:recipient', slug, recipientId).subarray(0, 16).toString('base64url');
  return `${url}?r=${hash}.${recipientSignature(slug, hash)}`;
}

function verifiedRecipientHash(slug: string, token: string | undefined): string | null {
  if (!token || !/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/.test(token)) return null;

  const hash = token.slice(0, 22);
  const signature = token.slice(23);
  const expected = recipientSignature(slug, hash);
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? hash : null;
}

export function renderInstagramMessageWithTracking({
  message,
  username,
  primaryLink,
  recipientId,
}: {
  message: string;
  username?: string | null;
  primaryLink?: Pick<TrackedLink, 'slug' | 'destinationUrl'>;
  recipientId?: string;
}): string {
  const rendered = message.replace(/\{username\}/gi, () => username ?? 'there');
  if (!primaryLink) return rendered;

  const url = buildInstagramTrackedUrl(primaryLink.slug, recipientId);
  if (/\{link\}/i.test(rendered)) return rendered.replace(/\{link\}/gi, url);
  const destination = primaryLink.destinationUrl;
  if (rendered.includes(destination)) return rendered.replaceAll(destination, url);
  return rendered.replaceAll(destination.replace(/\/$/, ''), url);
}

export async function resolveInstagramTrackedRedirect(slug: string, click?: ClickRequest): Promise<string | null> {
  const link = await prisma.trackedLink.findUnique({
    where: {slug},
    select: {id: true, workspaceId: true, workflowId: true, socialAccountId: true, destinationUrl: true},
  });
  const destination = link && httpUrl(link.destinationUrl);
  if (!link || !destination) return null;
  if (!click) return destination.href;

  const {id: trackedLinkId, workspaceId, workflowId, socialAccountId} = link;
  const recipientHash = verifiedRecipientHash(slug, click.recipientToken);
  const ipHash = click.ip ? trackingDigest('instagram-tracking:ip', slug, click.ip).toString('hex') : null;
  const visitor = recipientHash ? `recipient:${recipientHash}` : ipHash ? `ip:${ipHash}` : null;
  const data = {
    trackedLinkId,
    workspaceId,
    workflowId,
    socialAccountId,
    recipientHash,
    ipHash,
    userAgent: click.userAgent?.slice(0, 1024),
    referrer: click.referrer ? httpUrl(click.referrer)?.origin ?? null : null,
  };

  try {
    await prisma.$transaction(
      async tx => {
        if (visitor) {
          // The lock and existence check make simultaneous clicks from separate API processes count once.
          const key = `instagram-click:${trackedLinkId}:${visitor}`;
          await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
          const existing = await tx.linkClick.findFirst({
            where: {trackedLinkId, recipientHash, ...(recipientHash ? {} : {ipHash})},
            select: {id: true},
          });
          if (existing) return;
        }
        await tx.linkClick.create({data});
      },
      {isolationLevel: 'ReadCommitted'},
    );
  } catch {
    signale.warn('Instagram tracked click could not be recorded');
  }

  return destination.href;
}
