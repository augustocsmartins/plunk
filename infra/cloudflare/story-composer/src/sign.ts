/**
 * Assinatura do pedido: HMAC-SHA256 (hexadecimal) de `<src>\n<width>\n<height>` com o segredo compartilhado.
 * É determinística de propósito: a mesma imagem gera sempre a mesma URL, então o cache e as novas tentativas da
 * Meta (que busca a URL mais de uma vez) acertam o mesmo resultado. O mesmo cálculo existe em
 * apps/api/src/services/media/MediaTransforms.ts (WorkerStoryComposer): mantenha os dois iguais.
 */
const encoder = new TextEncoder();

export const canonical = (src: string, width: number, height: number): string => `${src}\n${width}\n${height}`;

const importKey = (secret: string, usage: KeyUsage): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, [usage]);

const toHex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function sign(secret: string, src: string, width: number, height: number): Promise<string> {
  const key = await importKey(secret, 'sign');
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(canonical(src, width, height))));
}

/** Verifica em tempo constante (crypto.subtle.verify). Assinatura que não é hexadecimal válido é recusada. */
export async function verify(secret: string, src: string, width: number, height: number, signature: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const bytes = new Uint8Array(signature.match(/../g)!.map(h => parseInt(h, 16)));
  const key = await importKey(secret, 'verify');
  return crypto.subtle.verify('HMAC', key, bytes, encoder.encode(canonical(src, width, height)));
}
