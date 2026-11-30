# Inventário funcional: métricas e analytics (TryPost + OpenReply)

Escopo de redes: Instagram, Facebook, Threads, TikTok, YouTube, Pinterest e Telegram. X, LinkedIn, Bluesky, Mastodon, Discord e Google Business foram ignorados (aparecem só quando o código compartilhado os cita de passagem).

Convenção de citação: `T:` = `/Users/augustoc/Desenvolvimento/versaware/trypost`, `O:` = `/Users/augustoc/Desenvolvimento/versaware/openreply`. Formato `arquivo:linha` (ou `linha-linha`). Todo trecho foi lido no código; o que não foi lido está na seção 11.

---

## 0. Resumo executivo

1. O TryPost tem um pipeline completo de analytics (descoberta de publicações, coleta diária de métricas por post, snapshot diário de seguidores, relatórios, exportação CSV/Markdown, API/MCP). Cobre Instagram (dois modos de login), Facebook, Threads, TikTok, YouTube e Pinterest.
2. **Telegram não tem analytics de métricas no TryPost**. Está explicitamente excluído (`T:app/Enums/SocialAccount/Platform.php:52`). A única coisa parecida é um webhook que grava a contagem de reações da mensagem em `posts.meta.reactions` (seção 2.7), e que nenhuma tela de Insights lê (verificado, seção 10).
3. **OpenReply é só Instagram** (declarado em `O:app/page.tsx:70-71`). Suas estatísticas são de automação de comentário-para-DM: DMs enviados/pulados/falhos, cliques em links rastreados, CTR, palavras-chave, relatório público compartilhável, e uma visão geral de posts do Instagram com seguidores. Não existe nada para Facebook, Threads, TikTok, YouTube, Pinterest ou Telegram no OpenReply (seção 10).
4. Semântica central do TryPost que o port precisa preservar: as métricas por post são **acumuladas desde a publicação (lifetime)** e gravadas como **uma linha por post por dia**. Os relatórios de período agregam **o último snapshot de cada post publicado no período**, não o delta de métricas dentro do período (seção 5.1).

---

## 1. TryPost: arquitetura e agendamento

### 1.1 Fluxo de ponta a ponta

1. **Descoberta (publication discovery)**: lista os posts da conta na rede e grava em `analytics_publications`. Primeiro um backfill de até 365 dias, depois descoberta incremental.
2. **Coleta de métricas por post**: um job por publicação por dia lê as métricas na rede e grava em `analytics_publication_daily_snapshots`.
3. **Snapshot de seguidores**: um job por conta por dia grava em `analytics_account_daily_snapshots`.
4. **Leitura**: ações em `app/Actions/Analytics` montam o relatório (workspace, canal, publicação) para as telas Inertia, exportações e API.

### 1.2 Agendamentos (todos em UTC, `onOneServer`, `withoutOverlapping`)

| Tarefa | Quando | Citação |
|---|---|---|
| `DispatchAccountDailyAnalytics` (seguidores) | diário 02:00 UTC | `T:routes/console.php:42-46` |
| `DispatchPublicationDiscovery` exceto X | cron `0 */N * * *`, N = `PUBLICATION_DISCOVERY_INTERVAL_HOURS` (padrão 3) | `T:routes/console.php:47-51`, `T:config/trypost.php:321` |
| `DispatchPublicationDiscovery` só X | N = `X_PUBLICATION_DISCOVERY_INTERVAL_HOURS` (padrão 24) (fora do escopo, só para entender o `--except-platform`) | `T:routes/console.php:52-56`, `T:config/trypost.php:322` |
| `DispatchPublicationMetrics` | diário 03:00 UTC | `T:routes/console.php:57-61` |
| `FinalizeAccountDailySnapshots` (carry-forward do dia) | diário 23:30 UTC | `T:routes/console.php:62-67` |
| `FinalizeAccountDailySnapshots(daysAgo: 1)` (recuperação) | diário 00:30 UTC | `T:routes/console.php:68-73` |
| `ResolveTikTokVideoIds` | a cada 15 min | `T:routes/console.php:34` |
| `RankPostingStreaks` | diário | `T:routes/console.php:36` |

- O N do cron é limitado a 1..24: `T:app/Support/Analytics/DiscoverySchedule.php:9-14`.
- Sobreposição de descoberta: a descoberta incremental começa em `high_watermark_at − PUBLICATION_DISCOVERY_OVERLAP_HOURS` (padrão 6): `T:config/trypost.php:323`, `T:app/Actions/Analytics/AdvanceAnalyticsSyncState.php:473-488`.

### 1.3 Quem é elegível

- Conta social conectada (`status = Connected`) e plataforma "incluída em analytics" (`T:app/Models/SocialAccount.php:599-607`). `isIncludedInAnalytics()` exclui LinkedIn, LinkedInPage, Telegram, Discord e GoogleBusiness (`T:app/Enums/SocialAccount/Platform.php:49-56`).
- A conta do workspace precisa de `hasAppAccess()`: self-hosted sempre true; senão assinatura ativa ou trial genérico (`T:app/Models/Account.php:216-223`). Checado nos comandos de dispatch e dentro de cada job (`T:app/Console/Commands/Analytics/DispatchAccountDailyAnalytics.php:28`, `T:app/Jobs/Analytics/CollectPublicationMetrics.php:105-109`).
- Permissões (escopos OAuth): cada rede declara em `config/trypost.php` quais escopos cada "feature" exige (`followers`, `post_insights`, `post_insights_extended`, `post_history`). `ChannelPermissions::permits()` exige que (a) a feature esteja habilitada (todos os escopos fazem parte da lista que o connect pede, `T:app/Support/ChannelPermissions.php:98-101`) e (b) o grant armazenado na conta não falte escopo (`T:app/Support/ChannelPermissions.php:38-45,118-121`). **Grant desconhecido (`scopes` vazio) é tratado como completo** (`:40-42`). Cada coletor chama `AnalyticsCollectionException::unlessPermitted`, que lança categoria `permission` antes de qualquer request (`T:app/Exceptions/Analytics/AnalyticsCollectionException.php:54-65`).
- Quando a descoberta não tem o escopo `post_history`, o estado de sync vai para `paused` e nada é consultado (`T:app/Console/Commands/Analytics/DispatchPublicationDiscovery.php:49-55`, `T:app/Jobs/Analytics/AbstractPublicationSync.php:93-97`).

### 1.4 Descoberta e backfill

- Primeira vez numa conta: `BootstrapAccountAnalytics` cria dois estados de sync (`publication_backfill` e `publication_discovery`); o backfill tem `target_since = agora − 365 dias` (`T:app/Jobs/Analytics/BootstrapAccountAnalytics.php:67-71,94-97`). `SyncCollector` só tem esses dois valores (`T:app/Enums/Analytics/SyncCollector.php:9-10`).
- Cada página é um job na fila `analytics` (`AbstractPublicationSync`): tries ilimitado (`tries = 0`), `maxExceptions = 6`, `timeout = 180`, até 5 reagendamentos transitórios (`T:app/Jobs/Analytics/AbstractPublicationSync.php:34-42`). Sem sobreposição por conta e coletor (`:60-62`).
- Backoff de falhas transitórias (`transient`/`rate_limited`): `[300, 3600, 7200, 10800, 14400]` s, e se a rede informou quando o limite acaba, usa o maior entre o backoff e o `retryAt` limitado ao fim do dia UTC (`T:app/Jobs/Analytics/AbstractPublicationSync.php:73-76,190-198`). Esgotadas as 5 tentativas, ou categoria não transitória, o estado vira `failed` (categoria `queue_failed` para transitórias) (`:164-181`).
- Cursor inválido (`invalid_cursor`): reinicia o cursor (`:117-121`, detecção em `T:app/Support/Analytics/InvalidPublicationCursor.php:11-34`).
- A descoberta só roda depois que o backfill está terminal (`T:app/Jobs/Analytics/DiscoverAccountPublications.php:19-26`). Backfill preso `pending` há mais de 2 h é retomado (`T:app/Console/Commands/Analytics/DispatchPublicationDiscovery.php:29,90-102`).
- Parada do backfill: página exaurida pelo provedor ou página cujo post mais antigo ≤ `target_since` (`T:app/Actions/Analytics/AdvanceAnalyticsSyncState.php:196-199,209`). Estado final: `provider_limited` se alguma linha veio sem data; `partial` se há motivo parcial; senão `complete` (`:207-232`). Enum de estados: `T:app/Enums/Analytics/SyncStatus.php:9-15`.
- Depois de cada página: importa posts externos (`ImportExternalPosts`, não lido) e enfileira a primeira leitura de métricas das publicações novas (`T:app/Jobs/Analytics/AbstractPublicationSync.php:134-139`).

### 1.5 Coleta de métricas por post

**Despacho diário (03:00 UTC)**: para cada conta elegível, publicações `available` com `provider_published_at ≤ agora − 60 min` (`FIRST_READ_DELAY_MINUTES`, `T:app/Support/Analytics/SyncCadence.php:35`) e que (a) foram publicadas dentro da janela (`agora − 30 dias`, início do dia) **ou** (b) ainda não têm nenhum snapshot (baseline). Stories só se publicados nas últimas 24 h (`T:app/Console/Commands/Analytics/DispatchPublicationMetrics.php:37-55,64-77`). `baseline = published < início da janela` (`:54`). Janela = `METRICS_WINDOW_DAYS = 30` para todas as redes do escopo (`T:app/Support/Analytics/SyncCadence.php:15,37-56`).

**Primeira leitura**: ao descobrir ou publicar um post sem snapshot, o job `CollectPublicationMetrics` é agendado para `max(publicado + 60 min, agora)` (`T:app/Actions/Analytics/QueuePublicationMetricsForPage.php:64-71`). Posts publicados pelo próprio TryPost entram via job `SyncTryPostPublication` (`T:app/Jobs/Analytics/SyncTryPostPublication.php:25-40`).

**Job `CollectPublicationMetrics`** (`T:app/Jobs/Analytics/CollectPublicationMetrics.php`):
- Fila `analytics`; `tries = 0`, `maxExceptions = 3`, `timeout = 180`, `backoff [300, 1800, 3600]`, `retryUntil = fim do dia seguinte à data de observação` (`:36-40,74-82`).
- Middleware: `RateLimited('analytics-publications')` e `WithoutOverlapping` por publicação+data (`:52-61`).
- Se a data de observação já passou, redespacha para hoje (`:90-97`).
- Elegibilidade: identidade da conta confere com a publicação (workspace, plataforma, `platform_user_id`); story IG com mais de 24 h é descartado; fora da janela e sem `baseline`, descarta; uma leitura por data, salvo `refreshSameDay` (`:185-209`).
- Para TikTok com `remote_id` ainda não numérico (publish_id), resolve o video id antes (`:117-122`).
- Reagendamento: categorias `rate_limited`, `transient`, `delayed`, até 5 vezes, na próxima janela entre 06, 10, 14, 18 e 22 h UTC da data de observação (stories: +30 min), respeitando o `retryAt` do provedor se for maior, e nunca além do fim do dia (stories: nunca além de publicado+24 h) (`:211-264`).
- Falhas: `gone` (HTTP 404/410 confirmados) marca a publicação `deleted` sob lock, e se `deletedOnNetwork` marca o post como excluído na rede (`:141-183`). Em leitura **baseline** com categoria `malformed`/`unsupported`, incrementa `metric_failures`; ao chegar a 3 (`MAX_METRIC_FAILURES`) a publicação vira `unavailable` (`:34,149-160`); sucesso zera o contador (`:128-130`).

**Stories do Instagram**: a descoberta captura `/stories` na primeira página de cada execução (Instagram só devolve story por 24 h) (`T:app/Services/Analytics/Collectors/Publications/InstagramPublicationCollector.php:17-23,44,76-99`). `ScheduleInstagramStoryMetrics` agenda 3 leituras uma única vez por story: agora, publicado+6 h e expiração−30 min (`T:app/Jobs/Analytics/ScheduleInstagramStoryMetrics.php:42-64`).

### 1.6 Seguidores (snapshot diário)

- `CollectAccountDailySnapshot` (fila `analytics`, `timeout 150`, `maxExceptions 3`, backoff `[300,1800,3600]`, `retryUntil` fim do dia seguinte) (`T:app/Jobs/Analytics/CollectAccountDailySnapshot.php:25-57`).
- Pula se já existe snapshot `actual` do dia (`:82-91`). Categorias `authentication`/`permission` e não transitórias apenas registram log, sem retry (`:100-112`). Transitórias: até 6 tentativas, próxima janela 06/10/14/18/22 h UTC do dia (`:119-164`).
- Fecho do dia: às 23:30 UTC (e 00:30 do dia anterior) para toda conta conectada incluída em analytics, se não há snapshot `actual` do dia, copia o último valor conhecido como `carried_forward`; sem histórico anterior, não grava nada (`T:app/Jobs/Analytics/FinalizeAccountDailySnapshots.php:42-54`, `T:app/Jobs/Analytics/FinalizeAccountDailySnapshot.php:63-98`). Um snapshot `actual` nunca é sobrescrito por `carried_forward` (`T:app/Actions/Analytics/WriteAccountDailySnapshot.php:42-45`).

### 1.7 Limites de taxa e filas

- Todos os jobs de publicação usam o limiter `analytics-publications` (`T:app/Providers/AppServiceProvider.php:240-243`), que chama `analyticsRateLimits()` do job.
- **30 jobs/minuto por conta** (`PER_ACCOUNT_PER_MINUTE`) para todas as redes; **TikTok tem um segundo limite compartilhado de 500/min por app** (documentado: 600/min por endpoint) (`T:app/Support/Analytics/AnalyticsRateLimits.php:34,43-52,60`). Meta e Pinterest limitam por token (docblock `:15-18`). **YouTube não tem guarda compartilhada**; `quotaExceeded`/429 viram `rate_limited` e o código afirma pedir mais cota ao Google (`:23-26`; mapeamento em `T:app/Exceptions/Analytics/AnalyticsCollectionException.php:74-76`; o pedido de cota em si não foi encontrado no código lido).
- Horizon, fila `analytics`: `minProcesses 1`, `maxProcesses 2`, `timeout 630`, `memory 256`, `tries 1` (`T:config/horizon.php:259-271`); produção sobe `maxProcesses` para 4 (`:340-343`); local usa 1 (`:378-380`).
- Timeout HTTP de leitura: 120 s (`T:app/Services/Analytics/Collectors/Publications/AbstractApiPublicationCollector.php:99`, `T:app/Services/Analytics/Collectors/Followers/AbstractFollowerCollector.php:30`).
- Token: `AnalyticsAccessToken::for` renova o token se `needsProactiveTokenRefresh()`; falha de renovação vira `authentication`, indisponibilidade da plataforma vira `transient` (`T:app/Support/Analytics/AnalyticsAccessToken.php:19-32`).

### 1.8 Categorias de erro

Meta (`T:app/Support/Analytics/MetaAnalyticsResponse.php:18-34`):

| Categoria | Condição |
|---|---|
| `rate_limited` | HTTP 429 ou código Graph 4, 17, 32, 80001, 80002 |
| `authentication` | HTTP 401 ou código 190 |
| `permission` | HTTP 403 ou código 10, 200 |
| `transient` | HTTP 5xx ou código 1, 2 |
| `malformed` | demais |
| `missingObject` | código 100 com subcódigo 33 (`:41-44`) |

Demais redes (`T:app/Exceptions/Analytics/AnalyticsCollectionException.php:71-90`): 429 ou razão Google `quotaExceeded|rateLimitExceeded|userRateLimitExceeded` = `rate_limited`; 401 = `authentication`; 403 = `permission`; 5xx = `transient`; resto `malformed`; `gone = true` se 404/410. `retryAt` vem de `RetryAfter::from` (cabeçalhos `Retry-After`/reset, implementação em `NetworkLimitReset`, não lida) (`T:app/Support/Analytics/RetryAfter.php:17-22`). TikTok responde HTTP 200 com `error.code`; mapeamento próprio: `rate_limit_exceeded`=`rate_limited`, `access_token_invalid`=`authentication`, `internal_error`=`transient`, outro=`permission` (`T:.../Metrics/TikTokPublicationMetricsCollector.php:26-38`, `T:.../Publications/TikTokPublicationCollector.php:41-59`).

---

## 2. TryPost: coletores por rede

Contratos comuns: o valor numérico vira `MetricValue(key, value, unit, timeBasis, precision, availability, providerMetric)` (`T:app/Dto/Analytics/MetricValue.php:16-26`); `count()` converte para inteiro e `decimal()` aplica multiplicador (ms arredondado) (`T:app/Services/Analytics/Collectors/Metrics/AbstractPublicationMetricsCollector.php:190-238`). Leitura sem nenhuma métrica suportada lança `malformed` (`:183-185`). Os insights Meta aceitam `total_value.value` ou `values.0.value` (`:252`).

**Engajamento (`engagements`) derivado** (`:269-311`): se já veio `engagements`, usa; se veio `total_interactions`, copia como `engagements`; senão soma as métricas presentes entre `reactions, comments, shares, saves, quotes, bookmarks, clicks, link_clicks, pin_clicks, outbound_clicks` (`providerMetric = 'derived_interactions'`).

Todas as métricas abaixo têm `time_basis = lifetime`, exceto Pinterest (`rolling_90_days`) onde indicado.

### 2.1 Instagram (`instagram` via Instagram Login e `instagram-facebook` via Facebook Login)

Hosts: `graph.instagram.com/v25.0` e `graph.facebook.com/v25.0` (`T:config/trypost.php:643,667`; escolhido por `Platform::graphApiUrl`, `T:app/Enums/SocialAccount/Platform.php:469-477`). As duas plataformas são a mesma "network" `instagram` (`:34-41`).

**Escopos** (`T:config/trypost.php`):
- `instagram`: pedidos `instagram_business_basic, instagram_business_content_publish, instagram_business_manage_insights, instagram_business_manage_comments` (`:634`). Seguidores exigem `instagram_business_basic` (`:639`); insights de post exigem `instagram_business_basic` + `instagram_business_manage_insights` (`:640`); histórico exige `instagram_business_basic` (`:641`).
- `instagram-facebook`: pedidos `public_profile, pages_show_list, pages_read_engagement, business_management, instagram_basic, instagram_content_publish, instagram_manage_insights, instagram_manage_comments` (`:658`). Seguidores: `instagram_basic` + `pages_read_engagement` (`:663`); insights: `instagram_basic` + `instagram_manage_insights` + `pages_read_engagement` (`:664`); histórico: `instagram_basic` (`:665`).

**Conta (seguidores)**: `GET {graph}/{platform_user_id}?fields=followers_count` → `followers_count`, precisão exata (`T:.../Followers/InstagramFollowerCollector.php:19-26`).

**Descoberta**: `GET {graph}/{platform_user_id}/media?fields=…&limit=50&after=cursor`; `fields` = `id,caption,media_type,media_url,permalink,thumbnail_url,timestamp` (+ `media_product_type` só em `instagram-facebook`) (`T:.../Publications/InstagramPublicationCollector.php:26,39-43,101-106`). Primeira página também lê `GET …/stories?fields=…&limit=100`; recusa por `permission`/`malformed` é engolida (`:76-99`). Tipo de conteúdo: `STORY`→story, `REELS`→reel, `CAROUSEL_ALBUM`→carousel, `VIDEO` em `instagram`→reel, `VIDEO` em `instagram-facebook`→video, `IMAGE`→image (`:128-142`). Posts mais antigos que o `cutoff` encerram a paginação (`:57-60`), stories ignoram o cutoff (`:70-73`).

**Métricas por post**: `GET {graph}/{media-id}/insights?metric=…` (`T:.../Metrics/InstagramPublicationMetricsCollector.php:31-79`).
- Requisição obrigatória: feed/reel `reach,views,likes,comments,shares,saved`; story `reach,views,replies` (`:37-41`). Falha dela falha a leitura.
- Requisição opcional (`optionalInsightItems`: tenta junto; se falhar com `permission`/`malformed`, repete métrica por métrica e ignora as recusadas, `T:.../AbstractMetaPublicationMetricsCollector.php:145-169`): story `shares,total_interactions,reposts,follows,profile_visits,profile_activity`; reel `total_interactions,reposts,ig_reels_video_view_total_time,ig_reels_avg_watch_time`; demais `total_interactions,reposts,follows,profile_visits,profile_activity` (`:48-52`).
- Story: terceira requisição `metric=navigation&breakdown=story_navigation_action_type`; mapeia `TAP_FORWARD→taps_forward`, `TAP_BACK→taps_back`, `TAP_EXIT→exits`, `SWIPE_FORWARD→swipes_forward`, total = `navigation` ou soma (`:19-24,82-114`).
- Mapeamento para chaves internas (`:59-78`): `reach→reach`, `views→views`, `likes→reactions`, `comments→comments` (story: `replies→comments`), `shares→shares`, `saved→saves`, `reposts→reposts`, `total_interactions→total_interactions` (e `engagements`), `follows→follows`, `profile_visits`, `profile_activity`, `navigation/taps_*/exits/swipes_forward→story_*`, `ig_reels_video_view_total_time→watch_time_milliseconds`, `ig_reels_avg_watch_time→average_watch_time_milliseconds` (valores já em ms, sem multiplicador).
- Exposição para a taxa de engajamento: `reach` (prioridade 1), depois `impressions`, depois `views` (seção 5.2).
- Exclusão: se a leitura falha com `malformed`+objeto inexistente (Graph 100/33), ou todas as leituras foram recusadas com um "objeto inexistente", o post só é considerado excluído se também `GET {graph}/{id}?fields=id` responde objeto inexistente **e** `GET {graph}/{user}/media?fields=id&limit=1` ainda funciona (mesmo token). Story nunca é checado (`T:.../AbstractMetaPublicationMetricsCollector.php:51-80`).

### 2.2 Facebook (Página)

Host `graph.facebook.com/v25.0` (`T:config/trypost.php:629`). **Escopos**: pedidos `public_profile, pages_show_list, pages_read_engagement, pages_manage_posts, read_insights, business_management, pages_read_user_content, pages_manage_engagement` (`:619`). Seguidores, insights básicos e histórico: `pages_read_engagement` (`:623,624,626`); insights estendidos (a aba `insights` do Graph): `read_insights` (`:625`).

**Seguidores**: `GET {graph}/{page_id}?fields=followers_count` (`T:.../Followers/FacebookFollowerCollector.php:19-26`).

**Descoberta**: `GET {graph}/{page_id}/published_posts?fields=id,message,created_time,permalink_url,status_type,attachments{media_type,type,url,media,target,subattachments}&limit=50` (`T:.../Publications/FacebookPublicationCollector.php:19-21,32-36`). Tipo: mais de 1 subattachment = carousel; "reel" no type/url = reel; video; photo/image; link; sem attachment = text (`:89-104`). Nunca produz `story` na descoberta (o `match` não tem esse caso); stories do Facebook só entram como publicações via post publicado pelo TryPost (`T:app/Actions/Analytics/SyncTryPostPublication.php:57-58`). Vídeo/foto única guarda `video_id`/`photo_id` em `provider_metadata` (`:60-61,77-81`); vídeos hidratam a miniatura com `GET {graph}/{video_id}?fields=picture,permalink_url` (`:64-67,124-135`).

**Métricas por post** (`T:.../Metrics/FacebookPublicationMetricsCollector.php:75-143`). Cada leitura é opcional individualmente (o docblock `:20-24` explica: insights são recusados para Páginas pequenas e `comments` é conteúdo de usuário):
- Id `{page_id}_{post_id}` é lido como post; id sem `_` é lido como vídeo (`:70-73`).
- Aba de insights (só se `post_insights_extended`=`read_insights` permitido; caso contrário registra `permission` e segue, `:92-98`): `GET {graph}/{id}/insights` (post/story) ou `/{video_id}/video_insights` (vídeo), com `period=lifetime` e `metric`:
  - post: `post_media_view, post_total_media_view_unique, post_reactions_like_total, post_clicks`;
  - vídeo/reel: `fb_reels_total_plays, post_video_likes_by_reaction_type, post_video_social_actions`;
  - story: `page_story_impressions_by_story_id, page_story_impressions_by_story_id_unique, story_interaction, pages_fb_story_thread_lightweight_reactions, pages_fb_story_replies, pages_fb_story_shares` (`:85-89`).
- Nó do post (somente post com id `page_post`, não vídeo/story): `GET {graph}/{id}?fields=reactions.limit(0).summary(total_count),shares` e `?fields=comments.limit(0).summary(total_count)` (`:100-121`).
- Mapeamento (`:123-136`): `post_media_view`→`impressions` (story: `page_story_impressions_by_story_id`); `post_total_media_view_unique`→`reach` (story: `…_unique`); `fb_reels_total_plays`→`views`; `reactions`←total do nó (fallback: `post_reactions_like_total` / `post_video_likes_by_reaction_type` / `pages_fb_story_thread_lightweight_reactions`); `comments`←total do nó (fallback `pages_fb_story_replies`); `shares`←`shares.count` do nó (fallback `pages_fb_story_shares`); `clicks`←`post_clicks`; `total_interactions`←`story_interaction` (story) ou `post_video_social_actions` (demais).
- Se nenhuma métrica foi obtida e houve recusa por permissão, lança `permission` (`:138-140`).
- Exclusão: id de post usa `GET {id}/insights?metric=post_media_view&period=lifetime` (porque o nó devolve código 10 também para falta de permissão); vídeo usa `GET {id}?fields=id`; confirma com `GET {page}/published_posts?fields=id&limit=1`. Para vídeo, um Reel que responde `malformed` já conta como possível exclusão (`:37-65`).

### 2.3 Threads

Host `graph.threads.net/v1.0` (`T:config/trypost.php:686`). **Escopos**: pedidos `threads_basic, threads_content_publish, threads_manage_insights, threads_manage_replies` (`:677`); seguidores e insights exigem `threads_basic` + `threads_manage_insights` (`:682-683`); histórico `threads_basic` (`:684`).

- **Seguidores**: `GET {graph}/{user_id}/threads_insights?metric=followers_count` → `total_value.value` (`T:.../Followers/ThreadsFollowerCollector.php:19-29`).
- **Descoberta**: `GET {graph}/{user_id}/threads?fields=id,media_product_type,media_type,media_url,permalink,text,timestamp,thumbnail_url,is_quote_post,<campos de enquete>&limit=50`; tipo: `poll_attachment` presente = poll, `VIDEO`, `IMAGE`, `CAROUSEL_ALBUM`, senão text (`T:.../Publications/ThreadsPublicationCollector.php:18-20,31-35,74-86`).
- **Métricas**: `GET {graph}/{post_id}/insights?metric=views,likes,replies,reposts,quotes` → `views`, `reactions`(likes), `comments`(replies), `shares`(reposts), `quotes` (`T:.../Metrics/ThreadsPublicationMetricsCollector.php:29-47`). Enquetes: leitura extra do `poll_attachment` do post enquanto a enquete não está `closed` (`:58-80`). Exposição para engajamento: `views` (não há reach/impressions).

### 2.4 TikTok

API `open.tiktokapis.com/v2` (`T:config/trypost.php:595`). **Escopos**: pedidos `user.info.basic, user.info.profile, user.info.stats, video.publish, video.upload, video.list` (`:599`). Seguidores exigem `user.info.stats` (`:591`); insights e histórico exigem `video.list` (`:592-593`). O comentário de config avisa que sem Display API o app deve tirar `user.info.profile`, `user.info.stats`, `video.list` e "os analytics degradam" (`:596-598`).

- **Seguidores**: `GET /user/info/?fields=follower_count` → `data.user.follower_count` (`T:.../Followers/TikTokFollowerCollector.php:19-25`).
- **Descoberta**: `POST /video/list/?fields=id,title,video_description,create_time,duration,cover_image_url,share_url` com `{max_count: 20, cursor}` (`T:.../Publications/TikTokPublicationCollector.php:19-21,29-40`); cursor expira → `invalid_cursor` (`:44-46`); `has_more`/`cursor` controlam a paginação (`:99-109`); tipo sempre `video` (`contentTypeReported: false`, `:86-88`); `duration` em `provider_metadata`, validade do `cover_image_url` extraída de `x-expires`/`expires` (`:91-95,112-120`).
- **Métricas**: `POST /video/query/?fields=id,view_count,like_count,comment_count,share_count` com `{filters:{video_ids:[id]}}` → `views`, `reactions`, `comments`, `shares` (`T:.../Metrics/TikTokPublicationMetricsCollector.php:22-52`). **Só estas quatro**. Exposição: `views`. Se o vídeo não vem na resposta, `malformed` (`:43-45`).
- **Resolução de `publish_id` → id público do vídeo**: se o `remote_id` não é numérico, `POST /post/publish/status/fetch/` com `{publish_id}` e lê `data.publicaly_available_post_id.0` (o nome do campo na API tem esse typo); sem id ainda, lança categoria `delayed` (reagendada) (`:55-71`). Varredura `social:resolve-tiktok-video-ids` a cada 15 min para posts públicos (`privacy_level = PUBLIC_TO_EVERYONE`) dos últimos 30 dias; reconsulta a cada 10 min na 1ª hora, 60 min no 1º dia, 1440 min depois (`T:app/Console/Commands/ResolveTikTokVideoIds.php:23-65`).

### 2.5 YouTube

APIs: Data v3 `www.googleapis.com/youtube/v3` e Analytics v2 `youtubeanalytics.googleapis.com/v2` (`T:config/trypost.php:613-614`). **Escopos** pedidos: `youtube.upload, youtube.readonly, youtube.force-ssl, yt-analytics.readonly` (`:604`). Alternativas aceitas por feature (`T:app/Support/Analytics/YouTubeScopes.php:33-48`): leitura (seguidores, post_insights, post_history) = qualquer de `youtube.readonly, youtube, youtube.force-ssl, youtubepartner`; **`post_insights_extended` = `yt-analytics.readonly` ou `yt-analytics-monetary.readonly`** (`T:config/trypost.php:608-611`).

- **Seguidores**: `GET /channels?part=statistics&id={channel}` → `subscriberCount` com precisão `approximate`; se `hiddenSubscriberCount = true` grava `followers = null` (`T:.../Followers/YouTubeFollowerCollector.php:21-43`).
- **Descoberta**: `GET /channels?part=contentDetails` (playlist de uploads, em cache 30 dias, chave `analytics:youtube-uploads:{conta}:{canal}`), `GET /playlistItems?part=contentDetails&playlistId=…&maxResults=50&pageToken`, `GET /videos?part=snippet,contentDetails&id=…` (`T:.../Publications/YouTubePublicationCollector.php:19-21,29-48,105-125`). Tipo sempre `video`, `short_classification: 'unknown'`: **a descoberta não distingue Shorts** (`:83-96`); o tipo `short` só aparece para posts criados pelo TryPost (`T:app/Actions/Analytics/SyncTryPostPublication.php:59`).
- **Métricas** (`T:.../Metrics/YouTubePublicationMetricsCollector.php`):
  - Data API: `GET /videos?part=statistics&id=<até 50 ids>`; reaproveita 1 chamada para até 49 outros vídeos do mesmo canal que ainda precisam de leitura no dia (1 unidade de cota por 50 vídeos), com cache de 6 h por vídeo/dia (`:28-30,86-118`). Dá `views`←`viewCount`, `reactions`←`likeCount`, `comments`←`commentCount`. Vídeo ausente = `deletedOnNetwork` (`:76-78`).
  - Analytics API (só se `yt-analytics` permitido): `GET /reports?ids=channel==MINE&startDate=<data de publicação>&endDate=<data de observação>&metrics=views,engagedViews,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,videosAddedToPlaylists,subscribersGained,subscribersLost&filters=video=={id}` (`:32-35,131-147`). Mapeamento: `engaged_views`, `watch_time_milliseconds` = `estimatedMinutesWatched × 60000`, `average_watch_time_milliseconds` = `averageViewDuration × 1000`, `average_percentage_viewed` (percent), `shares`, `saves` ← `videosAddedToPlaylists`, `subscribers_gained`, `subscribers_lost` (`:44-56`). Recusa `permission`/`malformed` nesta chamada é ignorada (mantém só o Data API) (`:148-153`). O docblock afirma que o Analytics API atrasa 1 a 3 dias (`:22-25`).
  - Engajamento derivado: reactions + comments + shares + saves quando existirem. Exposição: `views` (não há reach/impressions).

### 2.6 Pinterest

API `api.pinterest.com/v5` (`T:config/trypost.php:707`). **Escopos** pedidos `boards:read, boards:write, pins:read, pins:write, user_accounts:read` (`:699`); seguidores `user_accounts:read` (`:703`); insights e histórico `pins:read` + `boards:read` (`:704-705`).

- **Seguidores**: `GET /user_account` → `follower_count` (`T:.../Followers/PinterestFollowerCollector.php:19-21`).
- **Descoberta**: `GET /pins?page_size=250&bookmark=…&pin_filter=exclude_repins`; **não interrompe a paginação ao cruzar o cutoff** (apenas pula, `continue`) e `canStopAtTarget = false`, ou seja, percorre todos os pins até o fim (`T:.../Publications/PinterestPublicationCollector.php:18,26-30,43-45,68-74`). Tipo: `video`, `carousel` (multiple/carousel), `image` (`:77-85`). Permalink `https://www.pinterest.com/pin/{id}/`.
- **Métricas**: `GET /pins/{id}/analytics?start_date=<observação−89 dias>&end_date=<observação>&metric_types=…` (`T:.../Metrics/PinterestPublicationMetricsCollector.php:26-39`). `metric_types`: `IMPRESSION, SAVE, PIN_CLICK, OUTBOUND_CLICK, SAVE_RATE, TOTAL_COMMENTS, TOTAL_REACTIONS`, mais, para vídeo/short, `VIDEO_MRC_VIEW, VIDEO_AVG_WATCH_TIME, VIDEO_10S_VIEW, QUARTILE_95_PERCENT_VIEW, VIDEO_V50_WATCH_TIME` (`:26-30`). Lê `all.summary_metrics` e `all.lifetime_metrics`.
  - Com base temporal **`rolling_90_days`** (`:51-65`): `impressions`, `saves`, `pin_clicks`, `outbound_clicks`, `save_rate` (valor × 100, percent), `video_views` (`VIDEO_MRC_VIEW`), `average_video_play_time_milliseconds`, `video_views_10_seconds`, `video_views_95_percent`, `total_play_time_milliseconds` (`VIDEO_V50_WATCH_TIME`).
  - Com base **lifetime**: `comments` (`TOTAL_COMMENTS`), `reactions` (`TOTAL_REACTIONS`), vindos de `lifetime_metrics` (`:50,63-64`).
  - Exposição: `impressions`. Engajamento derivado inclui `saves`, `pin_clicks`, `outbound_clicks`, `comments`, `reactions`.
  - Exclusão: 404 no analytics do pin, mais `GET /pins/{id}` 404 e `GET /pins?page_size=1` ok (`:40,75-83`).

### 2.7 Telegram

- Plataforma **excluída de analytics** (`T:app/Enums/SocialAccount/Platform.php:52`); as três fábricas (`FollowerCollectorFactory:29`, `PublicationMetricsCollectorFactory:24`, `PublicationHistoryCollectorFactory:30`, todos em `T:app/Services/Analytics/Collectors/…`) lançam `unsupported` para ele. Config do Telegram não tem bloco `permissions` (`T:config/trypost.php:742-751`).
- Lendo métricas de um post Telegram pela API/MCP/UI, o resultado é `unavailable` com `reason = platform_not_supported` (`T:app/Actions/Analytics/ReadPublicationAnalytics.php:102-104,126-128`; razões em `T:app/Enums/Analytics/MetricsUnavailableReason.php:12-15`).
- O que existe: o webhook do bot recebe `message_reaction_count` e grava `[{type: emoji | "Custom" (lang), count}]` em `posts.meta.reactions` do post cujo `platform_post_id` = `message_id` e cuja conta tem `meta->chat_id` igual ao chat (`T:app/Http/Controllers/Webhooks/TelegramWebhookController.php:23-38`, `T:app/Actions/SocialAccount/StoreTelegramReactions.php:18-45`, rótulo `Custom` em `T:lang/en/analytics.php:326`). O webhook é registrado pedindo `allowed_updates = [message, channel_post, message_reaction_count]` com `secret_token` (`T:app/Actions/SocialAccount/RegisterTelegramWebhook.php:32-36`); verificação do segredo no cabeçalho `X-Telegram-Bot-Api-Secret-Token` (`:25-30` do controller). A chave `reactions` é de sistema: nunca vem de requisição e é preservada ao editar o post (`T:app/Support/PostPlatformMetaRules.php:40-43`, `T:app/Support/PostMeta.php:15-18`). Não encontrei consumo desse dado em telas ou API de analytics (seção 10).
- Telegram entra só no cálculo da sequência semanal de postagem ("posting streak") como publicação feita pelo TryPost em rede sem Insights (`T:app/Actions/Analytics/BuildPostingStreak.php:20-26`).

---

## 3. TryPost: tabelas e colunas

### 3.1 `analytics_account_daily_snapshots` (seguidores por conta e dia)
`T:database/migrations/2026_09_23_142033_create_analytics_account_daily_snapshots_table.php:16-38`

`id uuid PK`; `workspace_id` FK cascade; `social_account_id` FK nullable (nullOnDelete); `social_account_key uuid`; `network string(32)`; `platform_user_id string(191)`; `platform string(32)`; `account_display_name`, `account_username` nullable; `account_avatar_url text` nullable; `date date`; `followers_count bigint` nullable; `metrics json` nullable; `provenance string(32)` (`actual`|`carried_forward`); `precision string(32)` (`exact|approximate|estimated|experimental`); `provider_observed_at` nullable; `collected_at`; timestamps. Único `(social_account_key, date)`; índice `(workspace_id, date)`. Índice extra `(workspace_id, network, platform_user_id, date)` em `T:database/migrations/2026_09_30_163610_add_identity_index_to_analytics_account_daily_snapshots_table.php:14`. Enums: `T:app/Enums/Analytics/ObservationProvenance.php:9-10`, `MetricPrecision.php:9-12`.

`social_account_key` é a identidade estável da conta: reaproveita a chave do último snapshot ou da última publicação da mesma `(workspace, network, platform_user_id)`, senão o id da conta (`T:app/Actions/Analytics/ResolveAnalyticsAccountKey.php:27-41`). Assim o histórico sobrevive à reconexão.

### 3.2 `analytics_publications`
`T:database/migrations/2026_09_23_142034_create_analytics_publications_table.php:16-47`

`id uuid PK`; `workspace_id` FK cascade; `social_account_id` FK nullable; `social_account_key uuid`; `post_platform_id` FK nullable (depois removido); `network(32)`, `platform_user_id(191)`, `platform(32)`, `remote_id(191)`; `provider_published_at timestamp`; `origin(32)` (`trypost|external`, `T:app/Enums/Analytics/PublicationOrigin.php:9-10`); `content_type(32)` (`text,image,carousel,video,reel,story,short,link,poll,unknown`, `T:app/Enums/Analytics/PublicationContentType.php:9-18`); `availability(32)` (`available|deleted|unavailable`, `T:app/Enums/Analytics/PublicationAvailability.php:9-11`); `provider_content_type(64)`, `permalink text`, `excerpt text`, `preview_metadata json`, `account_display_name`, `account_username`, `account_avatar_url`; `first_seen_at`, `last_seen_at`, `provider_synced_at`; `provider_metadata json`; timestamps. Únicos `post_platform_id` e `(social_account_key, remote_id)`; índices `(workspace_id, provider_published_at)`, `(workspace_id, platform_user_id)`.
Alterações: `post_dismissed_at timestamp` nullable (`T:database/migrations/2026_10_01_205105_add_post_dismissed_at_to_analytics_publications_table.php:13-15`); `metric_failures unsignedTinyInteger default 0` e índice `(social_account_id, provider_published_at)` (`T:database/migrations/2026_10_06_100912_add_account_index_and_metric_failures_to_analytics_publications_table.php:13-16`); `post_id uuid` nullable único FK (nullOnDelete) adicionado em `T:database/migrations/2026_10_08_222942_add_target_columns_to_posts_table.php:48-50`, e `post_platform_id` removido em `T:database/migrations/2026_10_08_222944_drop_post_platforms_table.php:33-37` (a tabela `post_platforms` foi eliminada; o vínculo agora é `post_id`).

### 3.3 `analytics_publication_daily_snapshots` (métricas por post e dia)
`T:database/migrations/2026_09_23_142035_create_analytics_publication_daily_snapshots_table.php:16-39`

`id uuid PK`; `publication_id uuid` FK cascade; `date date`; `collected_at`; `provider_observed_at` nullable; `metrics json` nullable (mapa `chave → MetricValue::toArray()` completo); colunas projetadas `bigint` nullable: `reactions_count, comments_count, shares_count, saves_count, views_count, impressions_count, reach_count, engagement_count, exposure_count, watch_time_milliseconds, average_watch_time_milliseconds`; `exposure_kind string(32)` (`reach|impressions|views`, `T:app/Enums/Analytics/ExposureKind.php:9-11`); timestamps. Único `(publication_id, date)`.

Formato do JSON `metrics` por chave: `value, unit (count|milliseconds|percent), time_basis (lifetime|range|rolling_90_days|snapshot), precision, availability (available|unsupported|unavailable|delayed|privacy_limited), provider_metric, period_start, period_end` (`T:app/Dto/Analytics/MetricValue.php:40-52`, enums `T:app/Enums/Analytics/MetricUnit.php`, `MetricTimeBasis.php`, `MetricAvailability.php`). Catálogo de chaves em `T:app/Enums/Analytics/MetricKey.php:9-56`.

### 3.4 `analytics_sync_states`
`T:database/migrations/2026_09_23_142036_create_analytics_sync_states_table.php:16-36`

`id uuid`; `social_account_id` FK nullable; `workspace_id` FK nullable cascade; `network`, `platform_user_id` nullable; `identity_key string(64)`; `collector string(32)`; `status string(32)`; `checkpoint json` nullable (cursor, revision, seen_count etc.); `target_since`, `oldest_reached_at`, `high_watermark_at`, `last_success_at` timestamps nullable; `last_error_category string(64)` nullable; timestamps. Únicos `(social_account_id, collector)` e `(identity_key, collector)`; índice `(collector, status)`.

---

## 4. TryPost: gravação e regras de merge

- **Snapshot de publicação** (`T:app/Actions/Analytics/WritePublicationDailySnapshot.php`): upsert por `(publication_id, date)` sob lock com repetição em caso de violação de unicidade (`:21-30,37-79`). Leituras do mesmo dia **mesclam campo a campo**; uma métrica `Count`+`lifetime` nunca diminui na mesma data (uma leitura parcial não derruba uma mais completa); só substitui quando a nova é medida ou a atual não é (`:128-157`). `provider_metadata` (por exemplo resultado de enquete) é mesclado na publicação sob o mesmo lock (`:74-76,121-126`).
- **Colunas projetadas** (`:163-181`): valores vêm do JSON só quando `availability = available` e numéricos. `exposure_count/exposure_kind` = o primeiro disponível entre **`reach` → `impressions` → `views`** (`:187-202`). `engagement_count` vem da chave `engagements`.
- **Snapshot de conta**: upsert por `(workspace_id, social_account_key, date)`; guarda nome, usuário e avatar da conta no momento (`T:app/Actions/Analytics/WriteAccountDailySnapshot.php:35-66`).
- A descoberta/upsert de publicações (`UpsertAnalyticsPublication`, 444 linhas) faz a fusão com posts do TryPost, regras de exclusão e reconciliação de ids (ex.: o post do Facebook fica no id do vídeo/foto; `T:.ai/rules/analytics.md:10-12`). **Não li o corpo desse arquivo** (seção 11).

---

## 5. TryPost: fórmulas e agregações

### 5.1 Semântica de período
- Os relatórios usam `QueryLatestPublicationSnapshots`: publicações da janela (`provider_published_at` entre início e fim do período **no fuso do usuário**) unidas ao snapshot de `MAX(date)` de cada uma (`T:app/Actions/Analytics/QueryLatestPublicationSnapshots.php:20-33`). Logo, "reações do período" = soma das reações **atuais** dos posts publicados no período.
- Período anterior = mesma duração imediatamente antes (`T:app/Dto/Analytics/DateRange.php:43-53`). Dia civil de uma publicação = data no fuso do usuário (`:67-71`); seguidores usam data UTC da rede, com `observedThrough` cobrindo a virada do dia UTC (`:17-22,35`).
- Presets: `7d` (hoje−6..hoje), `30d` (hoje−29..hoje), `mtd`, `custom`; padrão `30d` (`T:app/Actions/Analytics/ResolveAnalyticsRangePreset.php:12-14,50-55`). Faixa personalizada é limitada aos limites dos dados (primeira/última data de snapshots ou publicações), padrão = últimos 30 dias até o dado mais recente (`T:app/Actions/Analytics/ResolveAnalyticsDateRange.php:33-53`, `T:app/Actions/Analytics/GetAnalyticsBounds.php:21-42`).
- Buckets de gráfico de posts: ≤14 dias diário, ≤90 semanal, senão mensal (`T:app/Support/Analytics/PeriodBuckets.php:12-19`; semana termina no último dia da preferência `week_starts_on` do usuário, `:33`). Gráfico por canal: diário até 92 dias, senão semanal (`T:app/Actions/Analytics/BuildChannelMetricSeries.php:27,52`).

### 5.2 Taxa de engajamento
- Por post: `round(engagement_count / exposure_count × 100, 2)`; `null` se `engagement_count` nulo ou `exposure_count ≤ 0` (`T:app/Support/Analytics/EngagementRate.php:10-17`). Na ficha do post é exposta como métrica `engagement_rate` com `provider_metric = derived_engagements_per_{reach|impressions|views}` (`T:app/Actions/Analytics/ReadPublicationAnalytics.php:214-232`).
- Agregada (workspace/canal): **soma dos engajamentos ÷ soma da exposição** dos posts que têm ambos e exposição > 0, ×100, 2 casas (`T:app/Actions/Analytics/BuildPublicationAnalyticsReport.php:236-239,266`). É uma média ponderada, não média das taxas.
- Qual "engajamento" e "exposição" cada rede usa (derivado dos coletores acima):

| Rede | Engajamento | Exposição |
|---|---|---|
| Instagram | `total_interactions` se a leitura opcional respondeu, senão likes+comments+shares+saved (`reposts` não entra na soma derivada) | reach |
| Facebook | `total_interactions` (`story_interaction` / `post_video_social_actions`) se existir; senão reactions+comments+shares+clicks | reach (`post_total_media_view_unique`), senão impressions, senão views |
| Threads | likes+replies+reposts+quotes | views |
| TikTok | likes+comments+shares | views |
| YouTube | likes+comments(+shares+saves se Analytics API) | views |
| Pinterest | saves+pin_clicks+outbound_clicks+comments+reactions | impressions |

### 5.3 Demais fórmulas
- Comparação entre períodos: `change = round((atual − anterior) / anterior × 100, 2)`; `null` se algum é nulo ou anterior = 0 (`T:app/Support/Analytics/MetricComparison.php:9-18`). Para seguidores a "mudança" é a diferença absoluta (`T:app/Actions/Analytics/BuildWorkspaceAnalyticsReport.php:99-107`); net followers também usa `MetricComparison` (`:108`).
- Totais por canal (`T:app/Actions/Analytics/BuildPublicationAnalyticsReport.php:206-279`): soma de `reactions, comments, views, reach, shares, saves, impressions, clicks (clicks ou link_clicks), reposts, quotes, follows`; um total só aparece se algum post tinha o valor (senão `null`); `watch_time_minutes = soma_ms / 60000` (2 casas); `average_watch_time_seconds` = média simples (entre posts que têm valor) de `average_watch_time_ms` ÷ 1000.
- Seguidores (`T:app/Actions/Analytics/BuildFollowerAnalyticsReport.php`): total = soma do último valor de cada conta no período, e `null` se alguma conta conectada (criada até o fim do período) não tem leitura (`:149-163`). Ganho líquido ("net") por conta = último valor do período − último valor antes do período (ou o primeiro do período se não há anterior); conta com uma só observação não tem net (`:84-110`). `growth` do card por conta = último − primeiro do período (`:185-186`).
- Taxa de crescimento mensal de seguidores (12 meses incluindo o atual): `(fechamento do mês − fechamento do mês anterior) / fechamento anterior × 100`, 2 casas; `null` sem dado ou base 0 (`T:app/Actions/Analytics/BuildFollowerGrowthRateSeries.php:18,25-52`).
- Série por canal (`BuildChannelMetricSeries`): `posts` conta publicações por bucket; `reach, views, impressions, profile_visits` somam o **valor atual dos posts publicados naquele bucket**; `followers` carrega o último valor conhecido; `net_followers = followers − baseline`; o total do período das métricas de "nível" (`followers`, `net_followers`) é o último bucket, das demais a soma (`T:app/Actions/Analytics/BuildChannelMetricSeries.php:30-37,78-83,190-209,244-256`).
- Top 5 posts por reações e por comentários no período; desempate por data de publicação (mais recente) e id (`T:app/Actions/Analytics/BuildPublicationAnalyticsReport.php:78-79,282-296`).
- Disponibilidade de métricas por canal: uma métrica só é oferecida na UI se algum post tem valor (coluna não nula); `engagement_rate` se algum post tem engajamento e exposição>0; `clicks, reposts, quotes, follows_gained, profile_visits` olham as 200 publicações mais recentes; `follows_gained` só no Instagram (`reportsPublicationFollows`); `net_followers` exige ≥2 snapshots de seguidores (`T:app/Actions/Analytics/ListAvailableChannelMetrics.php:15-40,73-101,135-144`, `T:app/Enums/SocialAccount/Platform.php:58-64`).
- Ranking de posts do canal: ordena pela métrica escolhida (nulos por último), depois publicação mais recente e id; limita a **50 melhores posts** e páginas de 10 na tela (`T:app/Actions/Analytics/ListChannelPublicationPerformance.php:24-27,44-81`; ordenações permitidas: `reactions, comments, engagement_rate, views, impressions, shares, saves, reach` em `T:app/Support/Analytics/ChannelMetrics.php:16-25`; a de engajamento é `engagement_count*1.0 / NULLIF(exposure_count,0)`).
- Mapeamento de rótulos de interface: nas redes X, Threads, Mastodon e Bluesky a coluna `shares` é rotulada "reposts" (`T:resources/js/lib/publicationMetrics.ts:6-22`).

---

## 6. TryPost: telas

### 6.1 Insights do workspace (`/insights`)
Controller `T:app/Http/Controllers/App/InsightsController.php:29-69`; rota `T:routes/app.php:239`. Página `T:resources/js/pages/insights/Index.vue`. Componentes na ordem: status de sincronização e menu de exportar (`:182-186`), presets de período (`:200`), filtro de canais (`:213`) e de labels (`:221`), cobertura de importação (`:233`), cartões de resumo (`:248`), Top posts (`:253`), tabela de performance por canal (`:258`), gráfico de seguidores (`:264`), gráfico de posts (`:272`), atividade de postagem (heatmap de 365 dias, carregamento adiado) (`:280`).
- Cartões padrão: Posts, Seguidores totais, Reações, Comentários, Taxa de engajamento (`T:resources/js/components/analytics/workspace/SummaryCards.vue:41-72`). Quando um único canal está selecionado, os cartões passam a ser as métricas disponíveis daquele canal (`:87-98`; `T:app/Http/Controllers/App/InsightsController.php:49`).
- Performance por canal: métricas `posts, reactions, comments, engagement_rate, reposts, impressions, clicks, views, shares, saves, follows_gained, reach, watch_time_minutes, average_watch_time_seconds`, cada uma com valor, anterior e variação (`T:app/Actions/Analytics/BuildPublicationAnalyticsReport.php:27-30,342-368`).
- Atualização automática: enquanto o backfill está `pending/running`, a página reconsulta `report` a cada 5 s; ocioso, a cada 15 s por 2 min (`T:resources/js/composables/useAnalyticsCoveragePoll.ts:6,25-38,56`).
- Popover "Como os Insights se atualizam": "posts novos são lidos diariamente", "métricas de post atualizam por até 30 dias após a publicação", "seguidores são salvos 1 vez ao dia" (`T:lang/en/analytics.php:396-403`, valor 30 de `T:app/Support/Analytics/SyncCadence.php:73-78`). Nota: o texto diz "diariamente" mas a descoberta roda a cada 3 h por padrão (seção 9).

### 6.2 Insights por canal (`/channels/{account}/insights`)
`T:app/Http/Controllers/App/ChannelController.php:162-251`; rota `T:routes/app.php:229`; página `T:resources/js/pages/channels/Insights.vue`. Redes sem analytics (Telegram incluso) renderizam um estado vazio "não suportado" (`ChannelController.php:177-185`, `Insights.vue:252-253`). Para as redes suportadas: filtros de período (7d/30d/mtd/custom), `period` (atual/anterior), labels e **tipos de conteúdo da rede** (`T:app/Http/Requests/App/Channel/ChannelInsightsRequest.php:30-47`, `T:app/Dto/Analytics/PublicationFilter.php:25-83`), aviso de permissão faltando para `followers`, `post_insights`, `post_history` com link de reconexão (`Insights.vue:39-44,246-250`, `T:resources/js/components/channels/ChannelInsightsPermissionNotice.vue`), cartões de resumo, tabela de posts rankeada (colunas escolhíveis, guardadas no `localStorage` por plataforma, `T:resources/js/components/analytics/channel/ChannelPublicationTable.vue:85`), gráfico de métricas do canal com presets "Content impact" (posts+seguidores), "Audience growth" (seguidores+net), "Visibility" (visitas ao perfil+seguidores), "Follower growth rate" (`T:resources/js/lib/channelMetrics.ts:82-135`), e atividade de postagem. `metricSeries` e `postingActivity` são `Inertia::defer` (`ChannelController.php:234,244`).

### 6.3 Faixa de métricas no post (`PostMetricsBand`)
Mostra as métricas "de cabeçalho" do post publicado, em ordem fixa por rede e tipo, e a hora da última atualização (`collected_at`); sem snapshot, "aguardando métricas" (`T:resources/js/components/publish/PostMetricsBand.vue:41-43,181-183`). Um valor só é exibido se `availability = available` e não nulo (`T:resources/js/lib/publicationMetrics.ts:36-39`). Ordem por rede (`:83-161`):
- Facebook (só para feed; story/vídeo/reel usam o conjunto por tipo): reactions, comments, engagement_rate, impressions, shares, clicks.
- Threads: reactions, comments, engagement_rate, views, quotes, shares.
- Pinterest: saves, comments, engagement_rate, impressions, reactions, video_views, pin_clicks, outbound_clicks.
- TikTok: reactions, comments, engagement_rate, views, shares, reach, watch_time_milliseconds, average_watch_time_milliseconds.
- YouTube: reactions, comments, engagement_rate, views, shares, saves, watch_time_milliseconds, average_watch_time_milliseconds, engaged_views, average_percentage_viewed, subscribers_gained.
- Instagram (sem entrada própria: usa o conjunto por tipo `:41-77`): story = views, reach, replies, engagement_rate, reactions; vídeo/reel/short = reactions, comments, engagement_rate, views, shares, saves, watch_time, average_watch_time, reach; demais = reactions, comments, engagement_rate, views, shares, saves, follows, reach.
Formatação: percentuais com `formatPercent`; milissegundos como minutos (watch time) ou segundos (média) (`:24-34`).

Observação de consistência: a lista do TikTok inclui `reach`, `watch_time_*`, mas o coletor de TikTok nunca produz essas chaves (seção 2.4); logo elas nunca aparecem (filtro `isVisible`).

---

## 7. TryPost: exportações e API

- **Exportação**: formatos `csv` (`text/csv; charset=UTF-8`) e `md` (`text/markdown; charset=UTF-8`) (`T:app/Enums/Analytics/ExportFormat.php:9-26`). Rotas `GET insights/download/{format}` e `GET channels/{account}/insights/download/{format}` (`T:routes/app.php:230-232,240-242`). Nome do arquivo `trypost-insights-{AAAA-MM-DD no fuso do usuário}.{csv|md}` (`T:app/Http/Controllers/App/InsightsController.php:90`, `ChannelController.php:274`). A resposta é um stream (`streamDownload`).
- Conteúdo (`T:app/Actions/Analytics/BuildInsightsExport.php:36-64`): título, metadados (período, comparado com, gerado em), e quatro seções: **Resumo** (métrica, valor, período anterior, variação; só métricas com dado, exceto as padrão `posts, followers, reactions, comments, engagement_rate`, `:23,70-97`), **Performance** por canal (14 métricas, `:103-118`), **Seguidores** (valor, crescimento, `:124-140`), **Posts** (publicado em, canal, rede, tipo, texto, link, `reactions, comments, engagement_rate, reposts, impressions, clicks, views, shares, saves, reach`, em ordem cronológica decrescente, via cursor, `:25-27,147-179`).
- CSV: BOM UTF-8, `fputcsv` sem escape, e neutraliza fórmulas (prefixa `'` em células de texto que começam com `= + - @ \t \r`) (`T:app/Support/Analytics/InsightsExportWriter.php:32,56,62-67`). Markdown: tabelas com `|` escapado e `—` para nulos (`:73-101`).
- **Diferença entre exports**: o export do workspace calcula o relatório com o filtro de labels mas **não repassa o filtro à seção de Posts** (`T:app/Http/Controllers/App/InsightsController.php:88-89`), enquanto o export do canal repassa o filtro (`T:app/Http/Controllers/App/ChannelController.php:273`). Não confirmei se isso é intencional.
- **API REST** (`auth:api`, `workspace.token`, `throttle:api`): `GET /analytics` (relatório do workspace; parâmetros `range`, `start`, `end`, `labels`, `untagged`, `channels`), `GET /analytics/publications/{publication}`, `GET /channels/{account}/insights`, `GET /channels/{account}/insights/publications` (`T:routes/api.php:36-42,121-126`, `T:app/Http/Controllers/Api/AnalyticsController.php:18-46`). Validação do relatório: `range ∈ {7d,30d,mtd,custom}`; `start/end` `Y-m-d` obrigatórios no `custom`; `labels.*` uuid (`T:app/Http/Requests/AnalyticsReportRequest.php:22-35`). Existem também ferramentas MCP de analytics (`app/Mcp/Tools/Analytics/*`, `GetPostMetricsTool`), **não lidas**.

---

## 8. OpenReply: estatísticas próprias (somente Instagram)

Instagram, via dois provedores de conexão: `META` (Graph API direta) e `ZERNIO` (API de terceiros) (`O:lib/instagram/read-analytics.ts:12,50`).

### 8.1 Tabelas relevantes (Prisma)
- **`DmLog`** (`O:prisma/schema.prisma:243-279`): `id`, `workspaceId`, `automationId`, `instagramAccountId`, `commenterId`, `commenterName?`, `commentText`, `commentId`, `matchedKeyword?`, `status DmStatus default PENDING`, `attempts`, `dmSentAt?`, `errorMessage?`, `dmDeliveryUnconfirmed`, `publicReplyDeliveryUnconfirmed`, `publicReplySentAt?`, `publicReplyError?`, `createdAt`, `updatedAt`. Único `(automationId, commentId)`; índices em workspace, automation, instagramAccount, status. Colunas de entrega não confirmada: `O:prisma/migrations/20260908165200_unconfirmed_delivery/migration.sql:1`.
- **`DmStatus`** (`O:prisma/schema.prisma:391-399`): `PENDING, SENT, FAILED, SKIPPED_DEDUP, SKIPPED_RATE_LIMIT, SKIPPED_PLAN_LIMIT, SKIPPED_NO_MATCH`. Origem de cada status no worker: `SKIPPED_RATE_LIMIT` quando o limitador nega (`O:lib/queue/dm-worker.ts:335-343`), `SKIPPED_DEDUP` quando outra campanha já mandou a única resposta privada permitida pelo comentário (`:627-648`), `SKIPPED_PLAN_LIMIT` ao estourar o limite mensal de DMs (`:651-664`), `SENT` + `dmSentAt` ao entregar (`:850-857`), `FAILED` nos erros (`:502-507` e outros). **`SKIPPED_NO_MATCH` existe no enum, no badge e no diagnóstico, mas nenhum caminho de código o grava** (busca em seção 10).
- **`TrackedLink`** (`O:prisma/schema.prisma:294-315`, migração `O:prisma/migrations/20260524131500_tracked_links_analytics/migration.sql:2-13`): `id`, `workspaceId`, `automationId`, `slug` único, `label?`, `destinationUrl`, `position int default 0` (ordem dos botões; `O:prisma/migrations/20260917160000_tracked_link_position/migration.sql:14`), `createdAt`, `updatedAt`. Ordenação sempre `position, createdAt, id` (`O:lib/tracking/link-order.ts:12-16`).
- **`LinkClick`** (`O:prisma/schema.prisma:317-342`; migrações `…/20260524131500…:16-28`, `…/20261001120000_link_click_recipient/migration.sql:6`): `id`, `workspaceId`, `automationId`, `instagramAccountId`, `trackedLinkId`, `ipHash?`, `recipientHash?`, `userAgent?`, `referrer?`, `createdAt`; índices por workspace, automation, account, link, `createdAt` e `(workspaceId, createdAt)`.
- **`FollowerSnapshot`** (`O:prisma/schema.prisma:174-189`; `O:prisma/migrations/20260729180000_add_follower_snapshots/migration.sql:2-17`): `id`, `instagramAccountId`, `date DATE` (meia-noite UTC), `followersCount int`, `backfilled bool default false`, `createdAt`; único `(instagramAccountId, date)`.
- **`Automation`** (`O:prisma/schema.prisma:191-240`): colunas de relatório `reportShareSlug? único` e `reportShareEnabled default true` (`O:prisma/migrations/20260524142500_shareable_reports/migration.sql:2-6`).

### 8.2 Cliques em links rastreados
- Rota pública `GET /r/{slug}`: busca o `TrackedLink`; slug inexistente → 302 para `/`; senão grava `LinkClick` (ip com hash, `recipientHash` do parâmetro `?r=`, `user-agent`, `referer`) e responde 302 para o destino (`O:app/r/[slug]/route.ts:13-50`).
- `hashClickIp`: SHA-256 de `NEXTAUTH_SECRET:ip` (salt fixo `campaigncue-click-salt` se faltar); IP vem de `x-forwarded-for` (1º valor), `x-real-ip` ou `cf-connecting-ip` (`O:lib/tracking/server.ts:7-12,33-44`).
- `hashRecipientId`: HMAC-SHA256 do id do destinatário (IGSID), base64url, 22 caracteres; `parseRecipientToken` só aceita `^[A-Za-z0-9_-]{22}$` (`:19-31`). O link enviado na DM recebe `?r=<token>` (`O:lib/tracking/message.ts:54-67`; usado em `O:lib/queue/dm-worker.ts:258,788,815,834`). Slug: 7 bytes base64url (`O:lib/tracking/server.ts:3-5`).
- **Clique único**: chave do visitante = `automationId:` + (`r:<recipientHash>` | `ip:<ipHash>` | `click:<id>`); contagem = tamanho do conjunto de chaves (`O:lib/tracking/analytics.ts:47-61`); versão agrupada por campanha/link (`:63-78`).
- **CTR** = `min(100, round1(cliques únicos / DMs enviados × 100))`, 0 se enviados ≤ 0 (`:39-45`). O teto de 100 existe porque cliques por IP podem exceder envios.
- Resumo de status: `sent` (`SENT`), `failed` (`FAILED`), `skipped` (qualquer status que começa com `SKIPPED_`) (`:80-91`). Palavras-chave: contagem por `matchedKeyword` não nulo, ordem decrescente e alfabética, top 5 (parametrizável) (`:93-102`).

### 8.3 Dashboard (`GET /api/dashboard/stats`)
`O:app/api/dashboard/stats/route.ts:12-228`. Filtro opcional `instagramAccountId` (`"all"` ou ausente = todas). Valores:
- campanhas totais e ativas; DMs enviados hoje (desde 00:00 do servidor), nos últimos 7 dias (hoje−7), no mês (desde dia 1) e total (todas por `DmLog.status = SENT` e `createdAt`, **não** `dmSentAt`) (`:88-118`);
- pulados e falhos no mês, via `groupBy(status)` (`:119-123,185-190,217-218`);
- cliques únicos no mês e total; CTR do mês = cliques do mês / DMs enviados do mês (`:124-131,182-183,220-222`);
- top palavras-chave (`:132-136,191-196`), 10 últimos logs com nome da campanha e conta (`:137-145`), "contatos" = `commenterId` distintos (`:152-157,207`), série `dailyDMs` dos últimos 7 dias (uma contagem por dia, rótulo `weekday` curto em en-US) (`:160-180`).
- Tela (`O:app/(dashboard)/dashboard/page.tsx`): cartões "Campanhas ativas, DMs enviados, Pulados, Falhos, Cliques, CTR" (`:119-127`), barras "DMs últimos 7 dias" (`:134-136`), "Top palavras-chave" (`:158`), "Atividade recente" (`:176`).
- Limitação: todas as janelas de dia/semana/mês usam o fuso local do processo do servidor (`new Date(now.getFullYear(), …)`, `:23-27`).

### 8.4 Lista de campanhas e página da campanha
`GET /api/automations` devolve por campanha `analytics: {sent, skipped, failed, clicks, topKeywords (3), ctr}` com a mesma lógica, e cria o `reportShareSlug` sob demanda (`O:app/api/automations/route.ts:171-280`). A página da campanha mostra "Sends, Clicks, CTR, Failed" (`O:app/(dashboard)/campaigns/[id]/page.tsx:166-169`).

### 8.5 Logs de DM (`GET /api/logs`, tela `/logs`)
- API: paginação `page` (≥1) e `limit` (1..50, padrão 20), filtros `status` (valor de `DmStatus` válido) e `instagramAccountId`; ordena por `createdAt desc`; devolve `logs` (com `automation{name,keywords}` e `instagramAccount{username}`) e `pagination{page,limit,total,totalPages}` (`O:app/api/logs/route.ts:15-62`).
- Tela: filtros ALL/SENT/FAILED/PENDING/SKIPPED_RATE_LIMIT/SKIPPED_PLAN_LIMIT/SKIPPED_DEDUP (**sem** `SKIPPED_NO_MATCH`), seletor de conta (só com mais de 1), tabela com Commenter, Comment, Campaign, Account, Status, Time; paginação "Showing x–y of total" (`O:app/(dashboard)/logs/page.tsx:33-41,53-72,124-130,141-146,203-238`). Cores/rótulos de status: `O:components/status-badge.tsx:9-17`.
- O diagnóstico de admin lista os 10 últimos `FAILED/SKIPPED_RATE_LIMIT/SKIPPED_PLAN_LIMIT/SKIPPED_NO_MATCH` (`O:app/api/admin/diagnostics/route.ts:42-52`) (rota não lida em detalhe).

### 8.6 Relatório compartilhável (`/reports/{shareSlug}`)
- Dados: `getCampaignReportBySlug` exige `reportShareSlug` igual e `reportShareEnabled = true` (`O:lib/reports/data.ts:34-38`). Slug: 9 bytes base64url (`O:lib/reports/share.ts:3-5`). URL = `NEXTAUTH_URL/reports/{slug}` (`:7-15`). Nunca tem marca (self-hosted) (`:17-20`).
- Métricas: `sent`, `skipped`, `failed` (por status do `DmLog` da campanha), `clicks` únicos, `ctr`, `latestSentAt` (último `SENT`, por `dmSentAt` ou `createdAt`) (`O:lib/reports/data.ts:75-124,171-178`). Top palavras-chave (5) (`:118-123`), links rastreados com host de destino sem `www.` e cliques únicos por link (`:125,181-185`, host em `:14-20`).
- Série dos últimos 7 dias: por dia, `sent` = `DmLog` `SENT` com `createdAt` no dia e `clicks` = cliques únicos do dia (um visitante conta em cada dia em que clicou) (`:126-151`). Dia = fuso do servidor (`:22-31`).
- Tela: público, `robots: noindex, nofollow`; cartões "DMs sent, Skipped, Failed, Clicks, CTR (Clicks divided by sent replies)", gráfico "Last 7 Days", "Top Keywords", "Tracked Links", "Campaign Setup" (palavras-chave, criada em, post de origem) (`O:app/reports/[shareSlug]/page.tsx:53,129-151,160-167,209,233,259-298`).
- **Não existe exportação (CSV/PDF) de relatórios ou logs no OpenReply**: o único CSV do repositório é um *parser de importação* de campanhas (`O:lib/utils/csv.ts`, `O:__tests__/csv.test.ts:1-3`, usado em `O:app/(dashboard)/campaigns/import/page.tsx`).

### 8.7 Visão geral do Instagram (`GET /api/instagram/overview`, tela `/overview`)
Coleta no Instagram (`O:app/api/instagram/overview/route.ts`):
- Posts: `GET {graph}/{ig_user_id}/media?fields=id,caption,media_type,media_product_type,media_url,thumbnail_url,timestamp,permalink,like_count,comments_count&limit=<min(100,max)>`, seguindo `paging.next` até `max` itens (`O:lib/meta/client.ts:763-767,792-818`). `count` aceita 25/50/100/`all`; padrão 50; teto de segurança `MAX_POSTS = 500` (`overview/route.ts:23,126-140`; opções na tela `O:app/(dashboard)/overview/page.tsx:30-35`).
- Insights por mídia: `GET {graph}/{media_id}/insights?metric=…`, 8 em paralelo (`INSIGHTS_CONCURRENCY = 8`) (`overview/route.ts:26,152-172`; implementação `O:lib/meta/client.ts:829-851`). Métricas pedidas: vídeo/reel `views, reach, saved, shares, total_interactions`; demais `reach, saved, shares, total_interactions` (`overview/route.ts:94-96,156-158`). `likes` e `comments` vêm dos campos básicos da mídia (`like_count`, `comments_count`) e **não consomem insight**.
- Escopo exigido: `instagram_business_manage_insights`; sem ele o Graph devolve erro de permissão e a tela mostra aviso "reconecte" (`O:lib/meta/client.ts:821-828`, escopos pedidos no login em `O:lib/meta/oauth.ts:115-116`; aviso na tela `overview/page.tsx:165-174`). Contas conectadas por "Unified login" usam `graph.facebook.com`; as do Instagram Login usam `graph.instagram.com` (`O:lib/meta/client.ts:20-31`).
- Totais (`overview/route.ts:194-217`): soma de views, reach, likes, comments, saved, shares e `interactions = likes + comments + saved + shares` (valores ausentes contam 0). **Não há taxa de engajamento**: o código não calcula nenhuma razão sobre esses totais.
- Tela: cartões Views, Reach, Likes, Comments, Saved, Shares, gráfico "Followers over time" (com alternância gráfico/tabela) e tabela de posts com 8 colunas (`overview/page.tsx:181-186,190,204-211`; `O:components/follower-chart.tsx`). Limitações do provedor Zernio: só os 25 posts mais recentes e insights/seguidores dependem do add-on Analytics (`overview/route.ts:141-143,248-253`).
- Erros: `handleResponse` classifica códigos Graph: 190 `TokenExpired`; 368, 4, 17, 613, 80002 `RateLimit`; 10, 100, 200 `Permission`; outros `MetaApiError` (`O:lib/meta/client.ts:150-190`). Na visão geral, qualquer falha por mídia só torna aquela métrica `null`; `PermissionError` marca `insightsAvailable = false` (`overview/route.ts:165-171,256`). Nenhum retry nem limitador próprio nessa rota; o limitador Redis do OpenReply (750 respostas privadas/hora/conta) é do envio de DM, não de analytics (`O:lib/utils/rate-limiter.ts:1-20`).
- Via Zernio: insights por post `GET /analytics?postId=…&accountId=…&platform=instagram`, só aceita se `analytics.lastUpdated` existe; mapeia `views, reach, likes, comments, saved←saves, shares` (`O:lib/instagram/read-analytics.ts:52-83`); cliente Zernio com timeout de 30 s, 429 → `RateLimitError`, 401 → `TokenExpiredError` (`O:lib/zernio/client.ts:43-63`).

### 8.8 Seguidores: snapshot diário e backfill
- Rota cron `GET /api/cron/snapshot-followers`, autenticada por `Authorization: Bearer ${CRON_SECRET || NEXTAUTH_SECRET}` (`O:app/api/cron/snapshot-followers/route.ts:17-26`). Percorre contas `META` com token e `ZERNIO` com `zernioAccountId` (`:28-45`); para `META`: `getUserInfo` → `followers_count` (campos `id,user_id,username,name,profile_picture_url,followers_count` no Instagram Login, `…followers_count` sem `user_id` no unified; `O:lib/meta/client.ts:741-760`) e grava o snapshot do dia (upsert por `(account, dia UTC)`, sobrescreve estimativa `backfilled`) (`O:lib/reports/follower-history.ts:37-49`); na primeira vez (≤1 snapshot) tenta reconstruir até 30 dias (`snapshot-followers/route.ts:83-94`). Falhas por conta registram `OperationalEvent` `SYSTEM/WARNING` "Follower snapshot failed" (`:95-108`); resposta `{accounts, recorded, backfilled, failures[]}` (`:112-120`).
- **Agendamento**: na Vercel, `vercel.json` roda `snapshot-followers` às 07:00 UTC (`O:vercel.json:12-15`); no self-host, `scripts/cron.sh` o roda às 05 h UTC (mesma execução de `refresh-tokens`) uma vez por dia, checando a cada 30 s (`O:scripts/cron.sh:62-68,70-71`). O cabeçalho do script avisa que sem este agendador as rotas nunca rodam (`:3-10`). O comentário da rota diz que um dia perdido não pode ser recuperado além da janela de insights do Instagram (`snapshot-followers/route.ts:10-16`).
- Backfill de 30 dias (Instagram Login/Unified): `GET {graph}/{ig_user_id}/insights?metric=follower_count&period=day&since&until` com janela máxima de 30 dias (`FOLLOWER_INSIGHT_MAX_DAYS = 30`); devolve **deltas diários**, que são convertidos em totais caminhando para trás a partir do total atual (`total[d−1] = total[d] − delta[d]`), parando se o acumulado ficar negativo (`O:lib/meta/client.ts:862-920`, `O:lib/reports/follower-history.ts:63-79`). O código avisa que a métrica não existe para contas com menos de 100 seguidores e para alguns tipos de conta; nesse caso devolve `null` e o backfill grava 0 dias (`client.ts:866-875`, `follower-history.ts:107-116`). Linhas reconstruídas ficam `backfilled = true` e nunca sobrescrevem linhas observadas (`follower-history.ts:124-135`).
- Zernio: `GET /analytics/instagram/follower-history?accountId&metrics=follower_count&metricType=time_series&since=<−90 dias>&until=<hoje>` (`O:lib/instagram/read-analytics.ts:98-124`); a rota avisa "add-on Analytics necessário" quando nada é gravado (`snapshot-followers/route.ts:62-67`).
- Leitura: últimos `days = 90` dias em ordem ascendente com `delta` = diferença para o ponto anterior (primeiro = `null`) (`follower-history.ts:161-179`). A visão geral chama `ensureFollowerHistory` a cada abertura (grava o snapshot do dia e faz backfill se for a primeira vez) (`overview/route.ts:228-235`, `follower-history.ts:186-218`).

---

## 9. Inconsistências e surpresas encontradas (úteis para o port)

1. **Telegram sem métricas**: só reações via webhook, gravadas em `posts.meta.reactions` e não exibidas em nenhuma tela de analytics lida.
2. Texto da interface diz "posts novos são lidos diariamente" (`T:lang/en/analytics.php:399`), mas o agendamento padrão é a cada 3 h (`T:config/trypost.php:321`).
3. A janela de métricas é de 30 dias **por publicação**; depois disso o último snapshot fica congelado e é o que os relatórios mostram. Nada atualiza posts com mais de 30 dias (exceto baseline de um post sem snapshot).
4. Instagram: `reposts` é coletado mas não entra no engajamento derivado (a lista derivada não o contém, `T:app/Services/Analytics/Collectors/Metrics/AbstractPublicationMetricsCollector.php:291-296`); só entra via `total_interactions`.
5. O docblock do coletor do Facebook diz que o connect "não pede" `pages_read_user_content` (`T:.../FacebookPublicationMetricsCollector.php:20-24`), mas o padrão de `FACEBOOK_SCOPES` o inclui (`T:config/trypost.php:619`).
6. A lista de métricas do TikTok na faixa do post inclui `reach` e tempo de exibição, que o coletor não produz (seção 6.3).
7. YouTube Shorts não são distinguidos na descoberta (tipo `video`, `short_classification: unknown`), só quando o post foi criado no TryPost.
8. Pinterest mistura bases temporais: impressões/saves/cliques em janela móvel de 90 dias, comentários/reações lifetime. A regra "contador lifetime nunca diminui" não protege as métricas de 90 dias (`T:app/Actions/Analytics/WritePublicationDailySnapshot.php:145-149`).
9. Export do workspace ignora o filtro de labels na seção Posts (seção 7).
10. OpenReply: `SKIPPED_NO_MATCH` nunca é gravado; as métricas por dia usam o fuso do servidor; "enviados" é contado por `createdAt` do log, não por `dmSentAt`; o CTR é limitado a 100%.

---

## 10. Afirmações negativas e como foram verificadas

| Afirmação | Verificação |
|---|---|
| TryPost não coleta analytics de Telegram | Leitura de `Platform::isIncludedInAnalytics` (`:49-56`) e das três fábricas de coletores (`default => throw unsupported`); `grep -rniE telegram` em `app/Services/Analytics app/Actions/Analytics app/Jobs/Analytics app/Support/Analytics app/Console/Commands/Analytics resources/js/components/analytics resources/js/pages/insights resources/js/pages/channels/Insights.vue resources/js/lib/publicationMetrics.ts resources/js/lib/channelMetrics.ts` só achou a menção em `BuildPostingStreak.php:23`. |
| Reações do Telegram não são lidas por telas/API de analytics | `grep -rnE "meta\.reactions|'reactions'|reactions" app resources/js lang/en` sem `reactions_count`, `Analytics/`, `StoreTelegramReactions`, `TelegramWebhook`, `Collectors`: só apareceram `PostNote*` (reações a notas), `PostMeta`, `PostPlatformMetaRules` (chave de sistema). |
| A descoberta do Facebook nunca produz `story` | Leitura completa de `FacebookPublicationCollector::contentType` (`:89-104`). |
| OpenReply não tem TikTok/YouTube/Pinterest/Telegram | `grep -rliE "tiktok|youtube|pinterest|telegram" lib app worker prisma/schema.prisma components` (excluindo `app/generated`): só `app/page.tsx` (FAQ "No. OpenReply is built for Instagram only", `:70-71`). Menções a "facebook" são hosts do Graph e `FACEBOOK_APP_SECRET`. |
| OpenReply não exporta métricas/relatórios | `grep -rniE "csv|\.xlsx|download" app lib worker` (ts/tsx, sem `generated`): só a página `brand` (downloads de logotipos) e o parser de CSV de importação (`lib/utils/csv.ts`). |
| `SKIPPED_NO_MATCH` nunca é gravado | `grep -rn SKIPPED_NO_MATCH app lib worker components prisma/schema.prisma` (sem `generated`): ocorrências só em enum, `status-badge.tsx:16` e `admin/diagnostics/route.ts:50`; nenhuma escrita no worker. |
| OpenReply não calcula taxa de engajamento | Leitura integral de `overview/route.ts` (totais `:194-217`) e de `lib/tracking/analytics.ts` (só CTR e contagens). |
| Não há cobrança/limite de analytics por plano no OpenReply | Não verificado (fora do que li). |

---

## 11. O que NÃO li (limites deste inventário)

TryPost:
- `app/Actions/Analytics/UpsertAnalyticsPublication.php` (444 linhas; fusão/reconciliação), `MoveAnalyticsIdentity`, `ResolveAnalyticsChannelFilter`, `BuildPostingStreak` (só o docblock), `RankPostingStreaks`, `ShowPostingStreak`, `AnalyticsJobLog`.
- `AdvanceAnalyticsSyncState` (543 linhas): li só os trechos de corte/estado final (`:196-232,473-488`); não li reinício, pausa, reconexão e tratamento específico de X/Mastodon.
- `NetworkLimitReset` (como os cabeçalhos de limite viram `retryAt`), `ImportExternalPosts`/`ImportExternalPostMedia`, `AssignTikTokVideoId`, `ConnectionVerifier::refreshToken`, `needsProactiveTokenRefresh`.
- Resources/controllers de API de canal (`ChannelInsightsController`, `ChannelInsightsResource`, `PostMetricsResource`), ferramentas MCP de analytics, `ChannelController` além de `:162-281`.
- Componentes Vue de detalhe (`PerformanceTable`, `TopPosts`, `ChannelMetricsChart/Card/Tooltip`, `PostsChart`, `FollowersChart`, `PostingActivity*`, `ImportCoverage`, `InsightsSyncStatus`, `ShareChart*`), a maior parte de `lib/channelMetrics.ts` (li só `:1-330`), `lib/insightsShare.ts`, `types/analytics.ts`, arquivos de idioma diferentes de `en`.
- Testes (`tests/Feature/Analytics/*`, `tests/Browser/*`), factories e a lógica de assinatura/trial além de `hasAppAccess`.
- Não rodei nada nem consultei as APIs reais; os nomes de endpoints e métricas são os que o código chama, não validei contra a documentação atual das redes.
- Autorização das rotas (`authorize('view', workspace)` apenas citada), middlewares de assinatura nas rotas Inertia.

OpenReply:
- `lib/queue/dm-worker.ts` além dos trechos citados (fluxo completo de envio, follow gate, follow-up), `process-webhook.ts`, `comment-delivery.ts`, `comment-reconciler`, handlers de webhook Meta/Zernio.
- `app/api/mcp/route.ts` e `app/api/v1/campaigns/route.ts` (podem expor estatísticas; não verificados), `app/api/admin/diagnostics/route.ts` (só o trecho `:36-70`), `lib/ops/worker-health.ts`, `lib/usage*` (limite mensal de DMs, `dmsSentThisPeriod`), `app/(dashboard)/diagnostics`, `inbox`, `integrations`, `settings`.
- `app/api/cron/refresh-tokens` e `attach-next-reel` (só citados pelo agendador), `lib/instagram/context.ts`, `lib/instagram/provider.ts`, `lib/zernio/*` além de `client.ts:28-68`.
- Testes (`__tests__/reports.test.ts`, `tracking.test.ts`, `follower-history.test.ts` etc.) e arquivos de i18n.
- Interpretação do arquivo `.env`/variáveis: nenhum `.env` foi lido; só nomes de variáveis citados no código.
