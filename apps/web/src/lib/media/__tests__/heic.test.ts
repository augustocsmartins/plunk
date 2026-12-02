import {describe, expect, it} from 'vitest';

import {
  cloudflareImageUrl,
  HEIC_INPUT_LIMITS,
  heicDisplayName,
  heicPreviewUrl,
  heicUploadError,
  mediaUploadLimitsFor,
  sniffHeic,
  uploadErrorMessage,
} from '../heic';
import {acceptAttribute, isHeic, uploadLimits, uploadTypeOf} from '../mediaType';

const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
/** The first bytes of a HEIF file: box size, `ftyp`, then the major brand and a compatible brand. */
const ftyp = (brand: string, compatible = 'mif1') => new Uint8Array([0, 0, 0, 0x18, ...ascii('ftyp'), ...ascii(brand), 0, 0, 0, 0, ...ascii(compatible), ...ascii(compatible)]);
const photo = (name = 'IMG_0001.HEIC', type = 'image/heic') => new File([new Uint8Array(64)], name, {type});

const BASE = 'https://midia.example.com';

// Ported from TryPost: tests/Feature/Media/HeicUploadTest.php. The server there decodes HEIC with Imagick; in Plunk the
// original is uploaded untouched and Cloudflare Images turns it into a JPEG (plan section 11), so the cases test what the
// browser decides: whether the file is taken, how it is named and which URL shows it.
describe('heic', () => {
  it('a chunked heic upload is stored as an upright jpeg', () => {
    const url = heicPreviewUrl(BASE, `${BASE}/ws/uploads/a1.heic`);
    // The edge converts it: JPEG output, never upscaled, and the EXIF orientation is applied by Cloudflare unless `metadata` asks otherwise.
    expect(url).toBe(`${BASE}/cdn-cgi/image/format=jpeg,quality=90,fit=scale-down,width=1440/ws/uploads/a1.heic`);
    expect(url).not.toContain('rotate=');
    expect(url).not.toContain('metadata=');
    // The original goes to storage unchanged, with its own type (the API takes the bytes as they are).
    expect(isHeic(photo())).toBe(true);
    expect(photo().type).toBe('image/heic');
  });

  it('a heic upload is refused with a clear message when conversion is off', () => {
    const limits = uploadLimits(false);
    expect(heicUploadError(photo(), sniffHeic(ftyp('heic')), limits)).toBe('heic_unavailable');
    expect(uploadErrorMessage('heic_unavailable')).toBe("HEIC photos can't be converted on this server. Save the photo as JPEG or PNG and upload it again.");
    expect(acceptAttribute(false)).not.toContain('heic');
    expect(uploadTypeOf(photo('photo.heic'), limits.extensions)).toBeNull();
  });

  it('the api media and signed upload routes refuse heic with the same message when conversion is off', () => {
    // One table of messages serves the picker, the drop zone, the retry queue and the direct upload, so every path says the same thing.
    const limits = uploadLimits(false);
    for (const file of [photo('photo.heic'), photo('photo.HEIF', 'image/heif'), photo('photo.heic', '')]) {
      expect(heicUploadError(file, sniffHeic(ftyp('heic')), limits)).toBe('heic_unavailable');
    }
    expect(uploadErrorMessage('heic_unavailable')).toContain("HEIC photos can't be converted");
  });

  it.each([true, false])('the shared upload limits tell the frontend whether heic is accepted (%s)', enabled => {
    const config = {features: {storage: {s3Enabled: true, heic: enabled, mediaTransformBaseUrl: enabled ? BASE : null}}};
    const limits = mediaUploadLimitsFor(config);
    expect(limits.heic).toBe(enabled);
    expect(limits.extensions.image.includes('heic')).toBe(enabled);
    expect(acceptAttribute(limits.heic).includes('image/heic')).toBe(enabled);
    // Without the Cloudflare transformation there is nothing to turn the file into a JPEG, whatever the flag says.
    expect(mediaUploadLimitsFor({features: {storage: {s3Enabled: true, heic: true, mediaTransformBaseUrl: null}}}).heic).toBe(false);
    expect(mediaUploadLimitsFor(undefined).heic).toBe(false);
  });

  it('the converted upload is named .jpg', () => {
    expect(heicDisplayName('IMG_0001.HEIC')).toBe('img_0001.jpg');
    expect(heicDisplayName('Holiday photo.heif')).toBe('holiday photo.jpg');
    expect(heicDisplayName('plain.png')).toBe('plain.png');
  });

  it('a corrupt heic is refused as unreadable, not as unavailable', () => {
    const limits = uploadLimits(true);
    const corrupt = new Uint8Array(200).fill(7);
    expect(sniffHeic(corrupt)).toBe('invalid');
    expect(heicUploadError(photo('broken.heic'), sniffHeic(corrupt), limits)).toBe('heic_invalid');
    expect(uploadErrorMessage('heic_invalid')).toBe('This HEIC file could not be read. It may be damaged or a multi-photo file. Export it as JPEG or PNG and try again.');
    expect(heicUploadError(photo('ok.heic'), sniffHeic(ftyp('heic')), limits)).toBeNull();
  });

  it('a heic sequence is refused as unreadable on every path that sniffs it', () => {
    const limits = uploadLimits(true);
    // By bytes (brand `msf1` or `hevc`) and by the MIME type the browser reports.
    for (const brand of ['msf1', 'hevc', 'hevm']) expect(sniffHeic(ftyp(brand))).toBe('sequence');
    expect(heicUploadError(photo('burst.heic'), sniffHeic(ftyp('msf1')), limits)).toBe('heic_invalid');
    expect(heicUploadError(photo('burst.heic', 'image/heic-sequence'), sniffHeic(ftyp('heic')), limits)).toBe('heic_invalid');
    expect(heicUploadError(photo('burst.heif', 'image/heif-sequence'), 'heic', limits)).toBe('heic_invalid');
  });

  it('the decode runs under the configured imagick limits and puts the previous ones back', () => {
    // No decode happens in the browser: the limits are the ones Cloudflare Images enforces on its input, and checking
    // them never touches the shared upload limits.
    const limits = uploadLimits(true);
    const before = JSON.stringify(limits);
    expect(HEIC_INPUT_LIMITS).toEqual({maxBytes: 10 * 1024 * 1024, maxSide: 12000, maxPixels: 100_000_000});
    const big = new File([new Uint8Array(HEIC_INPUT_LIMITS.maxBytes + 1)], 'huge.heic', {type: 'image/heic'});
    expect(heicUploadError(big, 'heic', limits)).toBe('too_large');
    expect(heicUploadError(photo(), 'heic', limits)).toBeNull();
    expect(JSON.stringify(limits)).toBe(before);
  });

  it('builds transformation urls for sources inside and outside the media domain', () => {
    expect(cloudflareImageUrl(BASE, 'format=jpeg', `${BASE}/a/b.heic`)).toBe(`${BASE}/cdn-cgi/image/format=jpeg/a/b.heic`);
    expect(cloudflareImageUrl(`${BASE}/`, 'format=jpeg', 'https://other.example/a.heic')).toBe(`${BASE}/cdn-cgi/image/format=jpeg/https://other.example/a.heic`);
    expect(cloudflareImageUrl(null, 'format=jpeg', `${BASE}/a.heic`)).toBeNull();
    expect(heicPreviewUrl(null, `${BASE}/a.heic`)).toBeNull();
  });
});
