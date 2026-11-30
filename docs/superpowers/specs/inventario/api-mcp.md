# Inventário: API pública, MCP, webhooks, RSS/repurpose, jobs (TryPost + OpenReply vs Plunk)

Escopo: redes Instagram, Facebook, Threads, TikTok, YouTube, Pinterest, Telegram; billing/planos ignorados.
Caminhos relativos: `TP` = /Users/augustoc/Desenvolvimento/versaware/trypost, `OR` = .../openreply, `PL` = .../plunk.

## 1. API REST pública e ferramentas MCP do TryPost

### 1.1 Autenticação, escopo e limites
- REST: grupo `auth:api`, `workspace.token`, `throttle:api` em `TP/routes/api.php:38`. Único endpoint fora do grupo: `POST /uploads/{token}` (URL assinada, `throttle:signed-uploads`) em `TP/routes/api.php:33-36`.
- Limite REST: 60 req/min por workspace (ou por usuário sem workspace), desligado em ambiente `local` (`TP/app/Providers/AppServiceProvider.php:190-201`).
- MCP: endpoint `/mcp/trypost`, middlewares `ChallengeChatGptToolCalls`, `AuthenticateMcp:api`, `LoadMcpWorkspace`, `throttle:mcp` (`TP/routes/ai.php:14-15`), OAuth do MCP em `TP/routes/ai.php:12`. Limites por token por minuto e por hora, só em produção (`AppServiceProvider.php:282-296`), valores em `config('trypost.mcp_requests_per_minute'/'_per_hour')`.
- Chaves de API: `GET/POST/DELETE /api-keys`, exigem `manageTeam` (= admin do workspace) (`TP/app/Http/Controllers/Api/ApiKeyController.php:18-52`, `WorkspacePolicy.php:47-50,101-104`). Token é vinculado a user+workspace e a revogação é `revoked=true` (`ApiKeyController.php:22-26,64`). O texto plano só volta na criação (`ApiKeyController.php:44-47`).
- Não há escopos por chave: a permissão é a policy do usuário dono da chave (cada tool chama a mesma Gate da rota web, `TP/app/Mcp/Concerns/AuthorizesMcpTool.php:17-35`).
- Todas as tools têm anotações `IsReadOnly`/`IsDestructive` (ex.: `TP/app/Mcp/Tools/Post/DeletePostTool.php:20-21`, `ListPostsTool.php:24-25`). Paginação MCP 200 (`TP/app/Mcp/Servers/TryPostServer.php:106-108`). Servidor registra 85 tools (85 arquivos em app/Mcp/Tools) (`TryPostServer.php:110-200+`). Datas em UTC (`TryPostServer.php:103`).

### 1.2 Mapa de permissões (policies)
| Ability | Quem passa | Fonte |
|---|---|---|
| `view`/`createPost` | membro com acesso ao workspace | `WorkspacePolicy.php:17-20,71-74,106+` |
| `manageTeam`, `manageAccounts`, `manageWebhooks` | admin do workspace | `WorkspacePolicy.php:47-60` |
| `publishDirectly`/`approvePosts` | membro com acesso E que publica direto (não "needs approval") | `WorkspacePolicy.php:76-84` |

Membros que exigem aprovação criam/editam, mas agendar/publicar grava `pending_approval` até alguém aprovar (`TryPostServer.php:103`).

### 1.3 REST (todas sob `/api`, `TP/routes/api.php`)
| Método e rota | Linha |
|---|---|
| GET/POST `/posts`, POST `/posts/batch`, GET/PUT/DELETE `/posts/{post}` | 46-51 |
| PATCH/DELETE `/posts/{post}/recurrence` | 52-53 |
| POST `/posts/{post}/media`, `/media/from-upload`, `/media/from-url` | 54-56 |
| GET `/posts/{post}/metrics`, `/preview` | 57-58 |
| notas: GET mentionables, CRUD `/notes`, PUT/DELETE `/notes/{note}/reactions` | 59-66 |
| POST `/posts/{post}/approve`, `/reject` | 67-68 |
| POST `/uploads`, GET `/content-types`, GET `/workspace` | 44, 70, 72 |
| CRUD `/signatures`, `/labels` | 74-77, 95-98 |
| CRUD `/ideas` (+bulk delete, duplicate, move), `/idea-stages` (+order) | 79-93 |
| GET `/social-accounts`; boards Pinterest GET/POST; TikTok creator-info; Instagram audio; Discord channels (throttle 60/min) | 100-119 |
| `/channels/{account}/insights`, `/insights/publications`, `/posting-schedule` (GET/PUT/generate/copy), `/queue/slots`, `/queue/order`, `/queue/slot` | 121-147 |
| `/analytics`, `/analytics/publications/{publication}` | 39-42 |
| `/repurpose-source-formats`, `/repurposes` CRUD + `/items`, `/activate`, `/pause`, `/resume`, `/disable` | 149-159 |
| `/webhooks` CRUD + `/send-test`, `/rotate-secret`, `/logs`, `/logs/{log}/replay` | 161-169 |
| `/api-keys` index/store/destroy | 171-173 |

### 1.4 Tools MCP (nome da classe = tool; inputs por `schema()`; permissão = Gate da tool)
| Grupo / Tool | Inputs | Permissão |
|---|---|---|
| Post: ListPosts | status, search, channels, labels, untagged, page | `view` (workspace) |
| Post: GetPost, GetPostMetrics, PreviewPost | post_id | `view` post |
| Post: CreatePost | content, status(draft/scheduled/publishing), scheduled_at, queue, queue_slot, label_ids, social_account_id*, content_type, meta, media (`CreatePostTool.php:85-103`) | `createPost` |
| Post: CreatePosts | status, content, scheduled_at, queue, label_ids, destinations (multi-conta) | `createPost` |
| Post: UpdatePost | post_id, content, scheduled_at, queue, status, label_ids, content_type, meta | `update` post |
| Post: PublishPost | post_id, queue, scheduled_at | `update` post |
| Post: Approve/RejectPost | post_id (+scheduled_at, publish_now no approve) | `approve` post |
| Post: DeletePost | post_id | `delete` post |
| Post mídia: AttachMediaFromUrl / FromUpload / RequestMediaUpload | post_id+urls / post_id+upload_token+alt+meta / (nenhum) | `update` post; request upload: `createPost` |
| Post: Set/ClearPostRecurrence | post_id, interval, frequency, times | `update` post (+`publishDirectly` no Set) |
| Notas: List/Create/Update/Delete, Mentionables, Add/RemoveReaction | post_id, note_id, body, emoji, page | policy da nota (não achei `denyUnlessCan` direto nos List/Create; ver "não li") |
| Analytics: GetAnalyticsReport | range,start,end,channels,labels,untagged | `view` |
| Analytics: GetAnalyticsPublication | publication_id | `view` |
| Analytics: GetChannelInsights / ListChannelPublications | account_id,range,start,end,period,sort,labels,untagged,types(,page) | `view` |
| Signature: List/Create/Update/Delete | page / name,content / signature_id | `createPost` |
| Idea: List/Get/Create/Update/Delete/Duplicate/Move | stages,unassigned,labels,untagged,page / idea_id,title,body,idea_stage_id,media_ids,label_ids / idea_ids | viewAny/view/create/update Idea |
| IdeaStage: List/Create/Update/Delete/Reorder | name, idea_stage_id, stage_ids | create/update/delete IdeaStage |
| Label: List/Create/Update/Delete | name,color,label_id,page | `createPost` |
| SocialAccount: ListSocialAccounts | page | `createPost` |
| SocialAccount: Get/UpdatePostingSchedule, Generate, Copy | account_id; timezone,posting_goal,posting_schedule{day,enabled,times}; mode,goal; from | Get: `createPost`; demais: `manageAccounts` |
| SocialAccount: ListFreeSlots | account_id | `createPost` |
| SocialAccount: ReorderQueue, MovePostToSlot | account_id, post_ids / post_id, slot_at | `publishDirectly` |
| SocialAccount: List/CreatePinterestBoards | account_id (, name) | `createPost` + `view` conta |
| SocialAccount: Get TikTokCreatorInfo, Search/Get InstagramAudio | account_id (q,type / audio_id) | `createPost` |
| Platform: ListContentTypes | nenhum | `createPost` |
| Workspace: GetWorkspace | nenhum | `view` |
| Repurpose: List/Get/ListItems/ListSourceFormats | page, repurpose_id | viewAny/view |
| Repurpose: Create/Update | source_social_account_id, source_format, publish_mode, destinations | create/update |
| Repurpose: Activate/Pause/Resume/Disable/Delete | repurpose_id | update/delete |
| Webhook: List/Get/Create/Update/Delete | endpoint, events, status, webhook_id, page | viewAny/view/create/update/delete |
| Webhook: SendTest, RotateSecret, ListLogs, ReplayLog | webhook_id (log_id) | update / view / `replay` |
| ApiKey: List/Delete | page / api_key_id | `manageTeam` |

Fontes: lista de tools `TryPostServer.php:110-200`; permissões e schemas lidos por grep de `denyUnlessCan|authorizeCurrentWorkspace` e `'x' => $schema` em `TP/app/Mcp/Tools/*/*.php` (valores exatos nas linhas das próprias classes). Discord e outras redes fora do escopo (`ListDiscordChannelsTool`) não são relevantes.

## 2. Webhooks de saída e notificações

### 2.1 TryPost: webhooks de saída (por workspace)
| Aspecto | Comportamento | Fonte |
|---|---|---|
| Eventos | `post.created`, `post.scheduled`, `post.unscheduled`, `post.published`, `post.deleted_on_network`, `post.restored`, `post.failed`, `post.deleted` | `TP/app/Enums/Webhook/EventType.php:12-19` |
| Mapeamento status->evento | Scheduled/Published/Failed diretos; Draft ou PendingApproval vindo de Scheduled = `unscheduled`; rede: Deleted = `deleted_on_network`, Published vindo de Deleted = `restored` | `EventType.php:21-43` |
| Quem dispara | listeners `SendPostCreatedWebhook`, `SendPostStatusWebhook`, `SendPostDeletedWebhook`, `SendPostNetworkPresenceWebhook` chamando `WebhookService::dispatch` | `TP/app/Listeners/Webhook/*.php` (linhas 24-29) |
| Seleção | só webhooks `enabled` do workspace cujo array `events` contém o evento | `TP/app/Services/WebhookService.php:89-101` |
| Envelope | `{id (uuid do log), type, data, created_at ISO8601}` | `TP/app/Jobs/DispatchWebhook.php:62-67` |
| `data` (post) | id, workspace_id, user_id, status, created_via, content, scheduled_at, published_at, created/updated_at, author, workspace, labels[], media, publish_status, social_account_id, platform, content_type, platform_post_id, platform_url, error_message, display_name, display_username... | `WebhookService.php:106-140` |
| Assinatura | header `X-Webhook-Signature` = HMAC-SHA256 do JSON do corpo com `signing_secret` | `WebhookService.php:29-32`, `DispatchWebhook.php:69,99` |
| Segurança | guarda SSRF no endpoint, sem seguir redirects, lê só prefixo de 2000 bytes da resposta, timeout HTTP 10s | `WebhookService.php:37-44`, `DispatchWebhook.php:29,94-102` |
| Fila e retry | fila `webhooks`, `tries=3`, `backoff=60s`, `timeout=30s` | `DispatchWebhook.php:33-37,50` |
| Falhas consecutivas | cada job que esgota tentativas incrementa `consecutive_failures`; com >=5 o webhook vira `paused` e o dono da conta recebe `WebhookPausedMail`; sucesso zera o contador | `DispatchWebhook.php:145-165,125`, `TP/app/Models/Webhook.php:57-70` |
| Status | `enabled`, `disabled`, `paused` | `TP/app/Enums/Webhook/Status.php:9-11` |
| Teste | `webhook.test` com `data` vazio, timeout 5s, erro se não 2xx | `WebhookService.php:49-83` |
| Log e replay | `WebhookLog` guarda payload, tentativas, status/corpo da resposta, `delivered_at/failed_at`; replay reenvia com `force=true` (ignora status do webhook); evento `LogUpdated` (broadcast) | `DispatchWebhook.php:71-91,115-140`, `TP/app/Actions/Webhook/ReplayWebhookLog.php:12-20` |
| Retenção | logs com mais de 7 dias apagados diariamente | `TP/app/Console/Commands/PruneWebhookLogs.php:13,19`, `TP/routes/console.php:35` |
| Gestão | REST/MCP: CRUD, send-test, rotate-secret, logs, replay (ver 1.3/1.4); `manageWebhooks` = admin | `TP/routes/api.php:161-169`, `WorkspacePolicy.php:57-60` |

Observação: replay reconstrói `data` do log mas gera novo `logId` no job (o id do envelope muda). Verifiquei `ReplayWebhookLog.php` (não passa o logId) e o construtor (`DispatchWebhook.php:51`).

### 2.2 TryPost: notificações a membros (email e in-app)
- Tipos: `post_published`, `post_failed`, `account_disconnected`, `post_at_risk`, `post_note_added`, `collaboration`, `post_ready`, `mentioned_in_comment` (`TP/app/Enums/Notification/Type.php:9-16`); canais `email`, `in_app`, `both` (`Channel.php:9-11`).
- Preferência: `post_published`, `post_failed`, `account_disconnected` (também cobre `post_at_risk`) usam padrão `true`; `post_ready` e `mentioned_in_comment` são sempre falsos para email (`TP/app/Models/User.php:181-184`).
- Entrega: job `SendNotification`, `tries=3`, `backoff=10s`, descarta se usuário/assunto sumiu; aprovação não é enviada se o post já foi decidido (`TP/app/Jobs/SendNotification.php:26-52,69+`).
- Gatilhos achados: `FinalizePostPublication.php:94` (publicado/falhou), `SocialAccount.php:540,571` (conta desconectada), `VerifyUpcomingPostConnections.php:327` (post em risco).

### 2.3 OpenReply: webhooks e notificações
- Só há webhooks de ENTRADA: `OR/app/api/webhook/route.ts` (Meta), `OR/app/api/zernio/webhook/[workspaceId]/route.ts`, e o modelo Prisma `WebhookEvent` (`OR/app/generated/prisma/models/WebhookEvent.ts`). A busca por "webhook" em `app lib worker prisma components` (excluindo gerados) não achou envio para URL configurada pelo usuário. Não encontrei fila de notificação por email para o dono (não busquei `Resend` em profundidade: `OR/lib/auth.ts:29` só usa Resend no login). Tratar como "inexistente" com ressalva.
- Entrega de DM/comentário (não é webhook de saída): fila BullMQ com `attempts: 3` e backoff (`OR/lib/queue/client.ts:110-111`), re-tentativas de comentário limitadas por `MAX_COMMENT_SEND_ATTEMPTS` (`OR/lib/queue/dm-worker.ts:328`).

## 3. RSS e "repurpose"

### 3.1 RSS no TryPost (leitor de feeds, NÃO auto-publica)
| Item | Regra | Fonte |
|---|---|---|
| Formatos | `rss`, `atom`, `json_feed` | `TP/app/Enums/RssFeed/Format.php:9-11` |
| Agendamento | comando `rss-feeds:poll` a cada 5 min enfileira `FetchRssFeed` para feeds "due", em chunks de 200, com lease de 30 min em `next_fetch_at` | `TP/routes/console.php:40`, `PollRssFeeds.php:14-32` |
| Intervalo por feed | 480 min (env `RSS_FEEDS_POLL_INTERVAL_MINUTES`) | `TP/config/trypost.php:396` (rss_feeds começa em 395) |
| Falha | backoff exponencial `intervalo*2^(falhas-1)` até `max_backoff` 1440 min; sucesso zera falhas e grava `last_error=null` | `TP/app/Actions/RssFeed/RecordRssFeedFetch.php:12-47` |
| Limites | máx. 100 itens/feed, 50 feeds/workspace, resposta máx. 5 MiB, cooldown de refresh manual 5 min, og:image até 20 itens/poll, itens com até 14 dias, página até 256 KiB | `TP/config/trypost.php` bloco `rss_feeds` (linhas ~396-405, lidas em 340-404 via sed) |
| Job | `tries=1`, `timeout=30s`, único por feed | `TP/app/Jobs/RssFeed/FetchRssFeed.php:27-29,38` |
| Uso do item | "Salvar como ideia" (`CreateIdea`); não achei criação de Post nem agendamento automático nas pastas `Actions/RssFeed` e `Jobs/RssFeed` (busca por `Post::`/`CreatePost` sem resultado) | `TP/app/Actions/RssFeed/SaveRssFeedItemAsIdea.php:18` |
| Diretório | lista curada "Explore feeds" em config | `TP/config/trypost.php:~400-470` |
Ou seja, o TryPost não tem "RSS automation" que publica sozinho; o equivalente a automatizar é o repurpose (abaixo) ou combinar feed + ideia manual.

### 3.2 Repurpose do TryPost (replica vídeos publicados fora do TryPost)
| Item | Regra | Fonte |
|---|---|---|
| Origem | conta Instagram, Instagram via Facebook ou Facebook; formatos `reel`, `video`, `story` (outras plataformas = vazio) | `TP/app/Enums/Repurpose/SourceFormat.php:13-15,25-31` |
| Destinos | lista `destinations` com `social_account_id` e `content_type`; padrão vídeo: InstagramReel, FacebookReel, TikTokVideo, YouTubeShort (story: InstagramStory, ...) | `SourceFormat.php:33-37`, `ProcessRepurposeItem.php:229-232` |
| Modo | `publish` ou `draft` | `TP/app/Enums/Repurpose/PublishMode.php:9-10` |
| Status | `draft`, `active`, `paused`, `disabled`; pausa por `source_removed`, `source_unavailable`, `no_destinations` | `Enums/Repurpose/Status.php:9-12`, `PauseReason.php:9-11` |
| Item | `pending/processing/published/drafted/skipped/failed`; razões `published_via_trypost`, `media_url_missing`, `download_failed`, `post_creation_failed`, `no_usable_destinations` | `ItemStatus.php:9-14`, `ItemReason.php:9-13` |
| Ativar | exige origem existente e conectada, >=1 destino e ao menos um destino utilizável; grava `activated_at` (marca-d'água: só vídeos novos depois disso) | `TP/app/Actions/Repurpose/ActivateRepurpose.php:~33-76`, `PollRepurposeSource.php:117-119` |
| Polling | `repurposes:poll` a cada 5 min; cada repurpose é consultado quando "due"; intervalo 15 min (`REPURPOSE_POLL_INTERVAL_MINUTES`), backoff 60 min em rate limit (`REPURPOSE_BACKOFF_MINUTES`) | `TP/routes/console.php:39`, `TP/config/trypost.php:365-366`, `PollRepurposeSource.php:245,278-283` |
| Job de poll | um job por conta de origem (único por conta), usa o menor `activated_at` das repurposes ativas; ignora o que foi publicado via TryPost (anti-loop); conta desconectada só reagenda | `PollRepurposeSource.php:46-72,150-154` |
| Processamento | `ProcessRepurposeItem` `tries=3`, baixa mídia, cria Post draft por destino; modo draft marca `drafted`; modo publish agenda `now()` ou `pending_approval` se o usuário exige aprovação | `ProcessRepurposeItem.php:46,146-163,229` |
| Cota Meta | comentário de config: pool app-wide Instagram de 200 chamadas/h por DAU | `TP/config/trypost.php` bloco `repurpose` (linhas 351-364) |

### 3.3 OpenReply
- Não há RSS nem repurpose: busca por `rss|repurpos` em `app lib worker components docs prisma/schema.prisma` (excluindo `generated`) não retornou arquivo. O equivalente de "automação" é comentário->DM (`model Automation`, `OR/prisma/schema.prisma:191`), campanhas (`OR/app/api/v1/campaigns`) e "attach next reel" (`OR/lib/automation/attach-next-reel.ts`).

## 4. Jobs agendados e cron dos dois apps

### 4.1 TryPost (Laravel scheduler; todos `withoutOverlapping()->onOneServer()`, `TP/routes/console.php`)
| Frequência | Comando | O que faz | Linha |
|---|---|---|---|
| a cada minuto | `posts:process-scheduled` | publica posts agendados e re-tentativas de limite de rede vencidos | 28 |
| a cada 5 min | `social:reconcile-google-business-posts` (fora de escopo, Google Business) | | 33 |
| a cada 5 min | `repurposes:poll` (`PollRepurposes`) | enfileira polling das origens vencidas | 39 |
| a cada 5 min | `rss-feeds:poll` | enfileira refresh dos feeds vencidos | 40 |
| a cada 15 min | `social:check-upcoming-connections` | verifica conexão de posts nos próximos 60 min (gera notificação `post_at_risk`) | 30 |
| a cada 15 min | `social:refresh-expiring-tokens` | renova tokens antes de expirar | 31 |
| a cada 15 min | `social:resolve-tiktok-video-ids` | troca `publish_id` do TikTok pelo id do vídeo | 34 |
| a cada 30 min | `social:recover-stuck-posts` | recupera posts em `publishing` há mais de 1 h | 32 |
| horário | `PruneTemporaryUploadsCommand` | apaga uploads temporários, crops e chunks abandonados | 38 |
| horário (só se PostHog ativo) | `SyncPostHogLifecycleStages` | analytics de produto (ignorar) | 41 |
| diário | `social:check-connections` | valida tokens de todas as contas | 29 |
| diário | `app:prune-webhook-logs` | apaga logs de webhook com mais de 7 dias | 35 |
| diário | `RankPostingStreaks` | ranking de sequência de postagem | 36 |
| diário | `PruneExpiredPostHistoryCommand` | apaga posts publicados e mídia além da retenção | 37 |
| diário 02:00 UTC | `DispatchAccountDailyAnalytics` | coleta de seguidores por conta | 42-46 |
| a cada N h (config) UTC | `DispatchPublicationDiscovery` (todas menos X) e outro só para X | descoberta incremental de publicações | 47-56 |
| diário 03:00 UTC | `DispatchPublicationMetrics` | métricas diárias de publicações | 57-61 |
| diário 23:30 e 00:30 UTC | job `FinalizeAccountDailySnapshots` (normal e recuperação `daysAgo:1`) | fecha snapshot diário | 62-73 |
Comandos manuais, não agendados: `Telegram/SetWebhook` (registra webhook do bot, `TP/app/Console/Commands/Telegram/SetWebhook.php:14`), `RetryFailedPost` e `Scripts/*` (manutenção). Confirmado: nenhum está em `routes/console.php`.
Filas: `webhooks`, e fila por plataforma (`$account->platform->queue()`, `PollRepurposeSource.php:44`).

### 4.2 OpenReply
| Frequência | Job | O que faz | Fonte |
|---|---|---|---|
| diário 05:00 UTC | `/api/cron/refresh-tokens` | renova token Instagram longo (janela de 10 dias antes de expirar); falha = automação para silenciosamente | `OR/vercel.json:3-5`, `OR/scripts/cron.sh:13-17,59-61`, `OR/app/api/cron/refresh-tokens/route.ts:62-63` |
| diário 07:00 (Vercel) ou 05:00 (cron.sh) | `/api/cron/snapshot-followers` | um total de seguidores por conta/dia; dia perdido não se recupera (janela ~30 dias de insights) | `vercel.json:11-13`, `cron.sh:60-61`, `snapshot-followers/route.ts:10-15` |
| diário 06:00 (Vercel) / a cada 5 min (cron.sh) | `/api/cron/attach-next-reel` | associa campanhas "próximo reel" ao primeiro reel postado depois da criação | `vercel.json:7-9`, `cron.sh:50-58` |
| a cada 5 min (env `COMMENT_POLL_INTERVAL_MS`) | worker: `attachPendingNextReels` + `reconcileComments` | rede de segurança para comentários perdidos pelo webhook | `OR/worker/dm-worker.ts:12-14,34-49` |
| a cada 30 s | worker: heartbeat | saúde do worker | `dm-worker.ts:9,32` |
Autenticação das rotas cron: `Authorization: Bearer $CRON_SECRET` com fallback `NEXTAUTH_SECRET` (`cron.sh:15-17`, `refresh-tokens/route.ts:10`). Divergência: em Vercel snapshot roda 07:00 e attach 06:00, em self-host (`cron.sh`) attach roda a cada 5 min e snapshot junto às 05:00.

## 5. Como o Plunk faz hoje e lacunas

### 5.1 API e chaves
- REST pública sob `@Controller('v1')`: `POST /v1/track` (chave pública `pk_*`, `trackRateLimit`, idempotência), `POST /v1/send` (chave secreta `sk_*`, `sendRateLimit`, idempotência), `POST /v1/verify` (secreta) em `PL/apps/api/src/controllers/Actions.ts:23,57-58,185-186,472-473`; WhatsApp `POST /v1/whatsapp/send` em `controllers/WhatsApp.ts:102,112`. Demais controllers (Campaigns, Contacts, Events, Emails, Segments, Templates, Workflows, Domains, Projects...) usam `requireAuth` (JWT ou chave secreta) (`controllers/Events.ts:17-18`, `middleware/auth.ts:246-258`).
- Chaves: UMA chave pública e UMA secreta por projeto, campos `public`/`secret` únicos em `Project` (`PL/packages/db/prisma/schema.prisma:42-43`), validadas por lookup direto (`middleware/auth.ts:139-140,208-209`). Sem múltiplas chaves, sem nome, sem revogação individual, sem escopo (não encontrei modelo de ApiKey; busca no schema só retornou os campos do Project). Papéis só `OWNER/ADMIN/MEMBER` (`schema.prisma:835-839`), sem relação entre chave e usuário.
- Rate limit: token bucket em Redis por bucket (track, send, contactWrite) com env `RATE_LIMIT_*_PER_SECOND` (`middleware/rateLimit.ts:25,107-147,161-181`); no TryPost é 60/min por workspace.

### 5.2 MCP (`PL/apps/mcp`)
- Estrutura: `src/{index,server,client,config,projects,schemas}.ts` + `src/tools/{campaigns,contacts,domains,email,events,segments,templates,workflows,workflow-graph,shared}.ts`; pacote npm `@plunk/mcp`, transporte stdio (`package.json`, `src/server.ts:4-6` cita HTTP como futuro).
- Auth: variáveis `PLUNK_API_KEY` / `PLUNK_MCP_API_KEY` e `PLUNK_API_KEY_<PROJETO>` (multi-projeto, cada tool recebe `project`) (`src/config.ts:40-50,83`), `--read-only`/`PLUNK_READ_ONLY` bloqueia tools sem `readOnlyHint` (`config.ts:69`, `tools/shared.ts:~141`). Confirmação humana (`confirm`) em envios irreversíveis (`tools/shared.ts:~103`, `server.ts:35-38`).
- Tools (42): plunk_send_email, verify_email, get/cancel/reschedule_email; contatos create/get/update/delete/list/subscribe/unsubscribe; segmentos create/list; templates create/list; campanhas create/list/get/get_stats/send/test/cancel; domínios list/check; eventos track; workflows (create/get/list/update/delete/duplicate, steps add/update/delete/connect/disconnect, check, set_enabled, execuções list/get/start/cancel, list_workflow_fields). Lista extraída por grep de `plunk_*` em `src/tools`.
- Contraste: o TryPost expõe 85 tools sobre OAuth + permissões por usuário/workspace; o Plunk autentica com chave estática de projeto e delega ao REST.

### 5.3 Webhooks e notificações
- Webhooks de saída para o cliente: NÃO existem como recurso de plataforma. Os `@Post` de `controllers/Webhooks.ts` são de entrada (`sns`, `incoming/stripe`, linhas 169 e 770) e `webhooks/whatsapp/:secret` (`WhatsApp.ts:138-140`). Busca por `webhookUrl|WebhookEndpoint|outgoing` em `apps/api/src` e `packages/db/prisma` só retornou serviços de workflow, nada de endpoint configurável por projeto.
- Equivalente parcial: passo de workflow `WEBHOOK` ("Call external webhook") com url, method, headers, body e `saveResponseAs`, via `safeFetch`, resposta salva até 64 KiB (`schema.prisma:880`, `services/WorkflowExecutionService.ts:44,631,1186-1260`). É por contato/workflow, sem assinatura HMAC nem log/replay, e não encontrei retry próprio (não li `safeFetch`).
- Notificações operacionais: `NtfyService` envia para ntfy (`NTFY_URL`) eventos de plataforma (projeto criado, assinatura, pagamento falho, cartão...) (`services/NtfyService.ts:5-9,107-222`) e há emails de plataforma por `PLUNK_API_KEY` (CLAUDE.md do repo). Não é notificação por usuário/projeto com preferências (sem equivalente a `Notification\Type`).
- Eventos internos: `contact.subscribed` e eventos rastreáveis disparam workflows (`snooze-sweep-processor.ts:37`), mas não são entregues a URL externa.

### 5.4 Jobs do Plunk (BullMQ repeatable, `PL/apps/api/src/app.ts`)
| Fila (jobId fixo) | Frequência | Fonte |
|---|---|---|
| domain-verification | */5 min (SES) | `app.ts:482-490` |
| segment-count | */5 min | `app.ts:497-505` |
| api-request-cleanup | 03:00 diário | `app.ts:512-520` (pattern linha 517) |
| idempotency-key-cleanup | de hora em hora | `app.ts:527-535` (pattern 532) |
| email-body-cleanup | 04:00 diário | `app.ts:542-550` (pattern 547) |
| card-verification-sweep | */15 min | `app.ts:558-566` |
| campaign-stats-sweep | */2 min | `app.ts:575-583` |
| snooze-sweep | */5 min | `app.ts:593-601` |
| scheduled-email-sweep | */5 min | `app.ts:610-618` |
Mapeamento nome<->linha de pattern: lido pelas linhas de `pattern:` (487,502,517,532,547,563,580,598,615) em ordem; correspondência fila->pattern é pela ordem de `add(` (482,497,512,527,542,558,575,593,610). Também existem filas sob demanda (email, campaign, import, bulk-contact, whatsapp, meter, workflow) em `apps/api/src/jobs/*`. Não existe job de publicação social, polling de redes ou renovação de token OAuth de rede.

### 5.5 Lacunas (TryPost/OpenReply -> Plunk), só redes do escopo
| Capacidade | TryPost/OpenReply | Plunk hoje | Lacuna |
|---|---|---|---|
| Chaves de API múltiplas, nomeadas, por usuário+workspace, revogáveis | `ApiKeyController` (`TP/.../ApiKeyController.php:18-67`) | 1 `sk_`+1 `pk_` por projeto | criar modelo ApiKey (nome, hash, lastUsed, revogação) |
| Autorização por papel em cada endpoint/tool | policies (`WorkspacePolicy.php`) | OWNER/ADMIN/MEMBER, sem policy por recurso na API-chave | definir matriz por capacidade |
| REST de posts sociais, mídia, fila de horários, recorrência, aprovação, notas | `routes/api.php:46-147` | inexistente | novo domínio + controllers |
| Tools MCP sociais (85 no TryPost) | `TryPostServer.php:110-205` | 42 tools de email | novos módulos em `apps/mcp/src/tools`; MCP é stdio com chave estática, sem OAuth (TryPost usa OAuth + rate limit por token) |
| Webhooks de saída assinados com log, replay, pausa automática e retenção 7 dias | `DispatchWebhook.php`, `PruneWebhookLogs.php` | só passo WEBHOOK de workflow | recurso Webhook + WebhookLog + fila + HMAC + guarda SSRF (Plunk já tem `safeFetch`) |
| Eventos `post.*` | `EventType.php:12-19` | não existem | definir catálogo (Instagram, Facebook, Threads, TikTok, YouTube, Pinterest, Telegram) |
| Notificações por usuário (publicado, falhou, conta desconectada, em risco) com preferências | `Notification\Type.php`, `User.php:181-184` | só ntfy de operador | modelo de preferências + email/in-app |
| RSS (leitor com backoff, limites 100 itens/50 feeds/5 MiB) | `config/trypost.php` bloco rss_feeds | inexistente | fila `rss-poll` repeatable 5 min + modelo Feed/Item |
| Repurpose IG/FB -> reel/short/TikTok | `PollRepurposeSource.php`, `ProcessRepurposeItem.php` | inexistente | depende de integração Meta + publicação |
| Jobs: processar agendados (1 min), renovar tokens (15 min), recuperar travados (30 min), conexões, métricas | `routes/console.php:28-73` | nenhum equivalente; menor granularidade é */2 min | adicionar filas BullMQ repeatable; note que o scheduler do Plunk usa `jobId` fixo para evitar duplicata (`app.ts:489`) |
| Cron autenticado por segredo (OpenReply) | `cron.sh`, `vercel.json` | não necessário: BullMQ cobre | substituir por repeatables; manter heartbeat de worker (`OR/lib/ops/worker-health.ts`, `dm-worker.ts:18-32`) |
| Limite de taxa por conta de rede (Meta 200/h/DAU, TikTok etc.) | `config/trypost.php` bloco repurpose; limiter `analytics`/`external-posts` (`AppServiceProvider.php:240-250`) | token bucket por endpoint, não por conta de rede | limiter por provedor/conta |

## 6. O que NÃO li (limites desta pesquisa)
- Não li o conteúdo de cada tool MCP do TryPost além de `schema()` por grep de chaves, nem os Form Requests (regras de validação, tamanhos, enums de `meta` por rede, `PostPlatformMetaRules`); as colunas "Inputs" 1.4 são só nomes dos campos.
- Notas de post (List/Create/Update/Delete/Reactions): não confirmei a policy aplicada (grep não achou `denyUnlessCan` direto; vem possivelmente de `Concerns/ResolvesPostNotes.php`, não lido).
- Não li `LoadMcpWorkspace`, `AuthenticateMcp`, OAuth/Passport, `workspace.token` (escopo do token, expiração) nem `StoreApiKeyRequest`/`CreateApiKey` (campos, expiração).
- Não li os valores `trypost.mcp_requests_per_minute/hour` nem `config('app.pagination.default')`.
- Não li `RssFeedFetcher`, `SyncRssFeedItems`, `AddRssFeed` (validação de URL/SSRF, dedupe) nem os `SourceFetcher` de repurpose por rede (Graph API: campos, limites), nem `CreateRepurpose`/`UpdateRepurpose` (regras de `destinations`).
- Não detalhei os comandos de analytics, `RefreshExpiringTokens`, `RecoverStuckPosts`, `ProcessScheduledPosts` (apenas descrições dos comandos e frequências).
- OpenReply: não li `app/api/mcp`, `app/api/v1/campaigns`, `integrations/keys` (API/MCP próprios do OpenReply, relevantes ao item 1) nem `lib/queue/process-webhook.ts`; não verifiquei envio de emails de notificação.
- Plunk: não li `safeFetch` (retry/SSRF do passo WEBHOOK), `NtfyService` além da lista de métodos, `packages/notifications`, controllers (Campaigns, Contacts, etc.) nem os processadores de job (apenas o cabeçalho/pattern em `app.ts`). Não li `.env*`.
- Números de linha marcados com `~` são aproximados (obtidos de trechos `sed` com offset); os demais foram lidos diretamente.
