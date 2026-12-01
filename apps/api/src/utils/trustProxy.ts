/**
 * TRUST_PROXY: how many reverse proxies sit between the client and this API, counted from the API.
 * Express then takes the client address from X-Forwarded-For at that depth instead of the socket.
 *
 * Only a hop count is accepted. `true` would trust every entry of a header the client can write,
 * letting anyone pick the IP that rate limits and logs see.
 */
const MAX_HOPS = 10;

export function parseTrustProxyHops(value: string | undefined): number {
  const raw = (value ?? '').trim();

  if (raw === '') {
    return 0;
  }

  const hops = Number(raw);

  if (!/^\d+$/.test(raw) || !Number.isInteger(hops) || hops > MAX_HOPS) {
    throw new Error(`TRUST_PROXY must be an integer between 0 and ${MAX_HOPS} (the number of reverse proxies in front of the API)`);
  }

  return hops;
}
