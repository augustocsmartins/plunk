/**
 * The guarded POST of the outgoing webhooks (TryPost `SafeHttpFetcher`): the endpoint is vetted against private and internal
 * addresses, the request goes to the vetted address only (a host that changes its answer between the check and the call is
 * not asked again), a redirect is never followed and only the first bytes of the answer are read.
 */
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import {WorkflowExecutionService} from '../WorkflowExecutionService.js';

export class EndpointNotAllowed extends Error {
  constructor(message = 'This endpoint is not allowed.') {
    super(message);
    this.name = 'EndpointNotAllowed';
  }
}

export interface VettedEndpoint {
  url: URL;
  address: string;
  family: 4 | 6;
}

export interface GuardedResponse {
  status: number;
  /** At most `maxBytes` of the answer, as text, never cut inside a character. */
  body: string;
}

export type Resolver = (hostname: string) => Promise<string>;
export type Transport = (request: {endpoint: VettedEndpoint; body: string; headers: Record<string, string>; timeoutMs: number; maxBytes: number}) => Promise<GuardedResponse>;

let resolver: Resolver = async hostname => (await dns.lookup(hostname)).address;

/** Replaces the name resolution (tests). */
export const setResolver = (next: Resolver): void => {
  resolver = next;
};

/** The endpoint must be http(s), carry no credentials and resolve to a public address. */
export async function vetEndpoint(endpoint: string): Promise<VettedEndpoint> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new EndpointNotAllowed();
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') throw new EndpointNotAllowed();
  const hostname = url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  let address: string;
  try {
    address = net.isIP(hostname) ? hostname : await resolver(hostname);
  } catch {
    throw new EndpointNotAllowed();
  }
  if (WorkflowExecutionService.isPrivateIp(address)) throw new EndpointNotAllowed();
  return {url, address, family: net.isIPv6(address) ? 6 : 4};
}

/** The text of the first `maxBytes` bytes: a character cut by the limit is dropped, a NUL byte never reaches the database. */
export function bodyPrefix(bytes: Buffer, maxBytes: number): string {
  const cut = bytes.length > maxBytes;
  let text = bytes.subarray(0, maxBytes).toString('utf8');
  if (cut && text.endsWith('�')) text = text.slice(0, -1);
  return text.replaceAll('\0', '');
}

export const nodeTransport: Transport = ({endpoint, body, headers, timeoutMs, maxBytes}) =>
  new Promise((resolve, reject) => {
    const client = endpoint.url.protocol === 'https:' ? https : http;
    const request = client.request(
      endpoint.url,
      {
        method: 'POST',
        headers: {...headers, 'Content-Length': Buffer.byteLength(body)},
        timeout: timeoutMs,
        // Connect to the address that was vetted, not to whatever the name answers now.
        lookup: ((_host: string, options: {all?: boolean}, callback: (error: Error | null, address: unknown, family?: number) => void) =>
          options?.all ? callback(null, [{address: endpoint.address, family: endpoint.family}]) : callback(null, endpoint.address, endpoint.family)) as never,
      },
      response => {
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => resolve({status: response.statusCode ?? 0, body: bodyPrefix(Buffer.concat(chunks), maxBytes)});
        response.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          // Reading stops past the limit (one byte over tells the text was cut): a huge answer is never buffered.
          if (size > maxBytes) {
            response.destroy();
            finish();
          }
        });
        response.on('end', finish);
        response.on('error', () => finish());
      },
    );
    request.on('timeout', () => request.destroy(new Error('The endpoint timed out.')));
    request.on('error', reject);
    request.end(body);
  });

let transport: Transport = nodeTransport;

/** Replaces the HTTP call (tests). */
export const setTransport = (next: Transport): void => {
  transport = next;
};
export const resetTransport = (): void => {
  transport = nodeTransport;
};

/** Vets the endpoint, then posts the JSON body to the vetted address. */
export async function guardedPost(endpoint: string, body: string, headers: Record<string, string>, options: {timeoutMs: number; maxBytes: number}): Promise<GuardedResponse> {
  const vetted = await vetEndpoint(endpoint);
  return transport({endpoint: vetted, body, headers: {'Content-Type': 'application/json', 'User-Agent': 'Plunk-Webhooks/1.0', ...headers}, ...options});
}
