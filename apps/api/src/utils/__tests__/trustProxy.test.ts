import {describe, expect, it} from 'vitest';

import {parseTrustProxyHops} from '../trustProxy.js';

describe('parseTrustProxyHops', () => {
  it('trusts no proxy when unset or empty', () => {
    expect(parseTrustProxyHops(undefined)).toBe(0);
    expect(parseTrustProxyHops('')).toBe(0);
    expect(parseTrustProxyHops('  ')).toBe(0);
  });

  it('accepts a hop count', () => {
    expect(parseTrustProxyHops('0')).toBe(0);
    expect(parseTrustProxyHops('1')).toBe(1);
    expect(parseTrustProxyHops(' 2 ')).toBe(2);
  });

  it('rejects values that could trust every client-supplied address', () => {
    for (const value of ['true', 'false', '-1', '1.5', 'loopback', '10.0.0.0/8', '99']) {
      expect(() => parseTrustProxyHops(value)).toThrow(/TRUST_PROXY/);
    }
  });
});
