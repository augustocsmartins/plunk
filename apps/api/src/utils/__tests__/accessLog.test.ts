import {describe, expect, it} from 'vitest';

import {redactAccessLogUrl} from '../accessLog';

describe('redactAccessLogUrl', () => {
  it.each([
    ['/webhooks/incoming/meta?hub.verify_token=s3cret&hub.challenge=1', '/webhooks/incoming/meta?[redacted]'],
    ['/api/webhooks/incoming/meta/?hub.verify_token=s3cret', '/api/webhooks/incoming/meta/?[redacted]'],
    ['/instagram/callback?code=abc&state=xyz', '/instagram/callback?[redacted]'],
    ['/Instagram/Callback?code=abc', '/Instagram/Callback?[redacted]'],
    ['/tiktok/callback?code=abc&state=xyz', '/tiktok/callback?[redacted]'],
    ['/youtube/callback?code=abc&state=xyz', '/youtube/callback?[redacted]'],
    ['/threads/callback?code=abc&state=xyz', '/threads/callback?[redacted]'],
    ['/r/opaque?r=token&other=secret', '/r/opaque?[redacted]'],
    ['/api/R/opaque/?r=token', '/api/R/opaque/?[redacted]'],
  ])('strips the query of %s', (url, out) => {
    expect(redactAccessLogUrl(url)).toBe(out);
  });

  it('redacts the confirmation ticket of a TikTok connection', () => {
    const ticket = 'a'.repeat(64);
    expect(redactAccessLogUrl(`/workspaces/w1/social-channels/tiktok/connections/${ticket}`))
      .toBe('/workspaces/w1/social-channels/tiktok/connections/[redacted]');
  });

  it('redacts the confirmation ticket of a YouTube connection', () => {
    const ticket = 'a'.repeat(64);
    expect(redactAccessLogUrl(`/workspaces/w1/social-channels/youtube/connections/${ticket}`))
      .toBe('/workspaces/w1/social-channels/youtube/connections/[redacted]');
  });

  it('leaves other routes and query-less urls alone', () => {
    expect(redactAccessLogUrl('/contacts?limit=10')).toBe('/contacts?limit=10');
    expect(redactAccessLogUrl('/webhooks/incoming/meta')).toBe('/webhooks/incoming/meta');
    expect(redactAccessLogUrl(undefined)).toBe('-');
  });
});
