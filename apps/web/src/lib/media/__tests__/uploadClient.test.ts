import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({fetch: vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>()}));
vi.mock('../../network', () => ({network: {fetch: mocks.fetch}}));

import {uploadLimits} from '../mediaType';
import {directUpload, isRetryable, MAX_CONCURRENT_UPLOADS, MediaUploadQueue, resetUploadSlots, UploadError, type UploadedMedia} from '../uploadClient';

const media = (name: string): UploadedMedia => ({id: `m-${name}`, path: `p/${name}`, url: `https://m.test/${name}`, type: 'image', mime_type: 'image/png', original_filename: name, size: 10, upload_token: `t-${name}`, created_at: '2030-01-01T00:00:00.000Z', meta: {}});
const png = (name: string, size = 10) => new File([new Uint8Array(size)], name, {type: 'image/png'});
const heic = (name = 'IMG_1.HEIC') => new File([new Uint8Array(64)], name, {type: 'image/heic'});

/** An upload the test finishes (or fails) by hand. */
function controlled() {
  const pending = new Map<string, {resolve: (item: UploadedMedia) => void; reject: (error: unknown) => void; signal: AbortSignal; progress: (percent: number) => void}>();
  const upload = (file: File, handlers: {signal: AbortSignal; onProgress: (percent: number) => void}) =>
    new Promise<UploadedMedia>((resolve, reject) => pending.set(file.name, {resolve, reject, signal: handlers.signal, progress: handlers.onProgress}));
  return {pending, upload};
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function make(overrides: Partial<ConstructorParameters<typeof MediaUploadQueue>[0]> = {}) {
  const ready: Array<{name: string; key: string}> = [];
  const control = controlled();
  const queue = new MediaUploadQueue({workspaceId: 'ws', limits: () => uploadLimits(false), onReady: (item, key) => void ready.push({name: item.original_filename, key}), upload: control.upload, ...overrides});
  return {queue, ready, control};
}

beforeEach(() => resetUploadSlots());
afterEach(() => mocks.fetch.mockReset());

// Ported from TryPost: resources/js/composables/useMediaUpload.ts (browser-test behaviors of the composer upload tray).
describe('uploadClient: queue', () => {
  it('checks every file against the limits before anything is sent', () => {
    const {queue, control} = make();
    queue.add([new File(['x'], 'notes.txt', {type: 'text/plain'}), png('big.png', 11 * 1024 * 1024), heic()]);
    expect(queue.getSnapshot().entries.map(entry => (entry.state === 'error' ? entry.reason : entry.state))).toEqual(['unsupported_type', 'too_large', 'heic_unavailable']);
    const tooLarge = queue.getSnapshot().entries[1]!;
    expect(tooLarge.state === 'error' && tooLarge.limitBytes).toBe(10 * 1024 * 1024);
    expect(control.pending.size).toBe(0);
    expect(queue.getSnapshot().failed).toBe(true);
    expect(queue.getSnapshot().busy).toBe(false);
  });

  it('runs at most three uploads at once and starts the next when one finishes', async () => {
    const {queue, control} = make();
    queue.add(['a', 'b', 'c', 'd', 'e'].map(name => png(`${name}.png`)));
    await tick();
    expect(MAX_CONCURRENT_UPLOADS).toBe(3);
    expect([...control.pending.keys()]).toEqual(['a.png', 'b.png', 'c.png']);
    control.pending.get('a.png')!.resolve(media('a.png'));
    await tick();
    expect(control.pending.has('d.png')).toBe(true);
    expect(control.pending.has('e.png')).toBe(false);
  });

  it('shares the limit of three across every queue on the page', async () => {
    const first = make();
    const second = make();
    first.queue.add(['a', 'b'].map(name => png(`${name}.png`)));
    second.queue.add(['c', 'd'].map(name => png(`${name}.png`)));
    await tick();
    expect(first.control.pending.size + second.control.pending.size).toBe(3);
  });

  it('hands finished items over in the order the files were added', async () => {
    const {queue, ready, control} = make();
    queue.add(['a', 'b', 'c'].map(name => png(`${name}.png`)));
    await tick();
    control.pending.get('c.png')!.resolve(media('c.png'));
    control.pending.get('b.png')!.resolve(media('b.png'));
    await tick();
    expect(ready).toEqual([]);
    control.pending.get('a.png')!.resolve(media('a.png'));
    await tick();
    expect(ready.map(item => item.name)).toEqual(['a.png', 'b.png', 'c.png']);
    expect(queue.getSnapshot().entries).toEqual([]);
  });

  it('reports progress and clears a cancelled upload without calling onReady', async () => {
    const {queue, ready, control} = make();
    queue.add([png('a.png')]);
    await tick();
    control.pending.get('a.png')!.progress(40);
    const entry = queue.getSnapshot().entries[0]!;
    expect(entry.state === 'uploading' && entry.progress).toBe(40);
    queue.cancel(entry.key);
    expect(control.pending.get('a.png')!.signal.aborted).toBe(true);
    control.pending.get('a.png')!.reject(new DOMException('Aborted', 'AbortError'));
    await tick();
    expect(queue.getSnapshot().entries).toEqual([]);
    expect(ready).toEqual([]);
  });

  it('marks a network failure retryable and retries it', async () => {
    const {queue, ready, control} = make();
    queue.add([png('a.png')]);
    await tick();
    control.pending.get('a.png')!.reject(new TypeError('offline'));
    await tick();
    const failed = queue.getSnapshot().entries[0]!;
    expect(failed).toMatchObject({state: 'error', reason: 'network'});
    expect(isRetryable('network')).toBe(true);
    expect(isRetryable('too_large')).toBe(false);
    queue.retry(failed.key);
    await tick();
    control.pending.get('a.png')!.resolve(media('a.png'));
    await tick();
    expect(ready).toHaveLength(1);
  });

  it('shows the server message of a refused upload and does not offer a retry', async () => {
    const {queue, control} = make();
    queue.add([png('a.png')]);
    await tick();
    control.pending.get('a.png')!.reject(new UploadError('rejected', 'File contents do not match the declared type'));
    await tick();
    const entry = queue.getSnapshot().entries[0]!;
    expect(entry).toMatchObject({state: 'error', reason: 'rejected', message: 'File contents do not match the declared type'});
    queue.retry(entry.key);
    expect(queue.getSnapshot().entries[0]!.state).toBe('error');
  });

  it('refuses a heic whose bytes are not a readable heic once the server takes the format', async () => {
    const {queue, control} = make({limits: () => uploadLimits(true)});
    queue.add([heic('broken.heic')]);
    await tick();
    expect(control.pending.size).toBe(0);
    expect(queue.getSnapshot().entries[0]).toMatchObject({state: 'error', reason: 'heic_invalid'});
  });

  it('waits for imports in the order they started and keeps the file it replaces', () => {
    const replaced: Array<string | null | undefined> = [];
    const {queue, ready} = make({onReady: (item, _key, replaces) => void (replaced.push(replaces), ready.push({name: item.original_filename, key: item.id}))});
    queue.addPending('i1', 'Photo one', 'old-1');
    queue.addPending('i2', 'Photo two');
    queue.resolvePending('i2', media('two.png'));
    expect(ready).toEqual([]);
    queue.resolvePending('i1', media('one.png'));
    expect(ready.map(item => item.name)).toEqual(['one.png', 'two.png']);
    expect(replaced).toEqual(['old-1', null]);
    queue.addPending('i3', 'Photo three');
    queue.resolvePending('i3', null);
    expect(queue.getSnapshot().imports[0]).toMatchObject({state: 'error', reason: 'import_failed'});
  });

  it('aborts what is running and empties the queue when disposed', async () => {
    const {queue, control} = make();
    queue.add([png('a.png')]);
    await tick();
    queue.dispose();
    expect(control.pending.get('a.png')!.signal.aborted).toBe(true);
    expect(queue.getSnapshot().entries).toEqual([]);
  });
});

describe('uploadClient: direct upload to a presigned url', () => {
  const ticket = {token: 'tok-1', mediaId: 'm1', key: 'ws/uploads/a.png', url: 'https://r2.test/put?sig=1', headers: {'Content-Type': 'image/png'}, expiresIn: 900, maxBytes: 10};
  const completed = {id: 'm1', uploadToken: 'tok-1', url: 'https://midia.test/ws/uploads/a.png', path: 'ws/uploads/a.png', type: 'image', mimeType: 'image/png', originalFilename: 'a.png', size: 10, meta: {width: 40, height: 20}};

  it('asks for the url with the measured size, puts the bytes to storage itself and confirms', async () => {
    const calls: string[] = [];
    mocks.fetch.mockImplementation(async (method, path, body) => {
      calls.push(`${method} ${path}`);
      if (path.endsWith('/complete')) return {success: true, data: completed};
      expect(body).toEqual({filename: 'a.png', contentType: 'image/png', size: 10, width: 40, height: 20});
      return {success: true, data: ticket};
    });
    const put = vi.fn(async (_url: string, _headers: Record<string, string>, _file: File, options?: {onProgress?: (percent: number) => void}) => void options?.onProgress?.(100));
    const onProgress = vi.fn();
    const item = await directUpload({workspaceId: 'ws', file: png('a.png'), measure: async () => ({width: 40, height: 20}), put, onProgress});
    expect(calls).toEqual(['POST /workspaces/ws/media/uploads', 'POST /workspaces/ws/media/uploads/tok-1/complete']);
    expect(put).toHaveBeenCalledWith(ticket.url, ticket.headers, expect.any(File), expect.objectContaining({onProgress}));
    expect(onProgress).toHaveBeenCalledWith(100);
    expect(item).toEqual({id: 'm1', path: 'ws/uploads/a.png', url: completed.url, type: 'image', mime_type: 'image/png', original_filename: 'a.png', size: 10, upload_token: 'tok-1', created_at: expect.any(String), meta: {width: 40, height: 20}});
  });

  it('reports a refused request as rejected with the server text, and a storage failure as a server error', async () => {
    mocks.fetch.mockRejectedValueOnce(Object.assign(new Error('File type is not supported'), {status: 400}));
    await expect(directUpload({workspaceId: 'ws', file: png('a.png'), measure: async () => ({})})).rejects.toMatchObject({reason: 'rejected', serverMessage: 'File type is not supported'});

    mocks.fetch.mockResolvedValueOnce({success: true, data: ticket});
    await expect(directUpload({workspaceId: 'ws', file: png('a.png'), measure: async () => ({}), put: async () => Promise.reject(new UploadError('server'))})).rejects.toMatchObject({reason: 'server'});

    mocks.fetch.mockResolvedValueOnce({success: true, data: ticket});
    await expect(directUpload({workspaceId: 'ws', file: png('a.png'), measure: async () => ({}), put: async () => Promise.reject(new TypeError('offline'))})).rejects.toMatchObject({reason: 'network'});
  });

  it('never confirms an upload the user cancelled', async () => {
    mocks.fetch.mockResolvedValueOnce({success: true, data: ticket});
    const abort = new DOMException('Aborted', 'AbortError');
    await expect(directUpload({workspaceId: 'ws', file: png('a.png'), measure: async () => ({}), put: async () => Promise.reject(abort)})).rejects.toBe(abort);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });
});
