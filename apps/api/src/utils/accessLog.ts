import type {Request} from 'express';
import morgan from 'morgan';

/** Paths whose query string carries secrets (OAuth `code`/`state`, `hub.verify_token`). */
const REDACTED_QUERY_PATHS = ['/webhooks/incoming/meta', '/instagram/callback'];

export function redactAccessLogUrl(url: string | undefined): string {
  if (!url) return '-';
  const index = url.indexOf('?');
  if (index === -1) return url;
  const path = url.slice(0, index).replace(/\/+$/, '').toLowerCase();
  return REDACTED_QUERY_PATHS.some(p => path === p || path.endsWith(p)) ? `${url.slice(0, index)}?[redacted]` : url;
}

/** Morgan's built-in formats print `:url`; this keeps them but strips the query on secret-bearing routes. */
export function registerAccessLogTokens(): void {
  morgan.token('url', (req: Request) => redactAccessLogUrl(req.originalUrl || req.url));
  morgan.token('referrer', (req: Request) =>
    REDACTED_QUERY_PATHS.some(p => (req.originalUrl || '').split('?')[0]?.toLowerCase().endsWith(p))
      ? '-'
      : req.headers.referer || req.headers.referrer?.toString() || '-',
  );
}
