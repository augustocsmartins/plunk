/** A Graph answer read the way TryPost reads a Laravel HTTP response: status, raw body, lenient JSON and headers. */
export class GraphResponse {
  constructor(readonly status: number, readonly body: string, private readonly headers: Headers) {}

  get failed(): boolean {
    return this.status >= 400;
  }

  get serverError(): boolean {
    return this.status >= 500;
  }

  get tooManyRequests(): boolean {
    return this.status === 429;
  }

  get requestTimeout(): boolean {
    return this.status === 408;
  }

  header(name: string): string {
    return this.headers.get(name) ?? '';
  }

  /** The decoded body when it is an object or a list, else null (PHP `$response->json()`). */
  json(): Record<string, unknown> | unknown[] | null {
    try {
      const parsed: unknown = JSON.parse(this.body);
      return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** `data_get($response->json(), 'a.b')`. */
  get(path: string): unknown {
    let current: unknown = this.json();
    for (const key of path.split('.')) {
      if (current === null || typeof current !== 'object') return undefined;
      current = (current as Record<string, unknown>)[key];
    }
    return current;
  }
}
