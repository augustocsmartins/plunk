import {GraphResponse} from './GraphResponse.js';

/** The request did not reach Graph or got no answer (TryPost's Laravel `ConnectionException`). */
export class GraphConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphConnectionError';
  }
}

export interface GraphClientOptions {
  fetch?: typeof globalThis.fetch;
  /** Waits between the attempts a 429 earns (TryPost: 5 s). */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Attempts per request; only a 429 repeats (TryPost: 3). */
  attempts?: number;
  retryDelayMs?: number;
}

export const GRAPH_TIMEOUT_MS = 120_000;
const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The HTTP layer of the publishers (TryPost `HasSocialHttpClient`): 120 s timeout, up to 3 attempts 5 s apart and only on
 * a 429, never throwing on a 4xx/5xx. The token travels in the `Authorization` header, as the Instagram adapter sends it,
 * so it is never in a URL or a logged body.
 */
export class GraphClient {
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly attempts: number;
  private readonly retryDelayMs: number;

  constructor(private readonly accessToken: string, options: GraphClientOptions = {}) {
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.timeoutMs = options.timeoutMs ?? GRAPH_TIMEOUT_MS;
    this.attempts = options.attempts ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 5000;
  }

  postJson(url: string, body: Record<string, unknown>, attempts = this.attempts): Promise<GraphResponse> {
    return this.send(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}, attempts);
  }

  postForm(url: string, body: Record<string, string>, attempts = this.attempts): Promise<GraphResponse> {
    return this.send(url, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams(body).toString()}, attempts);
  }

  get(url: string, query: Record<string, string>): Promise<GraphResponse> {
    const target = new URL(url);
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, value);
    return this.send(target.toString(), {method: 'GET'}, this.attempts);
  }

  private async send(url: string, init: RequestInit, attempts: number): Promise<GraphResponse> {
    for (let attempt = 1; ; attempt++) {
      let response: GraphResponse;
      try {
        const raw = await this.fetchImpl(url, {
          ...init,
          headers: {...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${this.accessToken}`},
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: 'error',
        });
        response = new GraphResponse(raw.status, await raw.text(), raw.headers);
      } catch (error) {
        throw new GraphConnectionError(error instanceof Error ? error.message : 'Graph request failed');
      }
      if (response.status !== 429 || attempt >= attempts) return response;
      await this.sleep(this.retryDelayMs);
    }
  }
}
