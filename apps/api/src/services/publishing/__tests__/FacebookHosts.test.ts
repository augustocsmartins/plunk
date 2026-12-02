import {describe, expect, it} from 'vitest';

import {assertRuploadUrl, DEFAULT_RUPLOAD_HOST, facebookRuploadHost} from '../FacebookHosts.js';

// Ported from TryPost: config/trypost.php `FACEBOOK_RUPLOAD_HOST` (default rupload.facebook.com) and the Reel upload check of
// FacebookPublisher: the bytes go only to the https host the install is configured for.
describe('FACEBOOK_RUPLOAD_HOST', () => {
  it('defaults to rupload.facebook.com and takes a bare host name', () => {
    expect(DEFAULT_RUPLOAD_HOST).toBe('rupload.facebook.com');
    expect(facebookRuploadHost({})).toBe('rupload.facebook.com');
    expect(facebookRuploadHost({FACEBOOK_RUPLOAD_HOST: ' rupload.example.net '})).toBe('rupload.example.net');
    expect(facebookRuploadHost({FACEBOOK_RUPLOAD_HOST: 'RUPLOAD.Example.NET'})).toBe('rupload.example.net');
  });

  it('falls back to the default for anything that is not a bare host name', () => {
    for (const bad of ['https://rupload.example.net', 'rupload.example.net/path', 'user@rupload.example.net', 'rupload example', 'localhost', '10.0.0.5', '']) {
      expect(facebookRuploadHost({FACEBOOK_RUPLOAD_HOST: bad}), bad).toBe('rupload.facebook.com');
    }
  });

  it('accepts an upload URL only over https and on the configured host', () => {
    expect(assertRuploadUrl('https://rupload.facebook.com/video-upload/v25.0/123', {})).toBe('https://rupload.facebook.com/video-upload/v25.0/123');
    expect(() => assertRuploadUrl('http://rupload.facebook.com/x', {})).toThrow('https');
    expect(() => assertRuploadUrl('https://evil.example.com/x', {})).toThrow('configured');
    expect(() => assertRuploadUrl('not a url', {})).toThrow('valid');
    expect(assertRuploadUrl('https://rupload.example.net/x', {FACEBOOK_RUPLOAD_HOST: 'rupload.example.net'})).toBe('https://rupload.example.net/x');
    expect(() => assertRuploadUrl('https://rupload.facebook.com/x', {FACEBOOK_RUPLOAD_HOST: 'rupload.example.net'})).toThrow('configured');
  });
});
