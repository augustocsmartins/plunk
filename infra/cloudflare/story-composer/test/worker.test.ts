import {afterEach, describe, expect, it, vi} from 'vitest';

import {foregroundBox, composeStory, type ImagesBinding} from '../src/compose.js';
import {handle, type Env} from '../src/index.js';
import {sign, verify} from '../src/sign.js';

const SECRET = 'segredo-de-teste';
const SRC = 'https://media.example.com/a/foto.png';

/** IMAGES simulado: registra a cadeia de chamadas em vez de processar pixels. */
function fakeImages(dims: {width: number; height: number}) {
  const calls: Array<{op: string; args: unknown}> = [];
  const chain = (label: string) => {
    const t: any = {
      transform: (o: unknown) => (calls.push({op: `${label}.transform`, args: o}), t),
      draw: (_o: unknown, p: unknown) => (calls.push({op: `${label}.draw`, args: p}), t),
      output: async (o: unknown) => (calls.push({op: `${label}.output`, args: o}), {response: () => new Response('JPEG', {headers: {'content-type': 'image/jpeg'}})}),
    };
    return t;
  };
  let n = 0;
  const images: ImagesBinding = {info: async () => ({...dims, format: 'image/png'}), input: () => chain(`in${n++}`)};
  return {images, calls};
}

const env = (images: ImagesBinding, extra: Partial<Env> = {}): Env => ({IMAGES: images, STORY_COMPOSER_SECRET: SECRET, ALLOWED_SRC_ORIGINS: 'https://media.example.com', ...extra});

async function signed(src = SRC, width = 1080, height = 1920, base = 'https://story.example.com/') {
  const url = new URL(base);
  url.search = new URLSearchParams({src, width: String(width), height: String(height), sig: await sign(SECRET, src, width, height)}).toString();
  return new Request(url);
}

afterEach(() => vi.unstubAllGlobals());

describe('assinatura', () => {
  it('é estável e confere só com os mesmos dados e o mesmo segredo', async () => {
    const sig = await sign(SECRET, SRC, 1080, 1920);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(await sign(SECRET, SRC, 1080, 1920)).toBe(sig);
    expect(await verify(SECRET, SRC, 1080, 1920, sig)).toBe(true);
    expect(await verify(SECRET, SRC + 'x', 1080, 1920, sig)).toBe(false);
    expect(await verify(SECRET, SRC, 1080, 1921, sig)).toBe(false);
    expect(await verify('outro', SRC, 1080, 1920, sig)).toBe(false);
    expect(await verify(SECRET, SRC, 1080, 1920, 'zz')).toBe(false);
  });
});

describe('composição', () => {
  it('centraliza a imagem escalada para caber (sem cortar)', () => {
    expect(foregroundBox({width: 1600, height: 900}, {width: 1080, height: 1920})).toEqual({width: 1080, height: 608, left: 0, top: 656});
    expect(foregroundBox({width: 500, height: 2000}, {width: 1080, height: 1920})).toEqual({width: 480, height: 1920, left: 300, top: 0});
  });

  it('proporção 9:16 só reduz e codifica em JPEG 90, sem fundo', async () => {
    const {images, calls} = fakeImages({width: 2160, height: 3840});
    await composeStory(images, new ArrayBuffer(4), {width: 1080, height: 1920, blur: 100});
    expect(calls).toEqual([
      {op: 'in0.transform', args: {width: 1080, height: 1920, fit: 'scale-down'}},
      {op: 'in0.output', args: {format: 'image/jpeg', quality: 90}},
    ]);
  });

  it('outra proporção: fundo coberto, desfocado e clareado, com a imagem desenhada no centro', async () => {
    const {images, calls} = fakeImages({width: 1600, height: 900});
    await composeStory(images, new ArrayBuffer(4), {width: 1080, height: 1920, blur: 80});
    expect(calls).toContainEqual({op: 'in1.transform', args: {width: 1080, height: 1920, fit: 'cover', blur: 80, gamma: 1.3}});
    expect(calls).toContainEqual({op: 'in0.transform', args: {width: 1080, height: 608, fit: 'contain'}});
    expect(calls).toContainEqual({op: 'in1.draw', args: {top: 656, left: 0}});
    expect(calls).toContainEqual({op: 'in1.output', args: {format: 'image/jpeg', quality: 90}});
  });
});

describe('Worker', () => {
  it('recusa método, parâmetros, assinatura e origem inválidos sem tocar a rede', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const {images} = fakeImages({width: 10, height: 10});
    const e = env(images);

    expect((await handle(new Request('https://w.dev/', {method: 'POST'}), e)).status).toBe(405);
    expect((await handle(new Request('https://w.dev/?src=x'), e)).status).toBe(400);
    expect((await handle(new Request(`https://w.dev/?src=${encodeURIComponent(SRC)}&width=0&height=1920&sig=x`), e)).status).toBe(400);
    expect((await handle(new Request(`https://w.dev/?src=${encodeURIComponent(SRC)}&width=1080&height=1920&sig=${'0'.repeat(64)}`), e)).status).toBe(403);
    expect((await handle(await signed(), {...e, STORY_COMPOSER_SECRET: ''})).status).toBe(500);

    const evil = await signed('https://evil.example.org/x.png');
    expect((await handle(evil, e)).status).toBe(403);
    const http = await signed('http://media.example.com/x.png');
    expect((await handle(http, e)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('baixa, compõe e responde JPEG com cache longo', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal('fetch', fetchMock);
    const {images} = fakeImages({width: 1600, height: 900});
    const res = await handle(await signed(), env(images));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(await res.text()).toBe('JPEG');
    expect(fetchMock).toHaveBeenCalledWith(SRC, {redirect: 'error'});
  });

  it('usa o cache: acerto não baixa de novo; erro de composição não é guardado', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1])));
    vi.stubGlobal('fetch', fetchMock);
    const {images} = fakeImages({width: 1600, height: 900});
    const store = new Map<string, Response>();
    const cache = {match: async (r: Request) => store.get(r.url)?.clone(), put: async (r: Request, res: Response) => void store.set(r.url, res)};
    const waits: Promise<unknown>[] = [];
    const ctx = {waitUntil: (p: Promise<unknown>) => void waits.push(p)};

    const first = await handle(await signed(), env(images), cache, ctx);
    await Promise.all(waits);
    expect(first.status).toBe(200);
    expect(store.size).toBe(1);
    const second = await handle(await signed(), env(images), cache, ctx);
    expect(await second.text()).toBe('JPEG');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const broken = {info: async () => ({format: 'x'}), input: () => ({}) as never} as unknown as ImagesBinding;
    const bad = await handle(await signed(SRC, 1000, 1000), env(broken), cache, ctx);
    expect(bad.status).toBe(422);
    expect(store.size).toBe(1);
  });

  it('responde 502 quando a origem falha e 413 quando o arquivo passa do limite', async () => {
    const {images} = fakeImages({width: 1600, height: 900});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', {status: 404})));
    expect((await handle(await signed(), env(images))).status).toBe(502);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(50))));
    expect((await handle(await signed(), env(images, {MAX_SOURCE_BYTES: '10'}))).status).toBe(413);
  });
});
