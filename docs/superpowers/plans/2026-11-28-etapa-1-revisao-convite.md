# Revisão defensiva: convite por link (etapa-1)

Somente leitura do código; nada executado. Severidade: A alta, M média, B baixa.

## Problemas verificados

### 1. [A] Token do convite gravado em log e no banco
- `apps/api/src/utils/logger.ts:125-128` (`logger.path` = `originalUrl` sem query), usado em `logger.ts:140,158` (console) e `middleware/requestLogger.ts:166` (coluna `ApiRequest.path`, tabela `api_requests`).
- Cenário: `GET /invitations/:token` (`controllers/Invitations.ts:53`) leva o token no caminho. Cada consulta grava o bearer token em texto claro no log e no banco, com o IP. Quem lê logs, backup do banco ou painel de requisições usa o link (se o e-mail ainda não tiver conta, assume o cadastro e entra no workspace). O vazamento persiste até o convite vencer (14 dias).
- Correção: redigir o segmento em `logger.path` (ex.: `/invitations/:token` por regex `^/invitations/[^/]+$`), ou mover o token para `POST /invitations/lookup` com corpo. Teste: após a consulta, `api_requests.path` não contém o token. Avaliar apagar registros já gravados.

### 2. [M] Limite de taxa quebrado atrás de proxy (um IP para todos)
- `controllers/Invitations.ts:24` usa `req.ip`; não há `trust proxy` em `app.ts` (grep sem resultado); `app/constants.ts:184-187` admite que atrás do nginx `req.ip` é o endereço do proxy.
- Cenário: todos compartilham o contador `invitation:lookup:ip:<proxy>`. Um atacante faz 31 GET/min e a página de convite de todos devolve 429 (negação de serviço do fluxo). Contra adivinhação o limite é irrelevante (144 bits), então o único efeito real é o bloqueio.
- Correção: configurar `trust proxy` com o número exato de saltos (variável de ambiente, documentada nos 3 arquivos exigidos pelo CLAUDE.md) e só então limitar por IP; ou, enquanto não houver, limitar por IP somente quando `trust proxy` estiver ativo. O teste `Workspaces.invitations.test.ts:158` não cobre proxy.

### 3. [M] Convite sobrevive a quem o criou (remoção/rebaixamento do admin)
- `services/InvitationService.ts:141-166` (`findValid`) e `:219-253` (`claim`) não consultam o `invitedByUserId` nem o papel atual dele; `MembershipService.removeMember/updateRole` (`MembershipService.ts:231,275`) não tocam em convites.
- Cenário: admin malicioso (ou comprometido) cria convite ADMIN para um e-mail dele, é rebaixado/removido; o convite continua PENDING por até 14 dias e concede ADMIN. O `inviteUrl` também continua listado para os outros admins.
- Correção: ao remover ou rebaixar (para MEMBER) um membro, revogar convites PENDING com `invitedByUserId = userId` naquele workspace (ou revalidar no `claim` que o convidante ainda é ADMIN/OWNER). Sem teste hoje.

### 4. [B] Workspace desativado aceita convites
- `findValid` (`InvitationService.ts:142-146`) seleciona só `workspace.name`; não checa `disabled`. `POST /workspaces/:id/invitations` (`Workspaces.ts:353`) usa `isAuthenticated`, sem o bloqueio de desativado que existe em `middleware/auth.ts:157,226,293` para chave de API.
- Cenário: workspace suspenso por abuso continua criando convites e recebendo contas/membros novos (e, com signup fechado, reabre a entrada de contas).
- Correção: recusar (mesmo 404 genérico) quando `workspace.disabled`, no `findValid` e no `create`.

### 5. [B] Janela entre rotação e aceite do mesmo convite
- `claim` (`InvitationService.ts:225-228`) casa por `id` + PENDING, não por token. `create` (`:88-106`) renova o token na mesma linha.
- Cenário: o aceite lê o token antigo (`findValid`/`acceptForNewUser`), o admin gera novo link ("o antigo morre") e o aceite conclui em seguida com o token já revogado. Janela de milissegundos; o aceitante tinha o link válido um instante antes.
- Correção: incluir `token` no `where` do `updateMany` do `claim`.

### 6. [B] Aceite pode rebaixar membro existente
- `InvitationService.ts:248-252`: o papel do convite sobrescreve o atual (só OWNER é protegido). Convite MEMBER emitido antes de a pessoa virar ADMIN rebaixa o ADMIN ao aceitar. Correção: manter o maior papel (nunca rebaixar). Teste `InvitationService.test.ts:187` cobre só promoção/OWNER.

## Testes ausentes
- Token fora de logs/`api_requests` (problema 1).
- Remoção/rebaixamento do convidante; workspace desativado (3, 4).
- Rotação concorrente com aceite (5); rebaixamento pelo aceite (6).
- Rate limit com proxy/`X-Forwarded-For`; Redis fora (fail-open) sem teste.
- Convite ADMIN criado por ADMIN (não OWNER) e cursor de outro workspace/inexistente na listagem.

## Verificado e correto
- Permissões: `requireAdminAccess` (`MembershipService.ts:104-116`) dá 404 para não membro e 403 para MEMBER; as três rotas de admin passam por ele; `revoke` casa `workspaceId` + `id` + PENDING (sem acesso cruzado); listagem filtra por `workspaceId`; só sessão (JWT), sem chave de API.
- Token: `randomBytes(18)`, `@unique`; uso único via `updateMany` com PENDING e `count === 1`; mesma resposta 404 para todo token inválido; `Cache-Control: no-store` na consulta e na listagem; token não vai para Redis (só o IP na chave).
- Papel: OWNER bloqueado no schema, no `create` e no `claim`; owner existente nunca alterado.
- Cadastro: vincula ao e-mail normalizado, conta e aceite na mesma transação, rollback se perder a corrida, sem tomada de conta existente; mensagens iguais para token inválido e e-mail diferente.
- Aceite exige sessão e e-mail verificado e compara e-mail normalizado; cache de membership invalidado.
- Membro removido: convite ACCEPTED não reutiliza; novo acesso exige novo convite (upsert renova e invalida o link antigo). Workspace excluído: `onDelete: Cascade`. Usuário convidante excluído: `SetNull`.
- Migração: só CREATE, índices para token, e-mail e listagem paginada por cursor; unique `(workspaceId, email)`.
- Contador de taxa: `SET NX` + `INCR` atômico em `MULTI`, janela fixa, fail-open documentado.
