# Etapa 1: progresso (A.1, A.2, A.3 feitas)

## Feito
- A.1: migração `20261128120000_rename_project_to_workspace/migration.sql` (só RENAME: tabela, enum, 14 colunas `projectId`, 15 constraints, 25 índices + 5 índices do background-index-builder com `IF EXISTS`). Gerada a partir do catálogo de um banco com as migrações antigas. Dados preservados (1 workspace, 1 contact, 1 membership antes e depois). `prisma migrate diff --exit-code`: "No difference detected", exit 0. Sem DROP/CREATE.
- A.2: script perl em 316 arquivos (lista em `/private/tmp/claude-501/arquivos.txt`). Regra com `project(?!ed)` para não quebrar `projectedUsage`. Excluídos além do plano: `.eslintrc.js` (`project: true` do parser), `issue-pr-review.json` (histórico), `apps/wiki/scripts/generate-openapi.js` (`projectRoot`), `apps/web/AGENTS.md` e `docs/superpowers`. Revertidos à mão (sentido genérico): `open-source-email-platform.tsx`, `vs/sendgrid.tsx`, `DifferenceSnippets.tsx` ("warm-up project"), `OpenSourceSnippets.tsx`, `apps/smtp/README.md`.
- A.3: 17 arquivos renomeados com `git mv`; pasta vazia `pages/projects` removida.
- Verificado: tsc sem erros em shared, api, mcp, web (após db:generate e build).

## Falta (A.4/A.5)
- `CLAUDE.md` (excluído do script): linhas de `AUTO_PROJECT_DISABLE` e `DISABLE_SIGNUPS` à mão.
- Conferir A.4 (greps de `activeProject`, `/projects`), chaves duplicadas do `pt-BR.json`, lint/ordem de imports, esvaziar filas Redis de dev (pedir autorização).
- `git grep -i project` restante: apenas `CampaignService.ts` (`projectedUsage`) e exclusões do plano.
- Suíte: 1864/1864 aprovados após reverter `ContactNormalization.migration.test.ts` para `projectId` (ele lê uma migração antiga; exceção intencional). Os `-e` acima: esse arquivo também fica fora do script.

## A.4 e A.5 (verificação, revisão cética)
- Conferido no código: chaves Redis (`domain:workspace:`, `ratelimit:*:workspaceId`, `billing:*`, `security:<id>:*`), tag SES `plunk-workspace`, cabeçalho `X-Workspace-Id` (só em `auth.ts` e `network.ts`; o CORS não tem lista de cabeçalhos permitidos, nada a renomear), `activeWorkspaceId` (11 usos, sem `activeProject`), rotas (`grep /projects` sem saída), MCP (`workspaces`/`WorkspaceKeys`, parâmetro `workspace`), `AUTO_WORKSPACE_DISABLE` em turbo.json, docker-compose, constants, SecurityService, teste, `apps/api/.env.example`, `.env.self-host.example` e `environment-variables.mdx`.
- Índices: os 5 do `background-index-builder` batem com os `ALTER INDEX IF EXISTS` da migração; SQL cru sem `"projectId"`/`"projects"` (só o teste de migração antiga, intencional).
- `git grep -i project` (A.5.1): restam só `.eslintrc.js` (`project: true`), `projectedUsage`, `projectRoot` do generate-openapi, `issue-pr-review.json` (histórico), o teste de migração antiga e prosa genérica revertida (landing, smtp README). `projeto` em `apps`: nenhum.
- `pt-BR.json`: parse ok, 1886 chaves, 0 duplicadas, 0 `t('...workspace...')` sem chave; 3 chaves "não usadas" são mensagens da API traduzidas dinamicamente (existem em `auth.ts`/`WhatsAppService.ts`). Gênero masculino consistente ("o workspace"); sem erro de "a/an" em inglês.
- `openapi.json` e wiki: renomeados de forma coerente (`workspaceId`, "The workspace is ...").
- `CLAUDE.md`: só `AUTO_PROJECT_DISABLE` para `AUTO_WORKSPACE_DISABLE` e "project(s)" nas 3 linhas de workspace desabilitado/phishing; "Project Overview" intocado.
- Testes: 95 arquivos, 1864 aprovados, 0 falhas. tsc: 0 erros em shared, api, mcp, web. `prisma migrate diff --exit-code`: "No difference detected", exit 0.
- Lint: NÃO executado; o repo usa `.eslintrc.js` com ESLint 9 sem `eslint.config.js` (falha já na linha de base, e não há script `eslint` nos workspaces). A ordem de imports não foi verificada.
- Nenhum dano de substituição cega encontrado; nenhuma correção de código foi necessária.

### O que o usuário deve fazer
- Renomear no `.env`/`.env.local` e no ambiente de produção `AUTO_PROJECT_DISABLE` para `AUTO_WORKSPACE_DISABLE` (não li os arquivos).
- Esvaziar as filas/chaves do Redis de desenvolvimento antes de subir (jobs antigos têm `projectId`); sessões do navegador reescolhem o workspace (`activeWorkspaceId`).
- Atualizar o MCP/agentes: parâmetro `project` virou `workspace`; `throttle.scope` agora é `'workspace'`.
- Rodar `yarn workspace @plunk/db migrate:dev`/`migrate:prod` para aplicar o rename.

## B.1 a B.4 (convite por link, API)

Migração `20261128130000_add_workspace_invitations` (só CREATE; `migrate diff --exit-code` = 0). Modelo `WorkspaceInvitation` (`workspace_invitations`), enum `WorkspaceInvitationStatus`. Serviço: `apps/api/src/services/InvitationService.ts`; rotas em `Workspaces.ts` e `Invitations.ts` (registrado em `app.ts`). Tipos em `@plunk/types` (`invitation.ts`), schemas em `@plunk/shared` (`MembershipSchemas.invite`, `InvitationSchemas`, `AuthenticationSchemas.signup.inviteToken`).

### Endpoints (todos respondem `{success: true, data}`; erros como o resto da API)
- `POST /workspaces/:id/invitations` (sessão, ADMIN/OWNER do workspace; 403 MEMBER, 404 não membro). Body `{email, role?: 'ADMIN'|'MEMBER'}` (padrão MEMBER; OWNER dá 400). `data`: `{id, email, role, status, expiresAt, createdAt, inviteUrl}`. `inviteUrl` = `<DASHBOARD_URI>/auth/signup?invite=<token>` (token de 24 caracteres só dentro da URL). Mesmo e-mail de novo reaproveita a linha e gera outro link (o antigo morre). E-mail que já é membro: 409.
- `GET /workspaces/:id/invitations?cursor=<id>&limit=20` (mesmo acesso). `data`: `{invitations: [...mesmo formato], cursor: string|null, hasMore}`. Só PENDING e não vencidos; `Cache-Control: no-store`.
- `DELETE /workspaces/:id/invitations/:invitationId` (mesmo acesso). `data: {message}`. Outro workspace ou já não pendente: 404.
- `GET /invitations/:token` (público, 30 req/min por IP, 429 com `Retry-After`). `data: {email, workspaceName, role}`. Qualquer token inválido (inexistente, revogado, aceito, vencido, malformado): 404 idêntico, `{error: 'This invitation is invalid or has expired'}`.
- `POST /invitations/accept` (sessão, e-mail verificado). Body `{token}`. `data: {workspaceId, workspaceName, role}`. 404 inválido; 403 se o e-mail da conta difere (sem maiúsculas).
- `POST /auth/signup` ganha `inviteToken` opcional. Token inutilizável ou e-mail diferente: `{success:false, data:'This invitation is invalid or has expired'}` (também com `DISABLE_SIGNUPS=false`). Sem token, nada muda. Com token válido a conta nasce com o e-mail do convite normalizado e a participação, na mesma transação.

### Segurança
Token `randomBytes(18)` (144 bits), uso único (`updateMany` com `status: PENDING` e `count === 1`; teste de concorrência), vincula ao e-mail, vence em 14 dias, nunca concede OWNER (schema, serviço e aceite) nem altera quem já é OWNER. Conta existente com o e-mail do convite não é tomada: o cadastro responde "já associado" e o convite continua PENDING; só o aceite logado com o mesmo e-mail a vincula. Sessão obrigatória nas rotas de admin (chave de API não cria convite).

### Desvios do plano
- Aceite exige e-mail verificado (`requireEmailVerified`), contra conta pré-criada por terceiro; o cadastro por convite não exige (como decidido no plano).
- Aceite de membro existente muda o papel para o do convite, exceto OWNER (OpenReply não protegia).
- Limite de taxa só no GET público; sem variável de ambiente nova (constantes no código).
- Listagem paginada por cursor (id), não prevista no plano. `invalidateCache` do `MembershipService` passou a `public`.
- Cadastro: o corpo é validado antes da checagem de `DISABLE_SIGNUPS` (corpo inválido dá 400 mesmo em instalação fechada).
- Teste extra `Auth.signup.open.test.ts` (regressão com `DISABLE_SIGNUPS=false`, arquivo separado porque a constante é lida no import). `invitationLink.test.ts` (web) fica com B.5.
- Fábrica `createWorkspaceInvitation` em `test/helpers/factories.ts`.

## B.5 revisão do convite (correções)

- Revisão da UI web: `signup.tsx` comparado com o HEAD; nada perdido (OAuth, e-mail/senha, aviso de cadastro fechado, redirecionamento para `/workspaces/create` após o rename). Antes das correções: 102 arquivos, 1924 testes, tsc limpo.
- 1: `GET /invitations/:token` virou `POST /invitations/lookup` (token no corpo). Corpos de requisição não são gravados em log nem em `api_requests` (só caminho, status, IP, erro). Link agora `/auth/signup#invite=<token>` (fragmento; nunca chega ao servidor). Web lê o fragmento (`useInvitationFragment`). Teste confirma que `api_requests` não contém o token.
- 2: nova `TRUST_PROXY` (número de proxies, 0-10, padrão 0; `true` é recusado para não permitir falsificar IP). `app.set('trust proxy', n)`. `docker-compose.yml` usa `1` (nginx embutido, que anexa `$remote_addr` ao X-Forwarded-For). Documentada em `apps/api/.env.example`, `.env.self-host.example` e wiki. Testes: sem proxy confiável o XFF é ignorado; com 1 salto cada cliente conta separado e prefixo forjado não vale.
- 3: remover ou rebaixar a MEMBER revoga os convites PENDING feitos pelo usuário naquele workspace (mesma transação).
- 4: workspace desativado: criar dá 403; consulta, aceite e cadastro tratam como convite inválido (404 genérico).
- 5: `claim` casa `id` E `token` (teste com rotação entre leitura e aceite).
- 6: aceite nunca altera o papel de quem já é membro (desvio intencional do OpenReply); convite é consumido e a resposta mostra o papel real.
- Resultado final: 104 arquivos, 1941 testes aprovados, 0 falhas (plunk + web + mcp). tsc: 0 erros em shared, api, mcp, web. `prisma migrate diff --exit-code`: ver linha abaixo.
