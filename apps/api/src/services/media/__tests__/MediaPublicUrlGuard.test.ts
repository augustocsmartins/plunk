import {describe, expect, it, vi} from 'vitest';

const bucket = vi.hoisted(() => ({base: 'https://midia.example.com'}));
vi.mock('../../S3Service.js', () => ({publicUrlFor: (key: string) => `${bucket.base}/${key}`}));

import {assertPublicMediaUrls, assertStoredMediaPublic, isPublicMediaUrl, MediaNotPublicError} from '../MediaPublicUrlGuard';

// Meta fetches the media itself, so a URL it cannot reach must stop a post at scheduling time (plan §2, `media_not_public`).
describe('MediaPublicUrlGuard', () => {
  it.each([
    'https://midia.example.com/ws/a.jpg',
    'https://pub-0123.r2.dev/ws/a.jpg',
    'https://cdn.example.com:8443/a.jpg',
    'https://8.8.8.8/a.jpg',
    'http://example.com/a.jpg',
  ])('accepts %s', url => {
    expect(isPublicMediaUrl(url)).toBe(true);
  });

  it.each([
    ['localhost', 'http://localhost:9000/uploads/a.jpg'],
    ['a localhost subdomain', 'http://media.localhost/a.jpg'],
    ['the loopback address', 'http://127.0.0.1:9000/a.jpg'],
    ['an IPv6 loopback', 'http://[::1]/a.jpg'],
    ['a private 10.x address', 'http://10.1.2.3/a.jpg'],
    ['a private 172.16-31 address', 'http://172.20.0.5/a.jpg'],
    ['a private 192.168 address', 'http://192.168.1.10/a.jpg'],
    ['a link-local address', 'http://169.254.169.254/a.jpg'],
    ['a carrier-grade NAT address', 'http://100.64.0.1/a.jpg'],
    ['an IPv6 unique-local address', 'http://[fd00::1]/a.jpg'],
    ['the internal minio service', 'http://minio:9000/uploads/a.jpg'],
    ['a .local name', 'https://nas.local/a.jpg'],
    ['a .internal name', 'https://storage.internal/a.jpg'],
    ['a file URL', 'file:///etc/passwd'],
    ['a malformed URL', 'not a url'],
  ])('rejects %s', (_name, url) => {
    expect(isPublicMediaUrl(url)).toBe(false);
  });

  it('throws media_not_public naming the first unreachable URL', () => {
    expect(() => assertPublicMediaUrls(['https://cdn.example.com/a.jpg'])).not.toThrow();
    try {
      assertPublicMediaUrls(['https://cdn.example.com/a.jpg', 'http://minio:9000/b.jpg']);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(MediaNotPublicError);
      expect((error as MediaNotPublicError).code).toBe('media_not_public');
      expect((error as MediaNotPublicError).url).toBe('http://minio:9000/b.jpg');
    }
  });

  it('checks stored files through their public URL, for scheduling (B1) and publishing (B4)', () => {
    const rows = [{path: 'w/uploads/a.jpg'}, {path: 'w/uploads/b.mp4'}];
    expect(() => assertStoredMediaPublic(rows)).not.toThrow();
    bucket.base = 'http://minio:9000/plunk';
    try {
      assertStoredMediaPublic(rows);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(MediaNotPublicError);
      expect((error as MediaNotPublicError).url).toBe('http://minio:9000/plunk/w/uploads/a.jpg');
    } finally {
      bucket.base = 'https://midia.example.com';
    }
    expect(() => assertStoredMediaPublic([])).not.toThrow();
  });
});
