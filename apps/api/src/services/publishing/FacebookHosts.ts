/**
 * The host Facebook Reel video bytes go to (`FACEBOOK_RUPLOAD_HOST`, TryPost `config/trypost.php`, default `rupload.facebook.com`). The
 * Graph answer of a Reel's start call carries the upload URL; the bytes go there only over https and only when its host is the one the
 * install configured, so a response can never point the upload elsewhere.
 */
export const DEFAULT_RUPLOAD_HOST = 'rupload.facebook.com';

const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The configured upload host: a bare, lower-case host name with a dot in it; the default for anything else. */
export function facebookRuploadHost(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.FACEBOOK_RUPLOAD_HOST?.trim().toLowerCase() ?? '';
  return HOST_NAME.test(value) ? value : DEFAULT_RUPLOAD_HOST;
}

/** The upload URL a Reel start call returned, when it is https and on the configured host; throws otherwise. */
export function assertRuploadUrl(url: string, env: NodeJS.ProcessEnv = process.env): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('The Facebook upload URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:') throw new Error('The Facebook upload URL must use https');
  if (parsed.hostname !== facebookRuploadHost(env)) throw new Error('The Facebook upload URL is not on the configured upload host');
  return url;
}
