# Etapa 1: implantacao em https://forge-2.versaware.com.br

Cloudflare -> cloudflared (Mac) -> 127.0.0.1:3001 -> container `plunk` (nginx 8088 -> api/web).
Banco: `plunk_development` no container `postgres-db-1`. Redis/minio/ntfy: containers `plunk-*`.

## Arquivos (fora do repositorio)
- `/Users/augustoc/.plunk-forge/up.sh` (`up.sh build` reconstroi a imagem antes)
- `/Users/augustoc/.plunk-forge/compose.forge.yml` (dominio, URIs, porta 3001, DISABLE_SIGNUPS, TRUST_PROXY=2)
- `/Users/augustoc/.plunk-forge/compose.hostdb.yml` e `Dockerfile.lowmem` (banco no host, build com pouca memoria)

## Iniciar / parar
- Iniciar: `/Users/augustoc/.plunk-forge/up.sh`
- Parar: `docker stop plunk`
- Logs: `docker logs -f plunk`
- Build com pouca memoria: construir os estagios um a um (`docker build -f ~/.plunk-forge/Dockerfile.lowmem --target deps|prod-deps|builder .`), depois `up.sh build`.

## Configuracao
- DASHBOARD_URI=https://forge-2.versaware.com.br, API_URI=.../api (nginx faz proxy de /api/).
- API/LANDING/WIKI_DOMAIN usam nomes `.invalid` para nao colidir. Landing e wiki nao sao expostos.
- Cookie de sessao: secure, SameSite=Lax, dominio `.versaware.com.br`.
- DISABLE_SIGNUPS=true. TRUST_PROXY=2 (nginx + cloudflared). Verificado: XFF forjado nao e usado, a API ve o IP real.

## Rollback
1. `docker stop plunk && docker rm plunk`
2. `docker tag plunk-rollback plunk:local-fixes`
3. Restaurar o banco (as migracoes renomearam tabelas):
   `docker exec postgres-db-1 psql -U postgres -c "DROP DATABASE plunk_development" -c "CREATE DATABASE plunk_development"` e
   `docker exec -i postgres-db-1 pg_restore -U postgres -d plunk_development < .git/retratos/plunk_development-antes-etapa1.dump`
4. Subir a imagem antiga com o `up.sh` antigo do scratchpad da sessao (porta 9000) ou `docker compose` equivalente.
5. `docker exec plunk-redis redis-cli FLUSHALL`

Backup: `.git/retratos/plunk_development-antes-etapa1.dump` (pg_dump -Fc).

## Etapa 2: canais sociais e Instagram (implantado em 2026-11-29)

Migracao `20261129120000_add_social_channels` (tabelas `social_accounts` e `webhook_events`). O container roda `server.js` e `worker.js` (PM2).

### Credenciais da Meta
- `/Users/augustoc/.plunk-forge/secrets.env` (chmod 600): `SOCIAL_TOKEN_ENCRYPTION_KEY`. Gerada uma vez; nao troque, pois tokens ja cifrados deixariam de abrir.
- `/Users/augustoc/.plunk-forge/instagram.env` (chmod 600): preencha `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `FACEBOOK_APP_SECRET` e troque `INSTAGRAM_ENABLED=true`. `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` ja esta gerado: use o mesmo valor no painel da Meta.
- Webhook na Meta: `https://forge-2.versaware.com.br/api/webhooks/incoming/meta`. Redirect OAuth conforme o plano da etapa 2.
- O `up.sh` carrega os dois arquivos; o compose os repassa ao container.

### Reiniciar
`/Users/augustoc/.plunk-forge/up.sh` (recria so o container `plunk`). Com `INSTAGRAM_ENABLED=false` as rotas da Meta respondem 404.

### Rollback da etapa 2
1. `docker stop plunk && docker rm plunk && docker tag plunk-rollback-etapa1 plunk:local-fixes`
2. Banco: `docker exec postgres-db-1 psql -U postgres -c "DROP DATABASE plunk_development" -c "CREATE DATABASE plunk_development"` e
   `docker exec -i postgres-db-1 pg_restore -U postgres -d plunk_development < .git/retratos/plunk_development-antes-etapa2.dump`
3. Subir com o `up.sh` (a imagem antiga ignora as variaveis novas) e `docker exec plunk-redis redis-cli FLUSHALL`.

Backup: `.git/retratos/plunk_development-antes-etapa2.dump` (pg_dump -Fc).
