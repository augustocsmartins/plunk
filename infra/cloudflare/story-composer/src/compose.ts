/**
 * Composição do Story, porte de TryPost `MediaOptimizer::fitToCanvas` (app/Services/Media/MediaOptimizer.php:123):
 * - proporção do canvas (diferença < 0,01): só reduz ao canvas e codifica em JPEG qualidade 90, sem fundo;
 * - outra proporção: a imagem é escalada para caber (sem cortar), centralizada sobre uma cópia desfocada e clareada.
 */
export const FIT_QUALITY = 90;
export const GAMMA = 1.3;
export const RATIO_TOLERANCE = 0.01;

export interface ImagesBinding {
  info(stream: ReadableStream<Uint8Array>): Promise<{width?: number; height?: number; format: string}>;
  input(stream: ReadableStream<Uint8Array>): ImageTransformer;
}
export interface ImageTransformer {
  transform(options: Record<string, unknown>): ImageTransformer;
  draw(overlay: ImageTransformer, options?: Record<string, unknown>): ImageTransformer;
  output(options: {format: string; quality?: number}): Promise<{response(): Response}>;
}

const stream = (bytes: ArrayBuffer): ReadableStream<Uint8Array> => new Response(bytes).body!;

export interface ComposeOptions {
  width: number;
  height: number;
  blur: number;
}

/** Posição e tamanho do primeiro plano: a imagem escalada para caber no canvas, centralizada. */
export function foregroundBox(source: {width: number; height: number}, canvas: {width: number; height: number}) {
  const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
  const width = Math.min(canvas.width, Math.max(1, Math.round(source.width * scale)));
  const height = Math.min(canvas.height, Math.max(1, Math.round(source.height * scale)));
  return {width, height, left: Math.floor((canvas.width - width) / 2), top: Math.floor((canvas.height - height) / 2)};
}

export async function composeStory(images: ImagesBinding, bytes: ArrayBuffer, {width, height, blur}: ComposeOptions): Promise<Response> {
  const info = await images.info(stream(bytes));
  if (!info.width || !info.height) throw new Error('unreadable image');
  const source = {width: info.width, height: info.height};

  if (Math.abs(source.width / source.height - width / height) < RATIO_TOLERANCE) {
    const out = await images.input(stream(bytes)).transform({width, height, fit: 'scale-down'}).output({format: 'image/jpeg', quality: FIT_QUALITY});
    return out.response();
  }

  const box = foregroundBox(source, {width, height});
  const foreground = images.input(stream(bytes)).transform({width: box.width, height: box.height, fit: 'contain'});
  const out = await images
    .input(stream(bytes))
    .transform({width, height, fit: 'cover', blur, gamma: GAMMA})
    .draw(foreground, {top: box.top, left: box.left})
    .output({format: 'image/jpeg', quality: FIT_QUALITY});
  return out.response();
}
