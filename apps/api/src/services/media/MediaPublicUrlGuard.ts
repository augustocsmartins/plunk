import {isIP} from 'node:net';

import {publicUrlFor} from '../S3Service.js';

/** Raised when a media URL cannot be fetched by Meta (or any network) from the public internet. */
export class MediaNotPublicError extends Error {
  readonly code = 'media_not_public';
  constructor(readonly url: string) {
    super(`Media URL is not publicly reachable: ${url}`);
    this.name = 'MediaNotPublicError';
  }
}

function privateIPv4(host: string): boolean {
  const [a, b] = host.split('.').map(Number) as [number, number];
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
  );
}

function privateIPv6(host: string): boolean {
  const h = host.toLowerCase();
  return h === '::1' || h === '::' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:');
}

/**
 * Whether a URL points at a host the networks can reach: HTTPS (or HTTP on a real hostname), not localhost, not a
 * private or link-local address, not a single-label name such as the internal `minio` service, and not `.local`/`.internal`.
 */
export function isPublicMediaUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) return false;
  const family = isIP(host);
  if (family === 4) return !privateIPv4(host);
  if (family === 6) return !privateIPv6(host);
  if (!host.includes('.')) return false;
  return !(host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa'));
}

/** Throws `media_not_public` unless every URL is publicly reachable. Used when scheduling and again when publishing. */
export function assertPublicMediaUrls(urls: string[]): void {
  for (const url of urls) {
    if (!isPublicMediaUrl(url)) throw new MediaNotPublicError(url);
  }
}

/**
 * The hook for scheduling and publishing: checks the public URL of each stored file (`S3_PUBLIC_URL` + path) and
 * throws `media_not_public` when a network could not fetch it. Blocks B1 (when a post becomes `scheduled`, after its
 * media rows are synced and before the status is saved) and B4 (before the Instagram container is created, again,
 * because `S3_PUBLIC_URL` can change after scheduling) call this with the post's media rows.
 */
export function assertStoredMediaPublic(rows: ReadonlyArray<{path: string}>): void {
  assertPublicMediaUrls(rows.map(row => publicUrlFor(row.path)));
}
