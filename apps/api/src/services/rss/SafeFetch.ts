/**
 * The guarded GET of the feed reader and of the cover lookup (TryPost `SafeHttpFetcher`): every address, the first and each redirect hop,
 * is vetted against private and internal ranges by the same guard the outgoing webhooks use; the request goes to the vetted address only
 * (a host that changes its answer between the check and the call is not asked again); redirects are followed by hand, at most 3, and not
 * once the time budget is spent; the body is read under a byte cap and a compressed body is inflated under the same cap.
 */
import http from 'node:http';
import https from 'node:https';
import {gunzipSync, inflateSync} from 'node:zlib';

import {EndpointNotAllowed, vetEndpoint, type VettedEndpoint} from '../webhooks/SafeHttp.js';

export const USER_AGENT = 'PlunkBot/1.0';
const MAX_REDIRECTS = 3;
const CONNECT_TIMEOUT_MS = 10_000;

export interface FetchedBody {
  body: string;
  finalUrl: string;
}

export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  /** The answer was longer than the cap and reading stopped (only when the caller asked for a prefix). */
  truncated: boolean;
}

export type GetTransport = (request: {endpoint: VettedEndpoint; headers: Record<string, string>; timeoutMs: number; maxBytes: number; prefix: boolean}) => Promise<RawResponse>;

export const nodeGetTransport: GetTransport = ({endpoint, headers, timeoutMs, maxBytes, prefix}) =>
  new Promise((resolve, reject) => {
    const client = endpoint.url.protocol === 'https:' ? https : http;
    const request = client.request(
      endpoint.url,
      {
        method: 'GET',
        headers,
        timeout: Math.min(timeoutMs, CONNECT_TIMEOUT_MS),
        lookup: ((_host: string, options: {all?: boolean}, callback: (error: Error | null, address: unknown, family?: number) => void) =>
          options?.all ? callback(null, [{address: endpoint.address, family: endpoint.family}]) : callback(null, endpoint.address, endpoint.family)) as never,
      },
      response => {
        const flat: Record<string, string> = {};
        for (const [key, value] of Object.entries(response.headers)) flat[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : (value ?? '');
        const status = response.statusCode ?? 0;
        const declared = Number(flat['content-length'] ?? 0);
        if (!prefix && declared > maxBytes) {
          response.destroy();
          reject(new Error('Response body exceeded the maximum permitted size.'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = (truncated: boolean) => {
          if (done) return;
          done = true;
          resolve({status, headers: flat, body: Buffer.concat(chunks), truncated});
        };
        // The overall time of the transfer is bounded too, not only the idle time.
        const timer = setTimeout(() => {
          response.destroy();
          if (!done) {
            done = true;
            reject(new Error('The fetch exceeded its time budget.'));
          }
        }, timeoutMs);
        timer.unref?.();
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size > maxBytes) {
            // Reading stops: a huge answer is never buffered.
            response.destroy();
            if (prefix) {
              chunks.splice(0, chunks.length, Buffer.concat(chunks).subarray(0, maxBytes));
              clearTimeout(timer);
              finish(true);
            } else if (!done) {
              done = true;
              clearTimeout(timer);
              reject(new Error('Response body exceeded the maximum permitted size.'));
            }
          }
        });
        response.on('end', () => {
          clearTimeout(timer);
          finish(false);
        });
        response.on('error', error => {
          clearTimeout(timer);
          if (done) return;
          done = true;
          reject(error);
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('The endpoint timed out.')));
    request.on('error', reject);
    request.end();
  });

let transport: GetTransport = nodeGetTransport;

/** Replaces the HTTP call (tests). */
export const setGetTransport = (next: GetTransport): void => {
  transport = next;
};
export const resetGetTransport = (): void => {
  transport = nodeGetTransport;
};

/** Adds `https://` to an address written without a scheme. */
export const normalizeUrl = (url: string): string => (/^[a-z][a-z0-9+.-]*:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);

const pastDeadline = (deadline: number | null): boolean => deadline !== null && Date.now() >= deadline;

function decoded(response: RawResponse, maxBytes: number, prefix: boolean): Buffer | null {
  const encoding = (response.headers['content-encoding'] ?? '').trim().toLowerCase();
  if (encoding === '' || encoding === 'identity') return response.body.length <= maxBytes ? response.body : prefix ? response.body.subarray(0, maxBytes) : null;
  if (encoding !== 'gzip' && encoding !== 'x-gzip' && encoding !== 'deflate') return null;
  try {
    const out = encoding === 'deflate' ? inflateSync(response.body, {maxOutputLength: maxBytes + 1}) : gunzipSync(response.body, {maxOutputLength: maxBytes + 1});
    return out.length <= maxBytes ? out : prefix ? out.subarray(0, maxBytes) : null;
  } catch {
    return null;
  }
}

/** Fails (EndpointNotAllowed) on an address that is not public; the first hop only: later ones just make the fetch fail. */
export async function guardUrl(url: string): Promise<void> {
  await vetEndpoint(url);
}

/**
 * The body at `url` (2xx only) or null when it cannot be had: blocked hop, redirect loop, status, size, time. With `prefix` a body longer than
 * `maxBytes` is cut instead of refused. The first address must be vetted by the caller with {@link guardUrl} when a refusal must be told apart.
 */
export async function tryFetch(url: string, maxBytes: number, options: {deadline?: number | null; prefix?: boolean} = {}): Promise<FetchedBody | null> {
  const deadline = options.deadline ?? null;
  const prefix = options.prefix ?? false;
  if (maxBytes < 1 || pastDeadline(deadline)) return null;
  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const endpoint = await vetEndpoint(current);
      const timeoutMs = Math.max(1, deadline === null ? 30_000 : deadline - Date.now());
      const response = await transport({endpoint, headers: {'User-Agent': USER_AGENT, Accept: '*/*', 'Accept-Encoding': 'gzip'}, timeoutMs, maxBytes, prefix});
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.location;
        if (!location || hop >= MAX_REDIRECTS || pastDeadline(deadline)) return null;
        current = new URL(location, current).toString();
        continue;
      }
      if (response.status < 200 || response.status >= 300) return null;
      const body = decoded(response, maxBytes, prefix);
      return body === null ? null : {body: body.toString('utf8'), finalUrl: current};
    }
  } catch (error) {
    if (error instanceof EndpointNotAllowed) return null;
    return null;
  }
  return null;
}
