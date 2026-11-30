import type {Request} from 'express';
import morgan from 'morgan';

/** Paths whose query string carries OAuth, webhook or tracked recipient credentials. */
const REDACTED_QUERY_PATHS = ['/webhooks/incoming/meta', '/instagram/callback'];

function carriesSecrets(url: string): boolean {
  const path = (url.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '').toLowerCase();
  return REDACTED_QUERY_PATHS.some(p => path.endsWith(p)) || /(?:^|\/)r\/[^/]+$/.test(path);
}

export function redactAccessLogUrl(url: string | undefined): string {
  if (!url) return '-';
  const index = url.indexOf('?');
  if (index === -1) return url;
  return carriesSecrets(url) ? `${url.slice(0, index)}?[redacted]` : url;
}

/** Morgan's built-in formats print `:url`; this keeps them but strips the query on secret-bearing routes. */
export function registerAccessLogTokens(): void {
  morgan.token('url', (req: Request) => redactAccessLogUrl(req.originalUrl || req.url));
  morgan.token('referrer', (req: Request) => {
    const referrer = req.headers.referer || req.headers.referrer?.toString();
    return carriesSecrets(req.originalUrl || req.url) || (referrer && carriesSecrets(referrer)) ? '-' : referrer || '-';
  });
}
