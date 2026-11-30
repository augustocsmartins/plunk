import {describe, expect, it} from 'vitest';

import {decryptSocialToken, encryptSocialToken} from '../socialTokenCrypto.js';

const key = '0123456789abcdef'.repeat(4);

describe('social token encryption', () => {
  it('authenticates a round trip and uses a new IV each time', () => {
    const token = 'secret-token-ç';
    const encrypted = encryptSocialToken(token, key);

    expect(encrypted).not.toBe(encryptSocialToken(token, key));
    expect(decryptSocialToken(encrypted, key)).toBe(token);
  });

  it('rejects tampering, the wrong key, and malformed stored values', () => {
    const encrypted = encryptSocialToken('secret-token', key);
    const tampered = Buffer.from(encrypted, 'base64');
    tampered.writeUInt8(tampered.readUInt8(16) ^ 1, 16);

    expect(() => decryptSocialToken(tampered.toString('base64'), key)).toThrow();
    expect(() => decryptSocialToken(encrypted, 'f0'.repeat(32))).toThrow();
    expect(() => decryptSocialToken('invalid-base64!', key)).toThrow();
    expect(() => decryptSocialToken('AAAA', key)).toThrow();
    expect(() => encryptSocialToken('secret-token', key + 'junk')).toThrow();
  });
});
