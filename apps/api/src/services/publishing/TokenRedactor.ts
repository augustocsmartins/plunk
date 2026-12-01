/** Masks credentials in a response body or log line (TryPost `TokenRedactor`). */
export const MASK = '[REDACTED]';

const SECRET_FIELDS = 'access_token|accessToken|refresh_token|refreshToken|id_token|token|client_secret|clientSecret|fb_exchange_token|code|accessJwt|refreshJwt|api_key|x-api-key|plain_token|password|x-amz-signature|x-amz-security-token';
const SECRET_HEADERS = 'authorization|proxy-authorization|cookie|set-cookie';

export function redactSecrets(body: string): string {
  return body
    .replace(new RegExp(`(?<![\\w-])(${SECRET_FIELDS})=[^&#"\\s]+`, 'gi'), `$1=${MASK}`)
    .replace(new RegExp(`"(${SECRET_FIELDS}|${SECRET_HEADERS})"\\s*:\\s*"(?:[^"\\\\]|\\\\.)*"`, 'gis'), `"$1":"${MASK}"`)
    .replace(/\b(Bearer[ \t]+|(?:Proxy-)?Authorization:[ \t]*(?:Basic|OAuth)[ \t]+)[a-z0-9+/_~.=-]+/gi, `$1${MASK}`);
}
