# Especificação funcional: conexão e manutenção de contas sociais

Escopo: Instagram (Instagram Login e Login via Facebook), Facebook, Threads, TikTok, YouTube, Pinterest e Telegram.
Destino: reimplementação em TypeScript.

## 0. Convenções

- Toda afirmação cita `repo:caminho:linha`. `T` = `/Users/augustoc/Desenvolvimento/versaware/trypost`. `O` = `/Users/augustoc/Desenvolvimento/versaware/openreply`.
- Só descrevo o que li. O que não li está na seção 11.
- Nomes de variáveis de ambiente aparecem sem valores. Nenhum `.env` foi lido.
- "Estado" da conta no TryPost: `connected`, `disconnected`, `token_expired` (T:app/Enums/SocialAccount/Status.php:9-11).

## 1. Arquitetura comum do TryPost (vale para todas as plataformas, salvo nota)

### 1.1 Fluxo de conexão por redirecionamento

1. `GET connect/{rede}` (rotas em T:routes/app.php:135-141 para TikTok, YouTube, Facebook, Instagram, Instagram-Facebook, Threads e Pinterest). O callback é `GET accounts/{rede}/callback` (T:routes/app.php:164-176). A confirmação é `GET|POST connect/{platform}/finish` (T:routes/app.php:157-158).
2. O `connect` exige a plataforma habilitada; caso contrário responde 403 (T:app/Http/Controllers/Auth/SocialController.php:52-57). Exige a permissão `manageAccounts` no workspace atual (T:app/Http/Controllers/Auth/FacebookController.php:33).
3. `rememberConnectSession` grava na sessão um `PendingConnection` com plataforma, workspace, `reconnect` (id da conta a reconectar), `return_to` e a flag `switch=1` (T:SocialController.php:296-305, 311-314). O `reconnect` só vale se a conta pertencer ao workspace e à mesma rede (T:SocialController.php:320-336).
4. Os escopos pedidos ficam congelados na sessão (`requested_scopes`, T:app/Support/Social/PendingConnection.php:45). Eles vêm da lista configurada, mais os escopos de publicação e os `required_scopes` que faltarem (T:app/Support/ChannelPermissions.php:57-70). Por isso um escopo de publicação sempre é pedido, mesmo que a variável `*_SCOPES` o omita.
5. A sessão de conexão expira em 15 min (T:PendingConnection.php:29, 105, 128).
6. No callback (`connectWorkspace`):
   - Cancelamento do consentimento: `error` em `access_denied`, `user_cancelled_login` ou `user_cancelled_authorize`, ou `error_reason=user_denied`. Resulta no estado `cancelled` (T:SocialController.php:42, 188-219, 512).
   - Sessão ausente resulta em `session_expired` (T:SocialController.php:196-198).
   - O usuário sem permissão `manageAccounts` recebe `workspace_not_found` (T:SocialController.php:200-204).
7. Escopos concedidos: `reportedScopes` normaliza o que a rede informou. Se a rede não informou nenhum, assume os escopos pedidos, porque "grant desconhecido não é recusa" (T:SocialController.php:221-238).
8. Recusa por falta de escopo de publicação (`refusalForMissingPublishScopes`): falha com `publish_permission_missing` e não grava conta (T:SocialController.php:256-269, 44, 513).
   - Exceção: se a sessão é antiga e não tem `requested_scopes` e nada foi concedido, a conexão reinicia sozinha (T:SocialController.php:277-294).
9. `offerIdentities` filtra as identidades oferecidas (T:SocialController.php:347-393):
   - Em reconexão, oferece só o cartão que está sendo reconectado.
   - Em conexão nova, esconde uma identidade já "sentada" sob outra plataforma da mesma rede (Instagram direto vs. via Facebook). Uma já conectada na mesma plataforma continua visível.
   - Lista vazia gera `pages_read_incomplete` (se a listagem foi incompleta), `wrong_account`/`channel_not_found`/`page_not_found` (se reconexão) ou `all_connected`.
10. Tela de confirmação: lista cartões sem tokens (T:SocialController.php:99-120, 526-539). Há URL de "tentar de novo" e de "trocar de conta" (`switch=1`) (T:SocialController.php:541-555).
11. `finish`: grava as identidades escolhidas (T:SocialController.php:126-179, 565-580).
    - Os avatares são copiados antes, fora da transação (T:SocialController.php:431-437).
    - Tudo vai numa transação.
    - `connectIdentity` usa o lock `social_connect:{workspace}:{rede}` por 10 s, esperando até 5 s. Se o lock estourar, lança "conexão em andamento" (T:app/Models/SocialAccount.php:153-180).
    - Os valores gravados forçam `status=connected`, `error_message=null`, `disconnected_at=null` (T:SocialController.php:439-444).
12. Reconexão (`persistIdentity`) (T:SocialAccount.php:186-228):
    - Só reaproveita a linha se o provedor devolveu a mesma identidade. Caso contrário lança `identityMismatch`.
    - Reconectar pela outra variante da rede (Instagram direto para Facebook, e vice-versa) move o cartão e os alvos ainda não publicados (T:SocialAccount.php:209-223).
    - Identidade: o mesmo `platform_user_id`; ou, entre as duas plataformas Instagram, o mesmo id profissional (`InstagramFacebook` = `platform_user_id`; `Instagram` = `meta.ig_user_id`) (T:SocialAccount.php:253-285).
13. Conta nova recebe padrões de canal (`ApplyChannelDefaults`) (T:SocialAccount.php:240-242, 293-296).

### 1.2 Armazenamento de credenciais

- `access_token` e `refresh_token` têm cast `encrypted`; `access_token` está em `$hidden` (T:SocialAccount.php:88-89, 105-106).
- Os logs de falha passam por `TokenRedactor` (T:app/Services/Social/TokenRefreshClient.php:68-70; lista de campos em T:app/Services/Social/TokenRedactor.php:17).

### 1.3 Desconexão (comum a todas as redes)

`DELETE channels/{account}` (T:routes/app.php:150) chama `SocialController::disconnect` (T:SocialController.php:59-94):

1. Exige `manageAccounts` e que a conta seja do workspace atual (403 se não for).
2. Dentro de `ReflowChannelQueue::withLock` e de uma transação, apaga os posts do canal (`DeleteChannelPosts::forAccount`) e depois a conta.
3. Se a fila estiver ocupada (`QueueBusyException`), volta com erro flash.
4. Pausa os "repurposes" dependentes e avisa por banner.
5. Nas linhas 59-94 não há chamada de revogação ao provedor.

### 1.4 Ciclo de saúde (comum)

Agenda (T:routes/console.php:29-31):

| Rotina | Frequência | Efeito |
|---|---|---|
| `social:refresh-expiring-tokens` | a cada 15 min | refresh proativo |
| `social:check-upcoming-connections` | a cada 15 min | verifica contas com post na próxima hora |
| `social:check-connections` | diária | varredura de todas as contas |

Refresh proativo (T:app/Console/Commands/RefreshExpiringTokens.php:25-50):

- Escolhe contas `connected` com `token_expires_at` não nulo.
- Instagram e Threads (as que "estendem" o token): janela de 1 dia antes de expirar.
- As demais: janela de 30 min.
- Despacha `RefreshSocialToken` em lotes de 50.

Job `RefreshSocialToken` (T:app/Jobs/RefreshSocialToken.php):

- `tries=1`, único por conta por 900 s (linhas 23-27, 31-34).
- Chama `refreshToken` direto, sem verificar antes. Se rodou, grava `last_verified_at` (linhas 36-46).
- `PlatformUnavailableException`: só registra log (linhas 47-52).
- `TokenExpiredException` (linhas 53-63):
  - Instagram/Threads: marca `token_expired` imediatamente.
  - Demais: antes confere se o `access_token` atual ainda funciona (`verifyAccessToken`) e, se funcionar, não marca.
- Esse fallback só dá "benefício da dúvida" para indisponibilidade, `ConnectionException` e `ModelNotFound` (linhas 91-104).

`ConnectionVerifier::refreshToken` (T:app/Services/Social/ConnectionVerifier.php:238-289):

- Lock `token_refresh:{id}` por 120 s (REFRESH_LOCK_SECONDS, linha 63). Timeouts de 30 s de leitura e 10 s de conexão (linhas 54-56).
- Sem o lock: recarrega a conta. Se o token já estiver vencido, lança `PlatformUnavailable` (transitório). Caso contrário retorna `false` (linhas 242-256).
- Plataformas sem fluxo de refresh (Facebook, Instagram-Facebook, Mastodon, Telegram, Discord) retornam `false` (linhas 258-263; T:app/Enums/SocialAccount/Platform.php:391-398).
- Se o `refresh_token` armazenado difere do da instância, adota a linha do banco e não refaz (linhas 265-271).
- Atualização persistida só com token não vazio: um 200 sem token lança `PlatformUnavailable` (linhas 137-167).

Classificação de falha de refresh (T:app/Services/Social/TokenRefreshClient.php:50-88):

| Resposta | Resultado |
|---|---|
| Erro de conexão, 5xx ou 429 | `PlatformUnavailable` (transitório) |
| Outro 4xx | `TokenExpired` |
| 4xx com classificador que diz "não é token morto" | `PlatformUnavailable` |

`verify()` (T:ConnectionVerifier.php:71-102):

- Token já vencido: refresh e depois verificação (`refreshThenVerify`).
- Token válido: chama o endpoint de verificação primeiro, para não rotacionar `refresh_token` à toa.
- Se der `TokenExpired` e a plataforma tem fluxo de refresh, faz refresh e verifica uma vez. Sem fluxo (Facebook, Instagram-Facebook, Telegram), relança o erro (linhas 88-96).
- Se o refresh falhar mas outro processo já persistiu um token novo, verifica com ele (linhas 118-135).

Varredura diária `VerifyWorkspaceConnections` (T:app/Jobs/VerifyWorkspaceConnections.php):

- Pula conta `connected` verificada nas últimas 12 h (linhas 32, 70-75).
- Sucesso grava `last_verified_at` e promove `token_expired` para `connected` (linhas 79-87).
- `PlatformUnavailable` e exceção desconhecida contam como saudável (linhas 90-97, 121-130).
- `TokenExpired` (linhas 98-120):
  - 1ª falha: `token_expired` sem notificação individual.
  - 2ª falha seguida: `disconnected`.
  - Um e-mail-resumo ao dono (linhas 61-63, 136-148).

`VerifyUpcomingPostConnections` (T:app/Jobs/VerifyUpcomingPostConnections.php), disparado por `CheckUpcomingPostConnections` (T:app/Console/Commands/CheckUpcomingPostConnections.php:20-35):

- Considera posts agendados na próxima hora, pendentes, e sem aviso nas últimas 24 h.
- Só verifica quando o post mais próximo está a ≤30 min e a conta não foi verificada nos últimos 40 min (linhas 56, 62, 115-128).
- Conta já `token_expired`/`disconnected` não é reverificada; só avisa (com cooldown de 60 min e carência de 5 min) (linhas 43, 49, 103-112).

Estados (T:SocialAccount.php:522-587):

- `markAsTokenExpired` (lock de 10 s) só notifica se a conta estava `connected`.
- `markAsConnected` zera erro e `disconnected_at`.

## 2. Instagram, dois fluxos

### 2.1 TryPost, fluxo A: "Instagram Login" (`platform=instagram`)

**URLs e parâmetros**
- Authorize: `{INSTAGRAM_OAUTH_URL}/oauth/authorize?enable_fb_login=0&client_id&redirect_uri&response_type=code&scope=<vírgulas>&state&force_reauth=true` (T:app/Socialite/InstagramProvider.php:20-33). O padrão do host é `https://www.instagram.com` (T:config/trypost.php:646).
- Troca do code: POST multipart para `{INSTAGRAM_OAUTH_API}/oauth/access_token` (padrão `https://api.instagram.com`) (T:InstagramProvider.php:35-38, 62-72; T:config/trypost.php:647).
- A resposta pode vir em `data.0`. Os escopos vêm de `permissions` e são juntados por vírgula (T:InstagramProvider.php:74-80).
- Troca por token longo: GET `{INSTAGRAM_AUTH_API}/access_token` com `grant_type=ig_exchange_token`, `client_id`, `client_secret`, `access_token`. O host é `https://graph.instagram.com`, sem versão (T:InstagramProvider.php:83-102; T:config/trypost.php:644-645). O código comenta que, na prática, a API rejeita sem `client_id` (T:InstagramProvider.php:85-86).
- Perfil: GET `{INSTAGRAM_GRAPH_API}/me?fields=id,user_id,username,account_type,name,profile_picture_url` (T:InstagramProvider.php:40-50). O padrão do host é `https://graph.instagram.com/v25.0` (T:config/trypost.php:643).

**Escopos**
- Padrão de `INSTAGRAM_SCOPES`: `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`, `instagram_business_manage_comments` (T:config/trypost.php:634).
- Obrigatório: `instagram_business_basic`. Publicação exige `instagram_business_content_publish` (T:config/trypost.php:635-637).

**Variáveis de ambiente**
- `INSTAGRAM_CLIENT_ID`, `INSTAGRAM_CLIENT_SECRET`, `INSTAGRAM_CLIENT_REDIRECT` (T:config/services.php:94-96).
- `INSTAGRAM_ENABLED`, `INSTAGRAM_SCOPES`, `INSTAGRAM_GRAPH_API`, `INSTAGRAM_AUTH_API`, `INSTAGRAM_OAUTH_URL`, `INSTAGRAM_OAUTH_API` (T:config/trypost.php:633, 634, 643, 645-647).

**Identidade e conta**
- Uma conta por login. `platform_user_id` = `id` retornado por `/me`. `meta.ig_user_id` = `user_id` (id profissional). `meta.account_type` = `account_type` (T:InstagramController.php:50-69).
- O id profissional também é preenchido depois pelo verificador, se faltar (T:ConnectionVerifier.php:665-667, 700-715).

**Token**
- `token_expires_at` = agora + `expires_in` da resposta, ou, na falta, 5.184.000 s (60 dias) (T:InstagramController.php:63; T:Platform.php:436).
- `refresh_token` = o que o Socialite devolver (T:InstagramController.php:62). Após o refresh, `refresh_token` passa a ser igual ao `access_token` novo (T:ConnectionVerifier.php:550-554).

**Refresh**
- GET `{INSTAGRAM_AUTH_API}/refresh_access_token?grant_type=ig_refresh_token&access_token=<atual>` (T:ConnectionVerifier.php:539-545).
- Só um 4xx não transitório vira `TokenExpired`. Códigos Graph transitórios: 1, 2, 4, 17, 32, 80001, 80002, ou corpo não JSON (T:ConnectionVerifier.php:544; T:app/Services/Social/Meta/GraphError.php:54, 84-87).
- Janela proativa: 1 dia. Depois de expirado não há como renovar (T:RefreshExpiringTokens.php:20-24; T:RefreshSocialToken.php:54-57).

**Saúde**
- GET `{graph}/me?fields=id,username,user_id` (T:ConnectionVerifier.php:658-672).
- Falha vai para `GraphError::classifyVerifyFailure`: 5xx, 429 ou código transitório viram indisponível; qualquer outro erro vira `TokenExpired` (T:GraphError.php:94-118).

**Webhooks no TryPost**
- Não encontrei assinatura nem verificação de webhook da Meta em `app`, `config` ou `routes`. Uma busca por `hub.verify_token`, `X-Hub-Signature` e `subscribed_apps` retornou vazio. O único webhook é o do Telegram (T:routes/webhook.php:11).

### 2.2 TryPost, fluxo B: Instagram via Facebook (`platform=instagram-facebook`)

**URLs e parâmetros**
- Usa o driver `facebook` do Socialite (T:MetaController.php:20). Versão do Graph derivada do path de `INSTAGRAM_FACEBOOK_GRAPH_API`, padrão `https://graph.facebook.com/v25.0` (T:InstagramFacebookController.php:52-54, 264-267; T:config/trypost.php:667).
- O redirect é a rota `app.social.instagram-facebook.callback`, sobrescrevendo o do config (T:InstagramFacebookController.php:54, 103).
- Modo A, com `INSTAGRAM_FACEBOOK_CONFIG_ID` preenchido (T:InstagramFacebookController.php:51-66, 76-81; T:config/trypost.php:657):
  - Parâmetros `config_id` e `override_default_response_type=true`, e `auth_type=rerequest,reauthenticate` se `switch=1`.
  - Escopos zerados, e o parâmetro `scope` removido da URL.
  - Neste modo `requestedMetaScopes()` devolve `null` (T:InstagramFacebookController.php:84-91). A conferência de permissões lê todo `/me/permissions` e guarda só os `granted` (T:MetaController.php:62-69; T:GrantedPermissions.php:44-56, 77-85).
- Modo B, sem config id (T:InstagramFacebookController.php:68-73):
  - Pede os escopos configurados.
  - Usa `reRequest()`, ou `auth_type=rerequest,reauthenticate` quando `switch=1`.

**Escopos**
- Padrão de `INSTAGRAM_FACEBOOK_SCOPES`: `public_profile`, `pages_show_list`, `pages_read_engagement`, `business_management`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments` (T:config/trypost.php:658).
- Obrigatórios: `pages_show_list`, `pages_read_engagement`, `instagram_basic`. Publicação exige `instagram_content_publish` (T:config/trypost.php:659-661).

**Seleção de conta** (T:InstagramFacebookController.php:93-149)
1. `touchProfile` chama `/me?fields=id,name` com o token de usuário. É só para a revisão de app da Meta e a resposta é ignorada (T:MetaController.php:45-52).
2. Recusa se faltar escopo de publicação (T:MetaController.php:60-80).
3. `ManagedPages::forUser` percorre `/me/accounts` e, se `business_management` foi concedido, os portfólios (ver 3.1). Campos pedidos: `id,name,username,picture{url},access_token,instagram_business_account` (T:InstagramFacebookController.php:27).
4. Mantém só Páginas com `instagram_business_account.id` e com `access_token` (T:InstagramFacebookController.php:116-121).
5. Descreve cada conta Instagram (`username,name,profile_picture_url`) em lotes concorrentes de 20, timeout 15 s e conexão 5 s, usando o token da própria Página (T:InstagramFacebookController.php:39, 213-262). Passado o prazo, a Página conecta sem username/avatar (linhas 222-228).
6. `platform_user_id` = id da conta Instagram. O token guardado é o `access_token` da Página (T:InstagramFacebookController.php:186-198).

**Token**
- `refresh_token=null`, `token_expires_at=null` (T:InstagramFacebookController.php:197-198). Token de Página, sem fluxo de refresh (T:Platform.php:382-398).
- `meta.page_id` e `meta.page_name` são gravados (T:InstagramFacebookController.php:200-203).

**Saúde**
- GET `{graph}/me?fields=id,username` (T:ConnectionVerifier.php:679-691). Um 401 não dispara refresh (T:ConnectionVerifier.php:88-96).

**Caso de borda**
- Conta antiga do Instagram Login sem `ig_user_id`, ao ser movida para o Facebook, chama `verify()` antes para obter o id. Se a chamada falhar, só registra aviso (T:InstagramFacebookController.php:151-171).

**Variáveis de ambiente**
- Como o driver é `facebook`, usa `FACEBOOK_CLIENT_ID` e `FACEBOOK_CLIENT_SECRET` (T:config/services.php:87-88).
- Variáveis próprias: `INSTAGRAM_FACEBOOK_ENABLED`, `INSTAGRAM_FACEBOOK_CONFIG_ID`, `INSTAGRAM_FACEBOOK_SCOPES`, `INSTAGRAM_FACEBOOK_GRAPH_API`, `META_PAGE_WALK_SECONDS` (padrão 20) (T:config/trypost.php:656-658, 667, 139).

### 2.3 OpenReply (Instagram para DMs e comentários)

O OpenReply não separa por "plataforma". Há um interruptor por ambiente, `isUnifiedLogin()`: ligado quando `META_LOGIN_CONFIG_ID` existe (O:lib/env.ts:69-71). Cada conta grava `metaLogin` com `INSTAGRAM` ou `UNIFIED` (O:prisma/schema.prisma:154; O:app/api/instagram/callback/route.ts:87).

**Início** (O:app/api/instagram/connect/route.ts:6-31)
- Sem sessão: redireciona para `/login`. Sem papel de gestão: `/settings?instagram=forbidden`.
- Se faltarem variáveis, redireciona a `/settings?instagram=misconfigured&missing=<nomes>` (O:lib/env.ts:29-57).
- Exigidas em Instagram Login: `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `ENCRYPTION_KEY`, `NEXTAUTH_SECRET`. Em Unified: `META_LOGIN_CONFIG_ID`, `META_APP_ID`, `FACEBOOK_APP_SECRET`, `ENCRYPTION_KEY`, `NEXTAUTH_SECRET` (O:lib/env.ts:32-46).
- Redirect URI = `NEXTAUTH_URL` (padrão `http://localhost:3000`) + `/api/instagram/callback` (O:lib/env.ts:17-19; O:connect/route.ts:27).

**State** (O:lib/meta/oauth.ts:25-93)
- `base64url(JSON{workspaceId, ts})` + `.` + HMAC-SHA256 com `NEXTAUTH_SECRET`.
- Validade de 10 min. Rejeita `ts` não numérico ou futuro, e compara a assinatura com `timingSafeEqual`.

**Fluxo "Instagram Login"** (O:lib/meta/oauth.ts:112-121, 149-175)
- Authorize: `https://www.instagram.com/oauth/authorize` com `client_id`, `redirect_uri`, `scope=instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_manage_insights`, `response_type=code` e `state`.
- Token curto: POST urlencoded para `https://api.instagram.com/oauth/access_token`, que devolve `access_token` e `user_id`.
- Token longo (O:lib/meta/client.ts:924-939): GET `https://graph.instagram.com/{META_GRAPH_API_VERSION, padrão v25.0}/access_token?grant_type=ig_exchange_token&client_secret&access_token`. Não envia `client_id`. Padrão de `expires_in` = 5.184.000 s.
- Perfil: `/me` com `id,user_id,username,name,profile_picture_url,followers_count` (O:client.ts:741-761).
- Uma conta por login.

**Fluxo "Unified login"** (Login do Facebook com configuração) (O:oauth.ts:95-110, 128-147)
- Authorize: `https://www.facebook.com/dialog/oauth` com `client_id=META_APP_ID`, `config_id=META_LOGIN_CONFIG_ID`, `redirect_uri`, `response_type=code`, `prompt=login` e `state`. Não há parâmetro `scope`; as permissões e o seletor de ativos vêm da configuração.
- Troca: GET `https://graph.facebook.com/{versão}/oauth/access_token` com `client_secret=FACEBOOK_APP_SECRET`. O resultado é o token final (usuário de sistema do portfólio) e não identifica conta Instagram.
- Contas: GET `/me/assigned_instagram_accounts?fields=id,username` em `graph.facebook.com`. Se vier vazio, erro pedindo `business_management` na configuração (O:client.ts:712-728). Conecta cada conta atribuída (O:callback/route.ts:74-77, 91-138).
- Validade: lida com `debug_token`, usando o app token `META_APP_ID|FACEBOOK_APP_SECRET`. Se falhar, grava `null` e só se perde a data exibida (O:callback/route.ts:62-73; O:client.ts:987-1005).
- Em chamadas Unified, `me` é o usuário de sistema, então o id da conta é obrigatório (O:client.ts:733-739). O host de todas as chamadas é `graph.facebook.com` (O:client.ts:20-31).

**Gravação** (O:callback/route.ts:86-144)
- `instagramId` = `user_id` (id profissional), com fallback para `id`. Os webhooks casam por esse id (O:callback/route.ts:93-97).
- `canConnectInstagramAccount` recusa se o `instagramId` já existir em outro workspace, ou se o provedor existente for `ZERNIO` (O:lib/instagram-accounts.ts:15-20). Se nenhuma conta for permitida, redireciona a `/settings?instagram=already_connected` (O:callback/route.ts:140-144).
- Existente: `updateMany` com `workspaceId` e `provider: 'META'`. Novo: `create` (O:callback/route.ts:128-136).
- Token cifrado com AES-256-GCM e chave `ENCRYPTION_KEY` (hex de 64 caracteres). Formato: base64(iv16 | tag16 | cifra) (O:oauth.ts:22-24, 177-210; O:lib/env.ts:3, 21-27).
- A resposta a erro grava um `OperationalEvent` e redireciona com `reason` truncado em 200 caracteres (O:callback/route.ts:147-169).
- O callback não lê nem valida os escopos efetivamente concedidos (O:callback/route.ts:50-146).

**Assinatura de webhook por conta** (O:callback/route.ts:104-116; O:client.ts:959-979)
- POST `{graph}/{igId}/subscribed_apps` com `Authorization: Bearer` e corpo `{"subscribed_fields":["comments","messages"]}`.
- Falha apenas registra aviso e grava `webhookSubscribed=false`. A conta conecta mesmo assim.
- A busca por `subscribed_apps` e `subscribeInstagramAccountToWebhooks` em `*.ts` fora de testes só achou esse uso, no callback, mais o `webhookSubscribed:true` da rota Zernio. Nada reassina depois.

**Refresh** (O:app/api/cron/refresh-tokens/route.ts)
- Agenda: `0 5 * * *` (O:vercel.json:3-6); em self-host, um script chama o cron às 05h (O:scripts/cron.sh:62-67).
- Autorização: `Authorization: Bearer <CRON_SECRET ou, se vazio, NEXTAUTH_SECRET>` (linhas 9-17).
- Seleciona contas `provider=META`, `metaLogin=INSTAGRAM`, token não vazio e `tokenExpiresAt` não nulo e ≤ hoje+10 dias (linhas 6, 19-43). Contas Unified nunca são renovadas e precisam ser reconectadas (linhas 36-38).
- Faz GET `{graph}/refresh_access_token?grant_type=ig_refresh_token&access_token=<atual>` (O:client.ts:943-957). Em seguida cifra e grava o token novo e o novo `tokenExpiresAt` (cron:59-73).
- Falha: cria `OperationalEvent` com `source=TOKEN_REFRESH`, nível `ERROR`. Não altera nenhum estado da conta (cron:80-93).
- O mesmo cron também zera `dmsSentThisPeriod` por workspace (linhas 21-30).

**Verificação de saúde**
- O schema do `InstagramAccount` não tem campo de status (O:prisma/schema.prisma:144-169). Nos arquivos lidos não há rotina equivalente à varredura do TryPost.
- Erros Graph são tipados em `handleResponse` (O:client.ts:150-190):

| Código Graph | Classe |
|---|---|
| 190 | `TokenExpiredError` |
| 368, 4, 17, 613, 80002 | `RateLimitError` |
| 10, 100, 200 | `PermissionError` |
| demais | `MetaApiError` |

- O `dm-worker` consome esses tipos (O:lib/queue/dm-worker.ts:151-158). Não li o que ele faz com um `TokenExpiredError`, além de não tratá-lo como rejeição de template.

**Webhook: verificação e assinatura** (O:app/api/webhook/route.ts)
- `GET`: se `hub.mode=subscribe` e `hub.verify_token` for igual a `WEBHOOK_VERIFY_TOKEN` (comparação `===`), devolve `hub.challenge` com 200. Caso contrário 403 (linhas 10-24).
- `POST`: lê o corpo bruto e exige o cabeçalho `x-hub-signature-256`. A assinatura é `sha256=` + HMAC-SHA256 do corpo, e é aceita se casar com `FACEBOOK_APP_SECRET` **ou** `INSTAGRAM_APP_SECRET`, via `timingSafeEqual` (O:lib/meta/webhook.ts:3-33).
  - Sem cabeçalho: falso. Sem nenhum dos dois segredos: lança erro (linhas 7, 18-22).
  - Falha de assinatura: grava `OperationalEvent` `WARNING` com tamanho e prévia de 200 caracteres do corpo, e responde 401 (route.ts:30-52).
  - JSON inválido: 400. Falha de processamento: 500 (route.ts:54-69).
- O parsing de eventos de comentário (`parseCommentEvents`, `WebhookCommentEvent` com `originalMediaId` para anúncios) está em O:lib/meta/webhook.ts:35-70; só li o início.

### 2.4 Diferenças entre os dois repositórios para Instagram

| Tema | TryPost | OpenReply |
|---|---|---|
| Seleção de fluxo | Duas plataformas distintas (`instagram`, `instagram-facebook`), cada uma com rota própria (T:routes/app.php:138-139) | Um só botão. `META_LOGIN_CONFIG_ID` decide o fluxo e a conta guarda `metaLogin` (O:lib/env.ts:69; O:schema.prisma:154) |
| Authorize (Instagram Login) | `enable_fb_login=0` e `force_reauth=true` (T:InstagramProvider.php:25, 31) | Sem esses dois parâmetros (O:oauth.ts:112-121) |
| Escopos (Instagram Login) | Configuráveis, com `content_publish` e `manage_comments`; nenhum escopo de mensagens (T:config/trypost.php:634) | Fixos no código, com `manage_messages`, sem `content_publish` (O:oauth.ts:115-116) |
| Corpo da troca do code | multipart (T:InstagramProvider.php:64-72) | urlencoded (O:oauth.ts:157-161) |
| Token longo | Host sem versão (`graph.instagram.com`); envia `client_id` (T:InstagramProvider.php:87-94; T:config/trypost.php:644-645) | Host com versão (`graph.instagram.com/v25.0`); não envia `client_id` (O:client.ts:23-27, 927-930) |
| Refresh | Host sem versão (T:ConnectionVerifier.php:540) | Host com versão (O:client.ts:946) |
| Quem dispara o refresh | A cada 15 min, janela de 1 dia (T:console.php:31; T:RefreshExpiringTokens.php:35) | 1 vez por dia, janela de 10 dias (O:vercel.json:5; O:cron:6) |
| Reação a refresh que falha | Classificada (transitório vs. morto). Se morto: `token_expired` e e-mail (T:RefreshSocialToken.php:53-63; T:ConnectionVerifier.php:544) | Só `OperationalEvent`; sem estado de conta (O:cron:80-93) |
| Conta via Facebook | Tokens de Página, sem expiração, seleção entre Páginas com Instagram (T:InstagramFacebookController.php:93-149) | Token de usuário de sistema do portfólio e contas atribuídas; não renovável, expiração lida por `debug_token` (O:oauth.ts:128-147; O:client.ts:987-997) |
| Id guardado | `platform_user_id`=`id` (escopo do app) e `meta.ig_user_id`=`user_id` (T:InstagramController.php:56-67) | Só o id profissional (`user_id ?? id`) em `instagramId` (O:callback:97) |
| State | Sessão `PendingConnection` de 15 min (T:PendingConnection.php:29). Para Instagram o state é do Socialite (não li) | State assinado por HMAC, 10 min (O:oauth.ts:25-93) |
| Cifra do token | Cast `encrypted` do framework (T:SocialAccount.php:105-106) | AES-256-GCM manual (O:oauth.ts:181-194) |
| Seleção de conta | Tela de confirmação, com troca de conta e bloqueio de identidade duplicada (T:SocialController.php:99-120, 347-393) | Conecta automaticamente todas as contas atribuídas (Unified) ou a única (Login). Sem tela de escolha (O:callback:91-138) |
| Reconexão | Só aceita a mesma identidade (T:SocialAccount.php:205-207) | Atualiza a linha se for do mesmo workspace e `provider=META`; senão pula (O:callback:128-133) |
| Webhooks Meta | Nenhum encontrado (T:routes/webhook.php:11) | `subscribed_apps` na conexão e verificação GET e POST (O:client.ts:959; O:webhook/route.ts) |
| Saúde | `/me` por conta, 3 rotinas, estados e e-mail (seção 1.4) | Nenhuma verificação ativa nos arquivos lidos |
| Disconnect | Apaga posts e conta, sob lock (T:SocialController.php:72-76) | `deleteMany` por workspace, com `id` opcional; sem revogação nem remoção de assinatura (O:disconnect/route.ts:28-33) |

## 3. Facebook (Páginas), TryPost

**Fluxo** (T:FacebookController.php:27-100)
- Driver `facebook` do Socialite com `usingGraphVersion` derivado de `FACEBOOK_GRAPH_API`, padrão `https://graph.facebook.com/v25.0` (T:config/trypost.php:629; T:FacebookController.php:117-119).
- Usa `reRequest()`, ou `auth_type=rerequest,reauthenticate` quando `switch=1` (T:FacebookController.php:41-43; T:MetaController.php:29).
- O redirect vem de `FACEBOOK_CLIENT_REDIRECT` (T:config/services.php:89).
- As URLs de authorize e de token ficam no driver do Socialite, que não li.

**Escopos**
- Padrão de `FACEBOOK_SCOPES`: `public_profile`, `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `read_insights`, `business_management`, `pages_read_user_content`, `pages_manage_engagement` (T:config/trypost.php:619).
- Obrigatórios: `pages_show_list`, `pages_read_engagement`. Publicação exige `pages_manage_posts` (T:config/trypost.php:620-622).
- Só os escopos que o usuário não recusou (`declined`/`expired`) entram na lista de concedidos (T:GrantedPermissions.php:18, 77-88). Se algum de publicação estiver recusado: `publish_permission_missing`. Se estiver apenas indefinido, reinicia o consentimento (T:MetaController.php:71-79).

**Seleção de conta: percurso das Páginas** (`ManagedPages`, T:app/Services/Social/Meta/ManagedPages.php)
- `/me/accounts` é a base e é tudo-ou-nada: se falhar, aborta (linhas 22-25, 62, 96).
- Se `business_management` foi concedido, lê `/me/businesses` (até 100 portfólios, uma vez) e, para cada um, as bordas `owned_pages` e `client_pages`, 20 por rodada em pool. Cada página tem 100 itens e há no máximo 25 continuações de cursor (linhas 32-42, 98-100, 115-122, 230-263).
- A união é deduplicada por id. Páginas com token vêm antes (linhas 102-108).
- "Publicável" = tem `access_token`. O token só vem se o usuário tem papel na Página; estar apenas no portfólio não basta (linhas 74-89).
- Orçamento de tempo = `META_PAGE_WALK_SECONDS` (padrão 20 s), compartilhado entre as fases do callback (T:MetaController.php:39-43). Cada requisição é limitada a ≤15 s (ManagedPages.php:125-128).
- Resultado incompleto (timeout, throttling, teto) marca a lista como incompleta, e então `pages_read_incomplete` prevalece sobre as outras respostas (T:MetaController.php:88-101). Nesse caso nada é auto-conectado a partir de uma lista possivelmente truncada (ManagedPages.php:26-28).
- Sem Páginas: `no_facebook_pages`. Há Páginas sem token: `pages_missing_permission` (T:MetaController.php:96-100; T:FacebookController.php:23).

**Gravação** (T:FacebookController.php:71-91)
- `platform_user_id` = id da Página. Username e nome vêm da Página.
- `access_token` = token da Página. `refresh_token=null`, `token_expires_at=null`. `scopes` = concedidos.
- `meta.page_id`, `meta.user_id` e `meta.user_token`. O token de usuário fica guardado em `meta`, e não achei no `app` troca por token de usuário de longa duração (busca por `fb_exchange_token` só acha a lista de campos sensíveis do redator, T:TokenRedactor.php:17).

**Token**
- O código afirma que tokens de Página não expiram e não têm refresh (T:ConnectionVerifier.php:88-95; T:Platform.php:383-390, 427-429).

**Saúde**
- GET `{FACEBOOK_GRAPH_API}/me?fields=id,name` com o token da Página (T:ConnectionVerifier.php:718-730).
- Erro: `GraphError::classifyVerifyFailure` (seção 2.1). Sem refresh, `TokenExpired` já vai direto para o ciclo de estados.
- Para o rate limit de Páginas, a classe documenta os códigos 80001, 80002 e 32 como transitórios (T:GraphError.php:23-37, 54).

**Outras variáveis**
- `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET`, `FACEBOOK_CLIENT_REDIRECT` (T:config/services.php:87-89).
- `FACEBOOK_ENABLED`, `FACEBOOK_SCOPES`, `FACEBOOK_GRAPH_API`, `FACEBOOK_RUPLOAD_HOST` (T:config/trypost.php:618, 619, 629, 630). O `rupload` é de publicação, fora de escopo.

## 4. Threads, TryPost

**URLs** (T:ThreadsController.php:23-144)
- State próprio: 16 bytes aleatórios em hex, guardado na sessão como `threads_oauth_state` e comparado no callback. Divergência: `invalid_state` (linhas 33-34, 49, 53-55).
- Authorize: `{THREADS_OAUTH_URL}/oauth/authorize?client_id&redirect_uri&scope=<vírgulas>&response_type=code&state`. O padrão do host é `https://threads.net` (linha 44; T:config/trypost.php:689).
- Troca do code: POST form para `{THREADS_AUTH_API}/oauth/access_token` com `grant_type=authorization_code`. O padrão do host é `https://graph.threads.net` (linhas 59-65; T:config/trypost.php:688). Devolve token curto e `user_id`.
- Token longo: GET `{THREADS_AUTH_API}/access_token?grant_type=th_exchange_token&client_secret&access_token` (linhas 80-84). Se `access_token` vier ausente, mantém o curto (linha 95).
- Escopos reais: GET `{THREADS_GRAPH_API}/debug_token` (`input_token` = o próprio token), tolerante a falha, com timeouts de 15 s e 5 s (linhas 152-162). Se falhar, vale a lista pedida (via `reportedScopes`).
- Perfil: GET `{THREADS_GRAPH_API}/{userId}?fields=id,username,name,threads_profile_picture_url` (linhas 104-107). O padrão do host é `https://graph.threads.net/v1.0` (T:config/trypost.php:686).

**Escopos**
- Padrão de `THREADS_SCOPES`: `threads_basic`, `threads_content_publish`, `threads_manage_insights`, `threads_manage_replies` (T:config/trypost.php:677).
- Obrigatório: `threads_basic`. Publicação exige `threads_content_publish` (T:config/trypost.php:678-680).

**Variáveis de ambiente**
- `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET`, `THREADS_CLIENT_REDIRECT` (T:config/services.php:101-103).
- `THREADS_ENABLED`, `THREADS_SCOPES`, `THREADS_GRAPH_API`, `THREADS_AUTH_API`, `THREADS_OAUTH_URL` (T:config/trypost.php:676, 677, 686, 688, 689).

**Token**
- `token_expires_at` = agora + `expires_in`, ou, na falta, 5.184.000 s (60 dias). `refresh_token=null` na conexão (T:ThreadsController.php:96, 130-131; T:Platform.php:436).
- Uma conta por login.

**Refresh**
- GET `{THREADS_AUTH_API}/refresh_access_token?grant_type=th_refresh_token&access_token=<atual>`. Depois `access_token` e `refresh_token` ficam iguais ao novo (T:ConnectionVerifier.php:514-535).
- Mesma classificação de transitório da Meta (T:ConnectionVerifier.php:522; T:GraphError.php:54).
- Janela proativa de 1 dia (T:RefreshExpiringTokens.php:34-35). Após expirar não renova (T:RefreshSocialToken.php:54-57).

**Saúde**
- GET `{THREADS_GRAPH_API}/me?fields=id,username` (T:ConnectionVerifier.php:732-744).
- Observação: a classe `GraphError` registra que a Meta também usa o código 100 para token Threads revogado (T:GraphError.php:43-46).

## 5. TikTok, TryPost

**Fluxo** (T:TikTokController.php)
- Driver Socialite `tiktok`, com `TikTokProvider` estendendo `SocialiteProviders\TikTok\Provider` (T:app/Socialite/TikTokProvider.php:10).
- `connect` passa `disable_auto_auth=1` e os escopos da sessão (T:TikTokController.php:30-32).
- No callback, `TikTokProvider::getAccessTokenResponse` troca os escopos do provedor pelos que o TikTok reportou antes de escolher os campos do perfil (T:TikTokProvider.php:18-29).
- As URLs de authorize e token estão no pacote `SocialiteProviders`, que não li. A API configurada é `TIKTOK_API`, padrão `https://open.tiktokapis.com/v2` (T:config/trypost.php:595).

**Escopos**
- Padrão de `TIKTOK_SCOPES`: `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.publish`, `video.upload`, `video.list` (T:config/trypost.php:599).
- Obrigatório: `user.info.basic`. Publicação exige `video.publish`. `user.info.stats` habilita seguidores. `video.list` habilita métricas e histórico (T:config/trypost.php:589-594, 600).
- O comentário do config diz para reduzir os escopos se o app TikTok não tiver o produto Display API (T:config/trypost.php:596-598).

**Variáveis de ambiente**
- `TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_CLIENT_REDIRECT` (T:config/services.php:59-61).
- `TIKTOK_ENABLED`, `TIKTOK_API`, `TIKTOK_SCOPES` (T:config/trypost.php:588, 595, 599).

**Token**
- `token_expires_at` = agora + `expires_in`, ou `null` se a resposta não o trouxer (T:TikTokController.php:59). Os valores de duração não aparecem no código; vêm do provedor.
- `refresh_token` é o devolvido (T:TikTokController.php:58).

**Refresh** (T:ConnectionVerifier.php:418-458)
- POST form em `{TIKTOK_API}/oauth/token/` com `grant_type=refresh_token`, `refresh_token`, `client_key` e `client_secret`.
- Rotaciona o `refresh_token` quando vier um novo (linha 453).
- Só o erro `invalid_grant` é "refresh token morto", tanto em 200 como em 4xx, e vira `TokenExpired` com o código (linhas 45, 432-440, 466-478).
- Qualquer outro `error` em corpo 200 vira `PlatformUnavailable` (linhas 442-449).
- Janela de 30 min antes do vencimento (T:RefreshExpiringTokens.php:37-38). Um token já vencido é renovado em `verify()` (T:ConnectionVerifier.php:81-83).

**Saúde**
- GET `{TIKTOK_API}/user/info/?fields=open_id,display_name` com Bearer. Um 401 aqui significa token inválido, porque `user.info.basic` é sempre concedido (T:ConnectionVerifier.php:746-772).

## 6. YouTube, TryPost

**Fluxo** (T:YouTubeController.php)
- Driver Socialite `google` (linha 20), com as credenciais de `GOOGLE_*` (T:config/services.php:65-69).
- Redirecionamento (linhas 87-99): escopos da sessão e `access_type=offline` e `prompt=select_account consent`. Isso força a emissão de `refresh_token` a cada conexão.
- As URLs de authorize e de token do Google ficam no driver, que não li. O refresh usa `YOUTUBE_OAUTH_API/token`, padrão `https://oauth2.googleapis.com` (T:config/trypost.php:615; T:ConnectionVerifier.php:401).

**Escopos**
- Padrão de `YOUTUBE_SCOPES`: `youtube.upload`, `youtube.readonly`, `youtube.force-ssl` e `yt-analytics.readonly`, todos sob `https://www.googleapis.com/auth/` (T:config/trypost.php:604).
- `required_scopes`, publicação e insights usam constantes `YouTubeScopes::READ`, `UPLOAD` e `ANALYTICS` (T:config/trypost.php:605-611). Não li a classe, então não afirmo o mapeamento constante para escopo.

**Variáveis de ambiente**
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CLIENT_REDIRECT`. As mesmas `GOOGLE_*` servem ao login de usuário com Google, que usa outro redirect, `GOOGLE_AUTH_CALLBACK` (T:config/services.php:66-68, 72-76).
- `YOUTUBE_ENABLED`, `YOUTUBE_SCOPES`, `YOUTUBE_DATA_API`, `YOUTUBE_ANALYTICS_API`, `YOUTUBE_OAUTH_API` (T:config/trypost.php:603, 604, 613-615).

**Seleção de conta** (T:YouTubeController.php:37-85, 101-136)
- GET `{YOUTUBE_DATA_API}/channels?part=snippet,contentDetails,statistics&mine=true` com Bearer. O padrão do host é `https://www.googleapis.com/youtube/v3`.
- Cada canal devolvido vira um cartão de identidade. O usuário escolhe quais conectar na tela de confirmação.
- Falha na chamada ou lista vazia: `no_youtube_channels`.
- `platform_user_id` = id do canal. `username` = `customUrl` sem o `@` inicial, ou o id se faltar. `meta.channel_id` e `meta.google_user_id` são gravados.
- Todos os canais compartilham o mesmo `access_token` e `refresh_token` do login Google. Não li o efeito de refreshes concorrentes entre cartões do mesmo login.

**Token**
- `token_expires_at` = agora + `expires_in`, ou `null` (T:YouTubeController.php:69). `refresh_token` é o do Socialite (linha 68).

**Refresh** (T:ConnectionVerifier.php:394-416)
- POST form em `{YOUTUBE_OAUTH_API}/token` com `grant_type=refresh_token`, `client_id` e `client_secret`.
- Atualiza só `access_token` e `token_expires_at`. Não substitui o `refresh_token`.
- Sem `refresh_token` armazenado: `TokenExpired`.
- Janela de 30 min (T:RefreshExpiringTokens.php:37-38). Jobs de capa chamam `refreshToken` antes de usar o token, quando `needsProactiveTokenRefresh()` (T:app/Jobs/SetYouTubeCover.php:77-78; T:SocialAccount.php:367-371).

**Saúde**
- GET `{YOUTUBE_DATA_API}/channels?part=id&mine=true` com Bearer (T:ConnectionVerifier.php:774-794). Os critérios de "token morto" estão em `YouTubePublishException::isConfirmedDeadToken`, que não li.

## 7. Pinterest, TryPost

**Fluxo** (T:PinterestController.php)
- Driver Socialite `pinterest` (linha 18). Redirecionamento por `redirectToProvider`, que passa os escopos da sessão (T:SocialController.php:450-463). Não há driver customizado em `app/Socialite` para Pinterest, e não li o driver do pacote. Por isso não afirmo URLs de authorize e token.
- Callback: o usuário vira um único cartão (`getId`, `getName`/`getNickname`, `getAvatar`) (T:PinterestController.php:42-58).
- Nenhuma seleção de quadro na conexão. Os quadros são listados e criados por endpoints à parte (T:routes/api.php:101-106). Não li esses controllers.

**Escopos**
- Padrão de `PINTEREST_SCOPES`: `boards:read`, `boards:write`, `pins:read`, `pins:write`, `user_accounts:read` (T:config/trypost.php:699).
- Obrigatórios: `boards:read`, `boards:write`, `user_accounts:read`. Publicação exige `pins:write` (T:config/trypost.php:700-702).

**Variáveis de ambiente**
- `PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET`, `PINTEREST_CLIENT_REDIRECT` (T:config/services.php:108-110).
- `PINTEREST_ENABLED`, `PINTEREST_SCOPES`, `PINTEREST_API` (padrão `https://api.pinterest.com/v5`) (T:config/trypost.php:698, 699, 707).

**Token**
- `token_expires_at` = agora + `expires_in`, ou, se faltar, agora + 30 dias (T:PinterestController.php:55). `refresh_token` do Socialite.

**Refresh** (T:ConnectionVerifier.php:487-512)
- POST form em `{PINTEREST_API}/oauth/token`, com `grant_type=refresh_token`, `refresh_token`, e `Authorization: Basic base64(client_id:client_secret)`.
- Rotaciona o `refresh_token` se vier outro (linha 507). Janela de 30 min.

**Saúde**
- GET `{PINTEREST_API}/user_account` com Bearer. O critério de "token morto" está em `PinterestPublishException::isConfirmedDeadToken`, que não li (T:ConnectionVerifier.php:796-813).

## 8. Telegram, TryPost

Não há OAuth. A conexão se faz por um bot único e compartilhado, que o usuário adiciona como administrador do canal ou chat (T:config/trypost.php:744).

**Início** (T:TelegramController.php:24-43; T:routes/app.php:146)
- `POST connect/telegram`. Resposta: JSON com `code`, `nonce`, `bot_username`, `bot_url` e `expires_at` (+15 min).
- 409 se não houver workspace atual. Exige `manageAccounts`.
- O código é `Crypt::encryptString(JSON{workspace_id, nonce(16 chars minúsculos), expires_at, reconnect_id})`, sem estado no banco. A validação rejeita código vazio, adulterado, malformado ou expirado (T:app/Services/Social/Telegram/TelegramConnectCode.php:20-58).
- `bot_url` = `TELEGRAM_DEEP_LINK/{TELEGRAM_BOT_USERNAME}`, ou `null` se não houver username (T:TelegramApi.php:43-48).

**Webhook** (T:app/Http/Controllers/Webhooks/TelegramWebhookController.php:23-60; T:routes/webhook.php:8-12)
- Rota `POST telegram/webhook` num domínio próprio, o host de `app.webhook_url` (T:routes/webhook.php:9).
- Autenticação: cabeçalho `X-Telegram-Bot-Api-Secret-Token` comparado com `TELEGRAM_WEBHOOK_SECRET` por `hash_equals`. Segredo vazio ou diferente: 403 (linhas 25-30).
- Se o update traz `message_reaction_count`, grava reações e retorna 204 (linhas 34-38).
- Só age em `message.text` ou `channel_post.text` com `^/connect(@bot)? <código>` (linha 43). O resto é reconhecido (204) e ignorado.
- Código válido e workspace existente: chama `ConnectTelegramChannel::execute`. Código inválido ou workspace ausente: 204 silencioso (linhas 47-59).

**Conexão** (T:app/Actions/SocialAccount/ConnectTelegramChannel.php:30-100)
1. Reconexão: se `reconnect_id` aponta uma conta cujo `platform_user_id` difere do chat, emite o evento `wrong_chat` e retorna **antes** de gastar o nonce (linhas 34-46).
2. Anti-replay: `Cache::add("telegram:connect:{nonce}", true, 15 min)`. Se o nonce já existe, retorna `null` (linha 49).
3. `connectIdentity` com `platform_user_id` = id do chat. Campos: `username`, `display_name` (título, ou username, ou `Telegram {id}`), `avatar_url` (via `getChat` e `getFile`, silenciosa em erro), `access_token=''`, `refresh_token=''`, `token_expires_at=null`, `scopes=[]`, `status=connected`, e `meta` com `chat_id`, `username`, `type` e `connect_nonce` (linhas 53-77, 103-129).
4. Se o lock de conexão falhar, emite `TelegramConnectFailed` com a chave do erro. O nonce já foi gasto, e isso evita o 500 e o spinner eterno (linhas 78-85).
5. Sucesso: emite `TelegramChannelConnected(workspace, nonce, account, created)`. A UI usa o `nonce` no canal de broadcast para reconhecer a própria conexão (linhas 87-89; T:TelegramController.php:20-23).

**Registro do webhook no Telegram** (T:app/Actions/SocialAccount/RegisterTelegramWebhook.php:22-43)
- Exige `TELEGRAM_BOT_TOKEN` e `TELEGRAM_WEBHOOK_SECRET`.
- POST `setWebhook` com `url=route('telegram.webhook')`, `secret_token` e `allowed_updates=[message, channel_post, message_reaction_count]`.
- Quem invoca esta ação não foi lido.

**Token**
- Não há token por conta. Usa o `TELEGRAM_BOT_TOKEN` compartilhado, montado em `{TELEGRAM_API}/bot{token}/{método}` (T:TelegramApi.php:13-27). O padrão do host é `https://api.telegram.org` (T:config/trypost.php:748).

**Saúde** (T:ConnectionVerifier.php:838-854)
- GET `getChat?chat_id=<meta.chat_id>`. Sucesso quando HTTP é 2xx e `ok === true`.
- Se `TelegramPublishException::isConfirmedDeadChat` confirmar, lança `TokenExpired` ("o bot não alcança mais o chat"). Caso contrário, `PlatformUnavailable`. Não li esse método.
- Não há refresh. Se o bot perder acesso, o ciclo vai para `token_expired` e depois `disconnected` pela varredura diária (seção 1.4). A reconexão exige emitir outro código e enviar `/connect` no mesmo chat.

**Variáveis de ambiente**
- `TELEGRAM_ENABLED`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_DEEP_LINK`, `TELEGRAM_API`, `TELEGRAM_WEBHOOK_SECRET` (T:config/trypost.php:743-750).

## 9. Referência cruzada: duração de token e regra de refresh

| Plataforma | Token guardado | Expiração gravada | Refresh | Janela proativa |
|---|---|---|---|---|
| Instagram Login (T) | longo, estendido no lugar | `expires_in` ou 60 d (T:InstagramController.php:63) | `ig_refresh_token` (T:ConnectionVerifier.php:539-545) | 1 dia |
| Instagram-Facebook (T) | token de Página | `null` | nenhum (T:Platform.php:391-398) | n/a |
| Facebook (T) | token de Página | `null` | nenhum | n/a |
| Threads (T) | longo, estendido no lugar | `expires_in` ou 60 d | `th_refresh_token` (T:ConnectionVerifier.php:518-521) | 1 dia |
| TikTok (T) | access + refresh | `expires_in` ou `null` | `refresh_token`, com rotação | 30 min |
| YouTube (T) | access + refresh | `expires_in` ou `null` | `refresh_token`, sem rotação | 30 min |
| Pinterest (T) | access + refresh | `expires_in` ou 30 d | `refresh_token`, com rotação | 30 min |
| Telegram (T) | nenhum (bot compartilhado) | `null` | nenhum | n/a |
| Instagram Login (O) | longo | `expires_in` ou 60 d (O:client.ts:937) | `ig_refresh_token` (O:client.ts:947) | 10 dias |
| Unified (O) | token de usuário de sistema | `debug_token.expires_at` ou `null` | nenhum | n/a |

Contas com `token_expires_at` nulo nunca entram no refresh proativo (T:RefreshExpiringTokens.php:31). Contas já `token_expired` também não entram (linha 30).

## 10. Os três principais pontos de atenção

1. **Hosts do Instagram divergem entre os repositórios.** O TryPost troca e renova o token longo em `graph.instagram.com` sem versão e envia `client_id`, e documenta que sem ele a API rejeita (T:InstagramProvider.php:85-86; T:config/trypost.php:644-645). O OpenReply usa o host com versão e não envia `client_id` (O:client.ts:23-27, 927-930). Na reimplementação, siga a variante do TryPost.
2. **Dois ids do Instagram.** O Instagram Login devolve um id do app (`id`) e outro profissional (`user_id`). O TryPost guarda os dois e usa o profissional para reconhecer a mesma conta entre os dois fluxos (T:SocialAccount.php:253-285). O OpenReply guarda só o profissional, porque é com ele que os webhooks casam (O:callback:93-97).
3. **O OpenReply não tem estado nem verificação de conta.** Falha de refresh só gera `OperationalEvent` (O:cron:80-93). Contas Unified nunca renovam (O:cron:36-38). O webhook é assinado uma única vez, na conexão, e nada reassina depois (O:callback:104-116).

## 11. O que NÃO li

- Drivers de terceiros do Socialite (`facebook`, `google`, `pinterest`, `SocialiteProviders\TikTok`) em `vendor`. Por isso não afirmo as URLs de authorize e token deles, nem o state, nem os parâmetros-padrão (`scope`, `state`, PKCE).
- `app/Support/OAuthScopes.php`, `ConfigEnvironment.php`, `YouTubeScopes`, `PendingConnection.php` completo (só linhas citadas), `GraphPaginator.php`, `ManagedPageList.php` e os enums `GatedFeature` e `IdentityType`.
- As políticas de autorização (`manageAccounts`) e o `FinishSocialConnectionRequest`.
- Todas as `*PublishException::isConfirmedDeadToken`/`isConfirmedDeadChat` (YouTube, TikTok, Pinterest, Telegram), que definem o que é "token morto" nessas redes.
- Publishers (`*Publisher.php`), `PublishToSocialPlatform`, `RecoverStuckPosts` e o uso de tokens em tempo de publicação. Só vi `needsProactiveTokenRefresh` e `refreshToken` em jobs de capa e analytics por busca, sem ler o corpo.
- `app/Console/Commands/Telegram/*` (quem registra o webhook), `TelegramPublisher`, `StoreTelegramReactions`, os eventos de broadcast do Telegram e o front-end.
- `PinterestBoardController`, `TikTokCreatorInfoController`, `InstagramAudioController` e as demais rotas de API de conta.
- `SendNotification` e os e-mails `AccountDisconnected` e `WorkspaceConnectionsDisconnected` (só os vi referenciados).
- No OpenReply: `lib/queue/process-webhook.ts`, `lib/queue/dm-worker.ts` (só linhas 151-158), `parseCommentEvents` completo, `lib/instagram/*` além de `context.ts` e `provider.ts`, `lib/zernio/*` (provedor alternativo `ZERNIO`, fora de escopo), `app/api/dashboard/stats`, a UI de settings, os outros crons (`attach-next-reel`, `snapshot-followers`), `lib/auth` e `workspace-access`. Também não li a rota `app/api/zernio/accounts`.
- Os testes de ambos os repositórios (só apareceram na busca de variáveis).
- Nenhum arquivo `.env`. Os valores de variáveis de ambiente não foram lidos, só seus nomes e padrões declarados em `config/*.php` e `lib/env.ts`.
- Durações reais de token (TikTok, YouTube, Pinterest, Facebook) e regras de rate limit além das constantes do código: não estão no repositório, vêm dos provedores.
