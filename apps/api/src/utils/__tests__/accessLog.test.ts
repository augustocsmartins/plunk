import {describe, expect, it} from 'vitest';

import {redactAccessLogUrl} from '../accessLog';

describe('redactAccessLogUrl', () => {
  it.each([
    ['/webhooks/incoming/meta?hub.verify_token=s3cret&hub.challenge=1', '/webhooks/incoming/meta?[redacted]'],
    ['/api/webhooks/incoming/meta/?hub.verify_token=s3cret', '/api/webhooks/incoming/meta/?[redacted]'],
    ['/instagram/callback?code=abc&state=xyz', '/instagram/callback?[redacted]'],
    ['/Instagram/Callback?code=abc', '/Instagram/Callback?[redacted]'],
    ['/r/opaque?r=token&other=secret', '/r/opaque?[redacted]'],
    ['/api/R/opaque/?r=token', '/api/R/opaque/?[redacted]'],
  ])('strips the query of %s', (url, out) => {
    expect(redactAccessLogUrl(url)).toBe(out);
  });

  it('leaves other routes and query-less urls alone', () => {
    expect(redactAccessLogUrl('/contacts?limit=10')).toBe('/contacts?limit=10');
    expect(redactAccessLogUrl('/webhooks/incoming/meta')).toBe('/webhooks/incoming/meta');
    expect(redactAccessLogUrl(undefined)).toBe('-');
  });
});
