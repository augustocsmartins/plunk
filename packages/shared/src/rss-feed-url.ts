/**
 * What makes two spellings of an RSS feed address the same feed (TryPost `RssFeedUrl::identity`): scheme, credentials, fragment, a trailing
 * dot on the host, default ports, dot segments and a trailing slash do not matter; the query, the path case and a custom port do.
 */
export function rssFeedUrlIdentity(input: string): string {
  const raw = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return raw;
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, '');
  const defaultPort = url.protocol === 'http:' ? '80' : '443';
  const authority = url.port === '' || url.port === defaultPort ? host : `${host}:${url.port}`;
  let path = url.pathname.replace(/\/+$/, '');
  if (path === '') path = '/';
  const query = url.search.length > 1 ? url.search : '';
  return `${authority}${path}${query}`;
}
