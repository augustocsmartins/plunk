# Etapa 1: linha de base (antes de qualquer alteração)

Branch `etapa-1`, árvore sem alterações de código. Medido em 29/11/2026.

## Ambiente

- Rede `etapa1`, contêineres `etapa1-pg` (imagem `pgvector/pgvector:pg16`, a mesma do `postgres-db-1`; usuário/senha `etapa1`) e `etapa1-redis` (`redis:7-alpine`). Nenhum outro contêiner foi tocado.
- Script: `/private/tmp/claude-501/etapa1.sh` (funções `etapa1_up` e `dk`) e o invólucro `/private/tmp/claude-501/run.sh`.
- Uso (precisa de **bash**, não zsh, por causa da expansão de `$V`):
  `bash /private/tmp/claude-501/run.sh '<comando no contêiner>'`
- `.env` e `.env.local` são mascarados com `-v /dev/null:/app/.env` (e `.env.local`); não foram lidos.
- Imagem `node:24.22.1-slim` não estava em cache; foi baixada.

## Comandos e resultados

| Comando (dentro do contêiner) | Resultado |
|---|---|
| `yarn install --immutable` | exit 0 (1744 pacotes, ~85 s) |
| `yarn workspace @plunk/db db:generate` | gera o Prisma Client |
| `yarn vitest run --project plunk --project web --project mcp --maxWorkers=2` | **95 arquivos, 1864 testes aprovados, 0 falhas** (~3 min) |
| `yarn build --filter=@plunk/shared... ` e `yarn build --filter=@plunk/email` | ok (necessário antes do tsc) |
| `yarn tsc --noEmit -p packages/shared/tsconfig.json` | 0 erros |
| `yarn tsc --noEmit -p apps/api/tsconfig.json` | 0 erros |
| `yarn tsc --noEmit -p apps/mcp/tsconfig.json` | 0 erros |
| `yarn tsc --noEmit -p apps/web/tsconfig.json` | 0 erros |

Falhas já existentes: nenhuma. Critério da etapa: 1864 aprovados e 0 erros de tipo.

## O que o plano tinha de errado

1. A role/bancos no `postgres-db-1` foram substituídos por `etapa1-pg` (decisão do orquestrador); a rede é `etapa1`, não `postgres_default`.
2. A função `dk` do plano não funciona em zsh (sem separação de palavras de `$V`); usar bash.
3. Sem variáveis de ambiente obrigatórias, 27 testes falham (`LANDING_URI is not defined`) já que o `.env` é mascarado. Foram adicionadas ao `dk`: `JWT_SECRET`, `API_URI`, `DASHBOARD_URI`, `LANDING_URI`, `WIKI_URI`, `AWS_SES_*` com valores fictícios.
4. `yarn workspace api exec tsc` não existe (`tsc` só no `node_modules` da raiz) e não há script `typecheck`; usar `yarn tsc --noEmit -p <app>/tsconfig.json`.
5. O tsc só passa depois de compilar `@plunk/db`, `@plunk/types`, `@plunk/shared` e `@plunk/email` (`yarn build`); sem isso aparecem erros falsos "Cannot find module '@plunk/...'". Os `dist/` gerados são ignorados pelo git.
6. `--maxWorkers=2` foi usado no vitest por precaução de memória; `YARN_TASK_POOL_CONCURRENCY=2` adicionado.
