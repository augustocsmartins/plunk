# Story Composer (Cloudflare Worker)

Compõe a imagem do Story do Instagram/Facebook em 1080x1920: se a proporção não for 9:16, a imagem é escalada para caber
(sem cortar) e centralizada sobre uma cópia dela mesma desfocada e clareada. Se já for 9:16, só é reduzida e
recodificada em JPEG qualidade 90. Porte de `MediaOptimizer::fitToCanvas` do TryPost; o Plunk só monta a URL assinada.

## Como funciona

`GET /?src=<url da imagem>&width=1080&height=1920&sig=<hmac>`

- `sig` é o HMAC-SHA256 (hex) de `src\nwidth\nheight` com o segredo compartilhado. Sem assinatura válida: 403, antes de
  qualquer acesso à rede. Só são lidas imagens das origens de `ALLOWED_SRC_ORIGINS` (https).
- A resposta é JPEG com `cache-control` de 1 ano (`immutable`) e fica no cache da Cloudflare (a URL é determinística).
- Limites: lados de 1 a 4096 px; arquivo de origem até `MAX_SOURCE_BYTES` (25 MB); redirecionamentos recusados.

## Deploy (conta Cloudflare)

Requer Node 20+ na sua máquina (ou rode dentro de um contêiner).

```bash
cd infra/cloudflare/story-composer
npm install
npx wrangler login
```

1. Em `wrangler.jsonc`, troque `ALLOWED_SRC_ORIGINS` pelo domínio público do R2 (o mesmo de `S3_PUBLIC_URL`, por exemplo
   `https://media.seudominio.com`). Várias origens: separe por vírgula.
2. O binding `images` (`IMAGES`) já está no arquivo; o Cloudflare Images precisa estar disponível na conta (o plano
   gratuito tem limite de transformações únicas por mês; veja o painel em Images).
3. Gere e grave o segredo (guarde o mesmo valor para o Plunk):
   ```bash
   openssl rand -hex 32
   npx wrangler secret put STORY_COMPOSER_SECRET
   ```
4. `npx wrangler deploy`. A URL `https://plunk-story-composer.<sua-conta>.workers.dev` já responde.
5. Rota própria (opcional): descomente `routes` em `wrangler.jsonc` com um domínio da sua zona
   (`"custom_domain": true`) e rode o deploy de novo.
6. No `.env` do Plunk (API e worker de filas):
   ```
   MEDIA_STORY_COMPOSER_URL=https://story.seudominio.com
   MEDIA_STORY_COMPOSER_SECRET=<o mesmo valor do passo 3>
   ```
   Reinicie a API. Sem essas variáveis o Story vai como está e o post registra `story_not_composed`.

Para trocar o segredo: `wrangler secret put` de novo e atualize o `.env` do Plunk (URLs antigas deixam de valer; o
Plunk gera a URL na hora de publicar).

## Ajustes

`BLUR_RADIUS` (1 a 250, padrão 100) controla o desfoque. A escala do desfoque da Cloudflare Images não é a do Imagick
(sigma 55 no TryPost), então o valor foi estimado: compare visualmente após o deploy e ajuste.

## Testes (sem credenciais)

Os testes simulam o binding `IMAGES` e o `fetch`; não chamam a Cloudflare.

```bash
npm install && npm test
```

No repositório do Plunk, dentro do contêiner de testes: `cd infra/cloudflare/story-composer && /app/node_modules/.bin/vitest run`.
