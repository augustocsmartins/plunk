import type {Request} from 'express';
import morgan from 'morgan';

/** Paths whose query string carries OAuth, webhook or tracked recipient credentials. */
const REDACTED_QUERY_PATHS = ['/webhooks/incoming/meta', '/instagram/callback', '/instagram/facebook/callback', '/facebook/callback', '/threads/callback', '/tiktok/callback', '/youtube/callback', '/pinterest/callback'];

function carriesSecrets(url: string): boolean {
  const path = (url.split(/[?#]/, 1)[0] ?? '').replace(/\/+$/, '').toLowerCase();
  return REDACTED_QUERY_PATHS.some(p => path.endsWith(p)) || /[?&]socialConnection=/.test(url) || /(?:^|\/)r\/[^/]+$/.test(path);
}

export function redactAccessLogUrl(url: string | undefined): string {
  if (!url) return '-';
  const index = url.indexOf('?');
  const path = (index === -1 ? url : url.slice(0, index))
    .replace(/(\/social-channels\/(?:instagram|facebook|threads|tiktok|youtube|pinterest)\/connections\/)[a-f0-9]{64}/i, '$1[redacted]');
  if (index === -1) return path;
  return carriesSecrets(url) ? `${path}?[redacted]` : path + url.slice(index);
}

/** Morgan's built-in formats print `:url`; this keeps them but strips the query on secret-bearing routes. */
export function registerAccessLogTokens(): void {
  morgan.token('url', (req: Request) => redactAccessLogUrl(req.originalUrl || req.url));
  morgan.token('referrer', (req: Request) => {
    const referrer = req.headers.referer || req.headers.referrer?.toString();
    return carriesSecrets(req.originalUrl || req.url) || (referrer && carriesSecrets(referrer)) ? '-' : referrer || '-';
  });
}
