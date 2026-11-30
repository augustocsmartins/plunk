const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 80001, 80002]);

/** Classify Meta health and pagination failures without exposing response bodies. */
export function isTransientGraphError(body: unknown): boolean {
  if (body === null || body === undefined || typeof body !== 'object') return true;
  const error = (body as Record<string, unknown>).error;
  const code = error && typeof error === 'object' ? (error as Record<string, unknown>).code : undefined;
  return typeof code === 'number' && TRANSIENT_CODES.has(code);
}

export function isTransientGraphFailure(status: number, body: unknown): boolean {
  return status >= 500 || status === 429 || isTransientGraphError(body);
}
