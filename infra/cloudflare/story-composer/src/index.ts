import {composeStory, type ImagesBinding} from './compose.js';
import {verify} from './sign.js';

export interface Env {
  IMAGES: ImagesBinding;
  STORY_COMPOSER_SECRET: string;
  ALLOWED_SRC_ORIGINS: string;
  BLUR_RADIUS?: string;
  MAX_SOURCE_BYTES?: string;
}

const MAX_DIMENSION = 4096;
const CACHE_CONTROL = 'public, max-age=31536000, immutable';

const text = (status: number, body: string): Response => new Response(body, {status, headers: {'content-type': 'text/plain; charset=utf-8'}});

const dimension = (value: string | null): number | null => {
  if (value === null || !/^\d{1,4}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= MAX_DIMENSION ? n : null;
};

/** Lê o corpo respeitando o limite, mesmo quando o servidor não informa content-length. */
async function readLimited(response: Response, limit: number): Promise<ArrayBuffer | null> {
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > limit || !response.body) return declared > limit ? null : response.arrayBuffer();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

export async function handle(request: Request, env: Env, cache: Pick<Cache, 'match' | 'put'> | null = null, ctx?: {waitUntil(p: Promise<unknown>): void}): Promise<Response> {
  if (request.method !== 'GET') return text(405, 'method not allowed');
  if (!env.STORY_COMPOSER_SECRET) return text(500, 'worker not configured');

  const params = new URL(request.url).searchParams;
  const src = params.get('src') ?? '';
  const width = dimension(params.get('width'));
  const height = dimension(params.get('height'));
  if (!src || width === null || height === null) return text(400, 'invalid parameters');

  // A assinatura vem antes de qualquer acesso à rede: sem ela o Worker não é um proxy aberto.
  if (!(await verify(env.STORY_COMPOSER_SECRET, src, width, height, params.get('sig') ?? ''))) return text(403, 'invalid signature');

  let source: URL;
  try {
    source = new URL(src);
  } catch {
    return text(400, 'invalid src');
  }
  const allowed = env.ALLOWED_SRC_ORIGINS.split(',').map(o => o.trim().replace(/\/+$/, '')).filter(Boolean);
  if (source.protocol !== 'https:' || !allowed.includes(source.origin)) return text(403, 'source not allowed');

  const cached = await cache?.match(request);
  if (cached) return cached;

  const limit = Number(env.MAX_SOURCE_BYTES) > 0 ? Number(env.MAX_SOURCE_BYTES) : 25 * 1024 * 1024;
  const upstream = await fetch(source.href, {redirect: 'error'}).catch(() => null);
  if (!upstream || !upstream.ok) return text(502, 'source unavailable');
  const bytes = await readLimited(upstream, limit);
  if (bytes === null) return text(413, 'source too large');

  const blur = Math.min(250, Math.max(1, Number(env.BLUR_RADIUS) || 100));
  let composed: Response;
  try {
    composed = await composeStory(env.IMAGES, bytes, {width, height, blur});
  } catch {
    return text(422, 'could not process image');
  }

  const response = new Response(composed.body, {status: 200, headers: {'content-type': 'image/jpeg', 'cache-control': CACHE_CONTROL}});
  if (cache) ctx?.waitUntil(cache.put(request, response.clone()));
  return response;
}

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> =>
    handle(request, env, (globalThis as unknown as {caches: {default: Cache}}).caches.default, ctx),
};
