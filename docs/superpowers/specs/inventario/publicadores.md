# Especificação funcional: publicadores do TryPost (7 plataformas)

Plataformas cobertas: Instagram, Facebook, Threads, TikTok, YouTube, Pinterest, Telegram.
Fonte: repositório Laravel `/Users/augustoc/Desenvolvimento/versaware/trypost` (somente leitura).
Destino: reimplementação em TypeScript a partir deste texto, sem copiar código.

## 0. Convenções

Toda afirmação cita `sigla linha` ou `sigla linha-linha`. Siglas (caminhos relativos a `app/`, salvo `CFG`):

| Sigla | Arquivo |
|---|---|
| IG | Services/Social/InstagramPublisher.php |
| FB | Services/Social/FacebookPublisher.php |
| TH | Services/Social/ThreadsPublisher.php |
| TT | Services/Social/TikTokPublisher.php |
| TTC | Services/Social/TikTokCreatorInfo.php |
| YT | Services/Social/YouTubePublisher.php |
| PI | Services/Social/PinterestPublisher.php |
| TG | Services/Social/Telegram/TelegramPublisher.php |
| TGA | Services/Social/Telegram/TelegramApi.php |
| TGM | Services/Social/Telegram/TelegramMediaType.php |
| TGC | Services/Social/Telegram/TelegramConnectCode.php |
| HTTP | Services/Social/Concerns/HasSocialHttpClient.php |
| IMG | Services/Social/Concerns/HostsProcessedImages.php |
| PTH | Services/Social/Concerns/PublishesThreads.php |
| CS | Services/Social/ContentSanitizer.php |
| GE | Services/Social/Meta/GraphError.php |
| MO | Services/Media/MediaOptimizer.php |
| JOB | Jobs/PublishToSocialPlatform.php |
| SYC | Jobs/SetYouTubeCover.php |
| AYC | Jobs/ApplyYouTubeCover.php |
| SFC | Jobs/SetFacebookReelCover.php |
| AFC | Jobs/ApplyFacebookReelCover.php |
| RTV | Jobs/ResolveTikTokVideoId.php |
| CT | Enums/PostPlatform/ContentType.php |
| PLT | Enums/SocialAccount/Platform.php |
| GF | Enums/SocialAccount/GatedFeature.php |
| CFG | /Users/augustoc/Desenvolvimento/versaware/trypost/config/trypost.php |
| POST | Models/Post.php |
| SA | Models/SocialAccount.php |
| MI | Dto/MediaItem.php |
| PCV | Support/Social/PublishContentValidator.php |
| PCK | Support/Social/PublishCheckpoint.php |
| TP | Support/Social/ThreadProgress.php |
| LRP | Support/Social/LimitRetryPolicy.php |
| NLR | Support/Social/NetworkLimitReset.php |
| CR | Support/Social/CoverRetry.php |
| FC | Support/Social/FacebookCover.php |
| YC | Support/Social/YouTubeCover.php |
| TPD | Support/Social/TikTokPhotoDerivativeCleaner.php |
| PBF | Support/Social/PinterestBoardFailure.php |
| TR | Support/ThreadReplies.php |
| PMR | Support/PostPlatformMetaRules.php |
| YM | Support/YouTubeMetadata.php |
| YD | Support/YouTubeDescription.php |
| CP | Support/ChannelPermissions.php |
| Poll | Support/Social/Poll.php |
| TPoll | Support/Social/ThreadsPoll.php |
| EC | Exceptions/Social/ErrorCategory.php |
| SPE | Exceptions/Social/SocialPublishException.php |
| PUE | Exceptions/PlatformUnavailableException.php |
| IGE, FBE, THE, TTE, YTE, PIE, TGE | Exceptions/Social/{Instagram,Facebook,Threads,TikTok,YouTube,Pinterest,Telegram}PublishException.php |
| TME | Exceptions/Social/ThreadsMediaContainerNotFoundException.php |
| CLE | Exceptions/Social/ContentLimitException.php |
| MPE | Exceptions/Social/MissingPermissionException.php |

Observação de vocabulário: "publicador" é a classe que recebe um `Post` (um alvo por plataforma/conta) e devolve `{id, url}`. "Job" é `PublishToSocialPlatform`, que chama o publicador e trata os resultados.

---

## 1. Esqueleto comum (aplica-se às 7 plataformas)

### 1.1 Ciclo do job que executa o publicador

- Uma fila por plataforma: `social-<valor da plataforma>` [PLT 441-444; JOB 75].
- Parâmetros: 20 tentativas, 1 exceção máxima, timeout de 900 s, unicidade por 960 s [JOB 57-64]. Id único = `<postId>:<uniqueAttempt>` [JOB 78-81].
- Exclusão mútua por post: chave `social-publish:<postId>`, libera após 60 s, expira após timeout+60 [JOB 89-91].
- Saídas antecipadas no início: publicação já fechada ou aguardando retry de limite (status Retrying com `retry_at` no futuro) [JOB 99; POST 580-583]; conta desconectada falha com mensagem [JOB 103-107]; conta com token expirado falha com categoria `token_expired` [JOB 109-116].
- Escopos faltantes para a feature `publish` falham sem chamar a rede (categoria `permission`, guarda `missing_scopes`) [JOB 118-120, 250-272].
- Revalidação de mídia contra o tipo de conteúdo antes de publicar, a menos que o alvo tenha `scheduled_before_media_checks` ou exista checkpoint de Instagram (`instagram_workflow`) ou TikTok (`tiktok_publish_id`) [JOB 122-124, 283-314].
- Marca `Publishing` e transmite status [JOB 126-127].
- Loop de até 2 tentativas: a segunda só existe para repetir após refresh de token [JOB 129-161]. Em `TokenExpiredException` na 1a tentativa roda `ConnectionVerifier::verify` e repete; se o refresh lança indisponibilidade, reagenda; se lança outra coisa, falha como token expirado [JOB 141-157]. Na 2a tentativa, falha com token expirado e marca a conta como `token_expired` [JOB 159-161, 524-532].
- `SocialPublishException` de limite (`isLimit()`) tenta `waitForLimitRetry`; senão falha [JOB 162-168]. Qualquer outra exceção vira falha categoria `unknown` com mensagem genérica [JOB 169-175, 595-600].
- Se o job morre de vez (`failed()`), marca falha com categoria `job_failed`, exceto se já fechado ou aguardando limite [JOB 627-648].
- Sucesso: `markPublicationPublished` grava id, url, `published_at`, zera `error_message` e `error_context` e atualiza `last_used_at` da conta [JOB 136, 215; POST 585-600]. Falha: `markPublicationFailed` zera `platform_post_id` e `platform_url` [POST 665-675].
- Pós-sucesso: agenda `ResolveTikTokVideoId` (TikTok), `SetYouTubeCover` (YouTube com capa), `SetFacebookReelCover` (Reel do Facebook com capa), cada um com atraso de 60 s [JOB 226-242; RTV 30; SYC 32; SFC 32].

### 1.2 Validação antes de qualquer requisição (todos os publicadores chamam)

`PublishContentValidator::validate` [PCV 25-41]:
1. Descobre o tipo de conteúdo (`ContentType::forPost`) [PCV 29; CT 1000-1003].
2. Se uma feature bloqueia o post e essa feature "segura a publicação", lança `MissingPermissionException` (categoria `permission`, código `missing_permission`) [PCV 30-37; MPE 21-25; GF 32-39]. A capa de Reel do Facebook não segura a publicação [GF 35].
3. Respostas encadeadas (thread replies): violação vira `ContentLimitException` (categoria `content_policy`, código `content_too_long`) [PCV 43-56; CLE 20-25]. Cada resposta precisa de texto ou mídia, cabe no limite da conta, e a rede precisa aceitar respostas [TR 249-278, 302-325].
4. Comprimento da legenda: texto "como o leitor vê" + comprimento reservado > limite lança `ContentLimitException` [PCV 59-72]. Stories (Instagram e Facebook) não têm legenda e pulam esta checagem [PCV 61-63; CT 93-96]. Telegram mede o texto após remover tags e decodificar entidades [CS 61-69]. Único comprimento reservado: Mastodon (spoiler_text), fora do escopo [PLT 268-273].

Limite de texto por plataforma [PLT 243-258]: Instagram 2200, Facebook 10000, Threads 500, TikTok 2200, YouTube 5000, Pinterest 800, Telegram 4096. Pode haver override por conta (`SocialAccount::maxContentLength`, não lido) [CT 236-245].

### 1.3 Sanitização do texto

`ContentSanitizer::forPost` devolve null se o post não tem texto; senão `sanitize` [CS 36-39].
- Passo 0: `<` solto que não abre tag vira `&lt;` [CS 44-45, 85-88].
- Padrão (Instagram, Facebook, Threads, TikTok, YouTube, Pinterest): blocos viram quebras de linha (`<p>` sai, `<li>` vira "- ", fechamentos de p/li/div/h1-6/blockquote e `<br>` viram `\n`), remove tags, decodifica entidades, no máximo 2 quebras seguidas, trim [CS 41-48, 147-174].
- Telegram: mesma conversão de blocos, `strong`/`em` viram `b`/`i`, mantém só `b i u s a code pre`, remove `<a>` sem href, escapa `&` solto, no máximo 2 quebras, trim [CS 128-145].

### 1.4 Cliente HTTP comum

Timeout de 120 s; até 3 tentativas com 5 s de intervalo, repetindo **somente** em resposta 429; não lança em 4xx/5xx [HTTP 36-41]. Modo "interativo" (composer): conexão 3 s, timeout 5 s, sem retry [HTTP 22-34]. Corpos de erro são redigidos de tokens antes de logar [HTTP 44-47].

### 1.5 Categorias de erro e o que o job faz com elas

Categorias: `media_format`, `rate_limit`, `permission`, `content_policy`, `server_error`, `unknown`, `platform_unavailable`, `timeout`, `token_expired`, `job_failed`, `refused` [EC 9-19]. "Retomáveis": `platform_unavailable`, `timeout`, `token_expired`, `job_failed`. "Exigem ação do usuário": `media_format`, `rate_limit`, `permission`, `content_policy` [EC 21-35].

Toda `SocialPublishException` carrega: mensagem ao usuário, categoria, código da plataforma, corpo cru, `retryAt` e flag "rejeição de rede" (só marcada quando o código documentado é causado pelo usuário e a categoria exige ação do usuário) [SPE 18-75]. Rejeições de rede e token expirado não são reportadas ao rastreador de erros; todo o resto é [JOB 483-487]. Para 5xx o corpo do provedor nunca é exibido [SPE 94-98].

Dois mecanismos de retry, ambos em `error_context` do post:

**A. Plataforma indisponível (`PlatformUnavailableException`)** [JOB 326-387; PUE 24-33]:
- Política padrão: máx. 6 retentativas, 600 s de intervalo, contador `retry_count` [JOB 67-69, 330-333].
- Política própria (a exceção traz `maxRetries` ou `retryDelaySeconds`): contador `processing_retry_count`, grava `max_retries` e `retry_delay_seconds` [JOB 329-340]. Uma exceção sem política própria usa o contador `retry_count`; contagem herdada de formato antigo é separada [JOB 397-408].
- Excedido o máximo: se a exceção trouxe `failure`, falha com ela; senão falha com "plataforma continuou indisponível" [JOB 344-362].
- Dentro do limite: status `Retrying`, `error_context` recebe o contexto da exceção (é assim que checkpoints de Instagram/TikTok são persistidos), `next_attempt_at`, e o job se reenfileira com atraso, usando `uniqueAttempt = retry_count + processing_retry_count` [JOB 364-386].

**B. Limite de taxa (categoria `rate_limit`)** [JOB 418-460; LRP 15-60]:
- Espera 1 h, depois 2 h, depois 4 h (3 retentativas); se a rede informou um instante de reset posterior ao backoff, usa o reset, limitado a 24 h; esgotadas, o alvo falha [LRP 20-22, 43-60].
- O post fica `Retrying` com `retry_at`; o reagendamento fica com o agendador (`ProcessScheduledPosts`, não lido) [JOB 411-413; POST 561-569]. Compensação de id único `UNIQUE_ATTEMPT_OFFSET = 1000` [LRP 30].
- Ao esperar, descarta `tiktok_publish_id`, `tiktok_status`, `tiktok_init_at`, `tiktok_derivative_paths` e `x_media` (publish_id recusado está morto) e limpa derivados de foto do TikTok; mantém checkpoints de thread [JOB 411-415, 428-440].
- Fontes do instante de reset: cabeçalhos `Retry-After`, `x-rate-limit-reset`, `x-user-limit-24hour-reset`, `x-app-limit-24hour-reset`, `ratelimit-reset`, `x-ratelimit-reset`, `x-ratelimit-reset-after`, campos de corpo `retry_after` e `parameters.retry_after` (Telegram), e `estimated_time_to_regain_access` (minutos) de `x-business-use-case-usage` (Meta). Valor numérico >= 1.000.000.000 é epoch; menor, segundos. Vence o instante futuro mais tardio [NLR 25-55, 57-100].

### 1.6 Refresh de token antes de publicar

Instagram, Threads, TikTok, YouTube e Pinterest chamam `needsProactiveTokenRefresh()` e `ConnectionVerifier::refreshToken` [IG 70-72; TH 59-61; TT 82-84; YT 65-67; PI 52-54]. A regra: token expirado, ou (plataforma de token "estendido" e expirando em breve) [SA 361-371]. TTL padrão de token: Instagram e Threads 5.184.000 s [PLT 436]. Facebook e Telegram não chamam (Facebook usa o token da Página; Telegram usa um bot único, `TELEGRAM_BOT_TOKEN`) [FB 71-73; TGA 13-16; CFG 745]. Lógica interna de `ConnectionVerifier` não foi lida.

### 1.7 Retomada de thread (Instagram comentário, Threads)

`PublishesThreads` [PTH 29-77]:
- Respostas vêm de `meta.thread_replies` só se a plataforma suporta [PTH 31-38]. Hash de segmento = sha1 de JSON `[texto, ids de mídia]` (+ enquete se houver) [TP 26-35].
- Segmentos já publicados ficam em `error_context.thread_progress` (lista contínua a partir da raiz) [TP 17, 87-92, 101-125]. A retomada mantém a raiz já publicada mesmo que seu texto tenha mudado e continua só até a primeira resposta cujo hash mudou [TP 69-82].
- A raiz só é checkpointada se existirem respostas [PTH 46-52]. Cada resposta é checkpointada logo após publicada [PTH 54-64].
- Em falha parcial, a mensagem final informa "X de Y publicados" [TP 52-66; JOB 557].
- Resposta de thread é postada em reply ao segmento anterior (não à raiz) [TH 83; PTH 61].

---

## 2. Instagram

Duas variantes de conta compartilham o mesmo publicador: `Instagram` (login Instagram) e `InstagramFacebook` (login via Facebook) [JOB 611]. URL base da API Graph vem da plataforma da conta [IG 68; PLT 469-477]: Instagram `https://graph.instagram.com/v25.0` [CFG 643]; InstagramFacebook `https://graph.facebook.com/v25.0` [CFG 667].

### 2.1 Escopos
- Instagram: pedidos `instagram_business_basic, instagram_business_content_publish, instagram_business_manage_insights, instagram_business_manage_comments` [CFG 634]; obrigatório `instagram_business_basic` [CFG 635]; publicar exige `instagram_business_content_publish` [CFG 637]; resposta em thread (primeiro comentário) exige `instagram_business_manage_comments` + `instagram_business_basic` [CFG 638].
- InstagramFacebook: `public_profile, pages_show_list, pages_read_engagement, business_management, instagram_basic, instagram_content_publish, instagram_manage_insights, instagram_manage_comments` [CFG 658]; obrigatórios `pages_show_list, pages_read_engagement, instagram_basic` [CFG 659]; publicar exige `instagram_content_publish` [CFG 661]; respostas exigem `instagram_manage_comments, instagram_basic, pages_read_engagement` [CFG 662].

### 2.2 Tipos de conteúdo e formatos
Tipo escolhido pelo post: `instagram_feed`, `instagram_reel`, `instagram_story` (outro tipo: erro `content_policy` "Unsupported Instagram content type") [IG 119-127; CT 27-29]. Sem mídia: erro `media_format` "requires at least one image or video" [IG 107-114]. Só a primeira mídia é usada em Reel e Story [IG 116-121].

Feed [IG 204-217]: mais de 1 mídia gera carrossel; 1 mídia de vídeo é publicada como Reel (container REELS); 1 imagem é imagem simples.

### 2.3 Sequência de chamadas

Todas contra `{base}/{instagramId}/...` com `access_token` no corpo [IG 74-75, 221-226].

**Imagem simples** [IG 219-238]:
1. `POST /{ig}/media` com `image_url`, `caption`, `alt_text` (se houver), `user_tags` (JSON, se houver), `is_ai_generated`, `collaborators`.
2. Espera de processamento do container (2.4).
3. `POST /{ig}/media_publish` com `creation_id`.
4. `GET /{mediaId}?fields=permalink`.

**Reel** [IG 240-254]: igual, com `video_url`, `media_type=REELS`, `caption`, capa (`cover_url` ou `thumb_offset`), `is_ai_generated`, `collaborators` e opções de Reel.

**Story** [IG 256-280]: `media_type=STORIES`, sem legenda, `is_ai_generated`. Vídeo: `video_url`. Imagem: a imagem é baixada, ajustada para 1080x1920 com fundo desfocado, hospedada no armazenamento público e a URL resultante vai em `image_url` [IG 269-270; IMG 37-44, 113-138; CT 187-204]. Story de imagem aceita `user_tags` só com `username` (sem coordenadas) [IG 271-274]. Story não aceita `collaborators` [IG 256-263 não inclui colaboradores; IG 432-433].

**Carrossel** [IG 283-346, 517-539]:
1. Para cada mídia, `POST /{ig}/media` com `is_carousel_item=true`. Vídeo: `video_url`, `media_type=VIDEO`, `thumb_offset`. Imagem: `image_url`, `alt_text`, `user_tags`. Item filho **não** leva `is_ai_generated` nem `collaborators` [IG 292-311, 360-362].
2. Item cujo container falha (HTTP erro, ou sem id) é **pulado** com log e o carrossel segue com os demais; só se nenhum filho foi criado há erro `server_error` "Failed to create any carousel items" [IG 313-345].
3. Para cada filho de vídeo, espera de processamento (2.4) [IG 525-527].
4. `POST /{ig}/media` com `media_type=CAROUSEL`, `caption`, `children` (ids separados por vírgula), `is_ai_generated`, `collaborators`.
5. Espera do container do carrossel, `media_publish`, permalink.

**Primeiro comentário (resposta de thread, máx. 1)** [CFG 648-649, 668-669; IG 134-175]:
- `POST /{mediaId}/comments` com `message`, `access_token`, com 1 retentativa extra além da camada HTTP [IG 150-156].
- Story não aceita resposta (tipo "standalone") [CFG 650-651, 670-671]. Resposta publicada como comentário usa o tipo `instagram_comment`, sem mídia [TR 46; CT 253].
- Se o resultado da raiz é "só id do container" (ver 2.6), o comentário é pulado e o post é concluído com a marca `instagram_comment_skipped` em `error_context` [IG 136, 87-93; JOB 218-220].
- Antes do envio grava `instagram_comment_pending=true`; se uma reexecução encontra a marca sem id de comentário checkpointado, falha como "comentário não confirmado" sem reenviar [IG 138-146; PCK 100-107].
- Resposta 5xx, 408, timeout de conexão, resposta sem id, ou falha transitória Graph (que não seja rate limit nem subcódigo documentado) = comentário "não confirmado" (categoria `server_error`) [IG 157-159, 161-163, 172, 177-201]. Falha definitiva restaura o contexto anterior e lança o erro mapeado [IG 165-168]. No job, falha com comentário não confirmado mostra a mensagem específica [JOB 552-554].

### 2.4 Espera assíncrona (container)
Modelo: **uma única consulta por execução do job**, não laço em processo [IG 649-685].
- `GET /{containerId}?fields=status_code,status`.
- `FINISHED` ou `PUBLISHED`: segue. `ERROR`: erro mapeado pelo subcódigo contido em `status` (só se `status` for um número puro; texto livre vira categoria `unknown` com mensagem genérica) [IG 671-673, 785-797; IGE 163-194]. `EXPIRED`: erro `server_error` "container expirou" [IG 674-678]. Qualquer outro (inclui `IN_PROGRESS`) ou falha transitória de consulta: lança `PlatformUnavailableException` com atraso 60 s, 120 retentativas (2 h), grava `instagram_workflow` e `instagram_status` no contexto [IG 43-46, 660-684, 765-783; PCK 24-26].
- Falha não transitória da consulta: erro mapeado [IG 660-663].
- Queda de conexão em qualquer requisição de container/publicação: também vira indisponibilidade 60 s x 120 (com checkpoint se há container conhecido) [IG 748-763].
- Falha transitória na criação do container (5xx, 429, JSON inválido, códigos 1/2/4/17/32/80001/80002) e que não seja subcódigo documentado: `PlatformUnavailableException` 60 s x 120 [IG 808-821; GE 54, 94-99].

### 2.5 Retomada após queda e anti-duplicidade
Checkpoint = `error_context.instagram_workflow` (e `instagram_status`) [PCK 24-26, 83-92].
- Estágios: `carousel_children` (ids dos filhos e quais ainda processam) e `final_container` (id do container; após publicar, também `media_id`) [IG 52-54, 519-523, 585-588, 599-602, 691-703].
- Ao reexecutar com checkpoint: se há `media_id`, só busca o permalink; se estágio `final_container`, volta a esperar o container e publica; se `carousel_children`, retoma a espera dos filhos e cria o carrossel; checkpoint inválido = erro `server_error` "estado inválido" [IG 101-105, 544-581].
- `media_id` é gravado **antes** de buscar o permalink, para que uma queda logo após `media_publish` retome com o id real [IG 633-635, 687-703].
- Se, ao retomar, o container já está `PUBLISHED`, o publicador devolve só o id do container (url nula, `container_id_only`) em vez de listar `/media` e chutar "o primeiro", que poderia ligar outro post da mesma conta [IG 590-592, 728-742].
- `media_publish` com falha transitória, ou subcódigo 2207027 ("mídia não está pronta"), lança indisponibilidade com o mesmo checkpoint (em vez de falhar) [IG 613-622; IGE 33-40]; resposta de sucesso sem id também [IG 627-631].
- Lacuna: o checkpoint de container só é persistido quando uma `PlatformUnavailableException` chega ao job. Uma queda de worker entre a criação do container e a primeira consulta de status não deixa rastro e a próxima execução cria outro container (sem duplicar post, pois nada foi publicado) [IG 583-588, 804-830; JOB 373-381].
- Filhos de carrossel criados são perdidos se a queda ocorre antes da primeira consulta pendente, pela mesma razão [IG 283-346, 525-527].
- Checkpoint de thread: ver 1.7 (raiz só é checkpointada se houver comentário) [IG 81-86; PTH 46-52].

### 2.6 Resultado
`{id: id da mídia, url: permalink}`; sem conexão no permalink, url nula [IG 708-726]. `thread_reply_ids` quando houve comentário [PTH 70-76].

### 2.7 Opções por post (`meta`)
- `is_ai_generated`: `is_ai_generated=true` em todos os containers exceto filhos de carrossel [IG 366-371, 360-362].
- `share_to_feed` (padrão true): só quando o tipo é Reel [IG 379-390].
- `trial_graduation` (`MANUAL` | `SS_PERFORMANCE`): vai como `trial_params={"graduation_strategy":...}`; só Reel [IG 387, 396-402; Enums/Instagram/TrialGraduation.php 16-19]. Não pode coexistir com `collaborators` [PMR 598].
- `audio` (`id`, `audio_volume`, `video_volume`): vai como `audio_configuration` JSON; só Reel; só conta InstagramFacebook, senão erro `content_policy` [IG 388, 408-430; PMR 596]. Volume ausente = padrão do Instagram [IG 423-429].
- `collaborators`: até 3 usernames, sem `@`, únicos sem diferenciar caixa; padrão `^@?[A-Za-z0-9._]{1,30}$`; enviado em feed imagem, Reel e carrossel [IG 438-443, 233; PMR 49, 64, 377-385]. Username inexistente só falha na publicação [PMR 267].
- Mídia: `alt_text` (máx. 1000 caracteres) [PLT 193; MI 226-236]; `user_tags` com `username`, `x`, `y` (0-1) em imagem de feed e filhos de imagem de carrossel [IG 233, 310; MI 205-217]; vídeo `cover_offset_ms` vira `thumb_offset`; capa em imagem (`meta.cover`) vira `cover_url` só no Reel [IG 454-480, 506-511].
- Capa de Reel: usa `cover_url` se a capa é imagem enviada (não "quadro"), se o tipo suporta capa customizada e se a imagem converte; senão cai em `thumb_offset` (se existir). Capa precisa ser JPEG de até 8 MB; qualquer outra é reconvertida e hospedada [IG 48-50, 454-501; MI 168-181; CT 585-592]. Falha ao preparar a capa não falha o post [IG 470-479].
- Feed com um vídeo é publicado como Reel mas **sem** opções exclusivas de Reel e sem capa de imagem customizada [IG 212-214, 381-383; CT 585-592].

### 2.8 Limites
Feed: máx. 10 mídias, imagem 8 MB, vídeo 100 MB, 60 s, proporção de imagem 0,75-1,91, vídeo 0,01-10 [CT 250, 351, 378, 286, 452, 465]. Reel: 1 mídia, 300 MB, 15 min [CT 251, 379, 287]. Story: 1 mídia, 8 MB (imagem), 100 MB, 60 s, vídeo 0,1-10, imagem ajustada automaticamente a 9:16 [CT 251, 351, 378, 288, 466, 611-614]. Legenda 2200 [PLT 251]. Máx. 5 hashtags [PLT 278-284] (onde a regra é aplicada: não lido). Sem texto-apenas [PLT 339-345]. Rótulo do erro 2207010 cita "30 hashtags e 20 menções" [IGE 150]. Limite de consulta ao catálogo de áudio: 30 por minuto por workspace (só para a busca de faixas) [Support/Social/InstagramAudio.php 22, 31-41].

### 2.9 Erros
Mapeamento [IGE 68-92]:
- Código 190: `TokenExpiredException` [IGE 73-78].
- Subcódigos documentados [IGE 134-160]: 2207026 formato de vídeo, 2207005 formato de imagem, 2207004 imagem > 8 MB, 2207009 proporção, 2207057 offset de miniatura, 2207023 tipo de mídia desconhecido (`media_format`); 2207003, 2207020, 2207032, 2207053, 2207052, 2207006, 2207008, 2207027, 2207001 (`server_error`); 2207010 legenda longa, 2207028 carrossel precisa de 2 a 10 itens, 2207051 restrição, 2207035-2207037 tags de produto, 2207040 mais de 20 tags (`content_policy`); 2207042 limite diário (`rate_limit`); 2207050 conta restrita (`permission`).
- "Rejeição de rede" (não reportada): subcódigos 2207026, 2207004, 2207009, 2207057, 2207010, 2207028, 2207051, 2207040, 2207042, 2207050 [IGE 28-31].
- Rate limit: HTTP 429 ou códigos 4, 17, 32, 341, 613, 80001, 80002 [IGE 62-66; GE 63]; destes, 17, 80001, 80002 são "da conta" (rejeição de rede) [GE 73; IGE 103-108]. Leitura do reset inclui `x-business-use-case-usage` [IGE 90; NLR 87-100].
- Resto: `unknown` com `error_user_msg` ou `error.message` [IGE 111-114].
- Subcódigo documentado vence códigos de transitório (o Instagram envia alguns sob código 1 e 4) [IGE 42-60].

---

## 3. Facebook (Páginas)

URL base `https://graph.facebook.com/v25.0` [CFG 629]; host de upload permitido `rupload.facebook.com` (configurável) [CFG 630]. Publica como a Página (`account.platform_user_id`) com token de Página, em requisições `application/x-www-form-urlencoded` (JSON faria `attached_media[*]` ser silenciosamente descartado) [FB 71-73, 688-695].

### 3.1 Escopos
Pedidos `public_profile, pages_show_list, pages_read_engagement, pages_manage_posts, read_insights, business_management, pages_read_user_content, pages_manage_engagement` [CFG 619]; obrigatórios `pages_show_list, pages_read_engagement` [CFG 620]; publicar exige `pages_manage_posts` [CFG 622]; capa de Reel exige `pages_read_user_content` + `pages_manage_engagement` [CFG 627]. Facebook não tem respostas de thread (sem bloco `replies` na config) [CFG 619-631].

### 3.2 Tipos e sequências
Tipo: `facebook_post`, `facebook_reel`, `facebook_story` (outro: erro `media_format`) [FB 78-86; CT 42-44]. Texto vai sanitizado [FB 680-686].

**Post sem mídia** [FB 115-131]: sem texto é erro `media_format`. `POST /{page}/feed` com `message` e, se `post->attachesLinkPreview()` e `FacebookLinkPreview::url(texto)` achar URL, `link` (a classe de prévia e o método do post não foram lidos). Se o Facebook rejeita só o link (código 1609005, 1500, ou 200 com subcódigo 1609008), o texto é postado de novo sem `link`; qualquer outro erro falha [FB 141-162, 169-176; FBE 22-31, 149-153]. Regra de `meta.link_preview` booleano estrito [PMR 149].

**Post com mídia** (a primeira mídia decide) [FB 93-110]:
- Vídeo: `POST /{page}/videos` com `file_url`, `description` e, se existir capa, `thumb` (JPEG, multipart, máx. 10 MB). Capa que não baixa ou não converte, ou `thumb` recusado (erro código 100), publica sem capa e devolve `facebook_cover_warning` e `facebook_cover_failure` [FB 54-55, 259-302, 311-318, 697-722, 788-805; FBE 159-162]. Só se reenvia sem `thumb` em erro 100, porque reenviar depois de falha transitória poderia publicar o vídeo duas vezes [FB 304-309]. Resultado: id do vídeo, url `facebook.com/{page}/videos/{id}` [FB 291-295].
- Uma imagem: `POST /{page}/photos` com `url`, `message`, `alt_text_custom` (máx. 1000); id = `post_id` ou `id` [FB 181-191; PLT 192].
- Várias imagens: cada imagem sobe com `POST /{page}/photos` e `published=false`; imagem recusada é pulada; só falha (`server_error`) se nenhuma subiu; depois `POST /{page}/feed` com `message` e `attached_media[i]={"media_fbid":...}` [FB 201-251]. Itens que não são imagem são descartados nesse ramo [FB 203-205].

**Reel** [FB 323-341, 403-451]: exige vídeo (senão `media_format`) [FB 660-670].
1. `POST /{page}/video_reels` com `upload_phase=start` → `video_id`, `upload_url`.
2. A `upload_url` precisa ser https e do host de upload configurado, senão erro `server_error` (evita enviar token e URL a terceiros) [FB 448-468].
3. `POST upload_url` sem corpo, com cabeçalhos `Authorization: OAuth <token>` e `file_url` (a Meta busca o arquivo) [FB 473-486].
4. Se o erro do passo 3 é `FileUrlProcessingError` e o post é Reel, tenta o fallback: envia os bytes do arquivo próprio via stream com `Offset: 0`, `file_size`, `Content-Length` [FB 408-420, 488-524; FBE 14, 82].
5. Resposta precisa trazer `success=true` [FB 543-549]. Falha 5xx ou `debug_info.retriable` vira indisponibilidade (política padrão) [FB 533-538; FBE 65-69].
6. Espera: `GET /{video_id}?fields=status` a cada 5 s, até 60 vezes (~5 min, em processo). Completo quando `uploading_phase.status=complete` ou `video_status` ∈ {`upload_complete`, `ready`}. Falha quando há mensagem de erro em `processing_phase`/`uploading_phase`, ou `video_status` ∈ {`error`, `expired`}, ou fase com status `error` (`media_format`). Erro transitório na consulta: continua. Estourou: erro `server_error` "demorou demais" (**não** reagenda) [FB 46-48, 552-638; Enums/Facebook/VideoStatus.php 21-30].
7. `POST /{page}/video_reels` com `upload_phase=finish`, `video_id`, `video_state=PUBLISHED`, `description`. Resultado: id (`id` ou o `video_id`), url `facebook.com/reel/{id}` [FB 327-340].

**Story** [FB 346-391]: imagem ou vídeo (senão `media_format`) [FB 648-658].
- Vídeo: mesmo fluxo de upload em `/{page}/video_stories` (sem fallback de bytes) e `finish` sem `video_state`; id = `post_id` ou `video_id`; url `facebook.com/stories/{page}/{id}`.
- Foto: ajusta a 1080x1920, sobe como foto não publicada, `POST /{page}/photo_stories` com `photo_id`.

### 3.3 Capa de Reel pós-publicação (assíncrona)
Quando o Reel tem capa e a feature `facebook_reel_cover` está habilitada [FC 36-45]:
- `SetFacebookReelCover`: de 60 em 60 s, até 30 tentativas, consulta `GET /{reel}?fields=status`; qualquer estado ≠ `ready` conta como processando. Erro transitório grava último erro e repete; token expirado e demais falham em aviso. Estourou: aviso `still_processing` [FB 732-757; SFC 32-48, 60-136; Enums/Facebook/CoverFailure.php 18-42].
- `ApplyFacebookReelCover`: `POST /{reel}/thumbnails` multipart com `source` (JPEG ≤ 10 MB) e `is_preferred=true`; 5 tentativas com espera 1, 2, 5 e 10 min; limite de taxa respeita o reset da rede (≤ 1 h) [FB 769-781; AFC 32-39, 143-153; CR 22-48].
- O post permanece publicado; avisos ficam em `error_context.facebook_cover_warning` / `facebook_cover_failure` [FC 27-29, 79-96].

### 3.4 Limites
Post: até 10 mídias, imagem 4 MB, vídeo 10 GB, 240 min [CT 254, 352, 380, 289]. Reel: 1 vídeo, 1 GB, 90 s, proporção 0,5-0,6 [CT 255, 381, 290, 467]. Story: 1 mídia, imagem 10 MB, vídeo 1 GB, 60 s, 0,5-0,6 [CT 255, 353, 381, 291, 467]. Texto 10000 [PLT 250]. Mensagens de erro citam vídeo máx. 2 GB / 40 min nos códigos 1363023/1363026 [FBE 111, 119] (divergem dos limites do enum, que não foram reconciliados).

### 3.5 Retomada e duplicidade
`FacebookPublisher` não lê nem grava checkpoint (a única ocorrência de `error_context` é um comentário) [FB 864]. Logo uma reexecução após o Graph aceitar a publicação, mas antes do job gravar, publica de novo. A única proteção explícita é não reenviar o vídeo sem `thumb` fora do erro 100 [FB 304-309]. Queda de conexão (DNS/TCP/TLS) em qualquer chamada vira `PlatformUnavailableException` com 60 s de atraso e política padrão (6 retentativas) [FB 50, 868-878].

### 3.6 Erros [FBE 71-143]
- Resposta de upload sem `error` mas com `debug_info`: `ProcessingFailedError` → `media_format`; `FileUrlProcessingError` → `media_format`; `PartialRequestError`/`OffsetInvalidError` → `server_error`; resto `unknown` [FBE 77-93].
- Token: código 190 ou subcódigos 458, 459, 460, 463, 464, 467 → `TokenExpiredException` [FBE 99-106].
- Códigos: 6000, 1363023, 1363022, 1363031, 1363032, 1363024, 1363025, 1363026, 1363020, 1609008 → `media_format`; 1363042, 1363005 → `permission`; 1363030, 1363019, 1363033, 1363037, 1363045, 1363041, 1363021 → `server_error`; 1366046 e 506 (duplicado) → `content_policy`; 1349125, 4, 32, 341, 613, 80001, 17 → `rate_limit`; demais `unknown` com a mensagem da Meta [FBE 108-134].
- "Rejeição de rede" (não reportada): 1363023, 1363022, 1363031, 1363032, 1363024, 1363025, 1363026, 506 e códigos de limite da conta (17, 80001, 80002) [FBE 46-49, 142].
- Rate limit lê reset (inclui `x-business-use-case-usage`) [FBE 142; NLR 46].

---

## 4. Threads

URL base `https://graph.threads.net/v1.0` [CFG 686]. Usa `platform_user_id` e token da conta; refresh proativo [TH 57-61, 102-103].

### 4.1 Escopos
Pedidos `threads_basic, threads_content_publish, threads_manage_insights, threads_manage_replies` [CFG 677]; obrigatório `threads_basic` [CFG 678]; publicar exige `threads_content_publish` [CFG 680]; respostas encadeadas exigem `threads_manage_replies` [CFG 681]. Sem o escopo de respostas, um post com thread fica barrado (rascunho ok) [PMR 271].

### 4.2 Tipos e sequências
Tipos: `threads_post`, `threads_ghost_post`, `threads_poll` [CT 58-60]. Post fantasma com mídia é erro `media_format` [TH 48-53].

Cada segmento (raiz ou resposta) é publicado por `publishSegment` [TH 100-127]:
- Sem mídia: texto obrigatório (senão `media_format`). `POST /{user}/threads` com `media_type=TEXT`, `text`, opções [TH 132-157].
- 1 mídia: `media_type=IMAGE|VIDEO`, `image_url|video_url`, `alt_text` (máx. 1000), `text` [TH 167-228; PLT 194].
- 2+ mídias: um container por item (`is_carousel_item=true`, espera cada um), depois `media_type=CAROUSEL`, `text`, `children` (ids separados por vírgula), opções, espera, publica [TH 234-301].
Depois do container: `POST /{user}/threads_publish` com `creation_id`, e `GET /{id}?fields=permalink` (falha de conexão no permalink deixa a url nula) [TH 331-378].

Opções do container [TH 432-469]: fantasma = `is_ghost_post=true` (e mais nada); enquete = `poll_attachment` (JSON com `option_a`..`option_d`) + `topic_tag`; demais = `topic_tag` (sem `#` inicial, 1-50 caracteres, sem `.` nem `&`) [PMR 390-403; TPoll 47-53]. Enquete exige texto como pergunta, 2 a 4 opções de até 25 caracteres, e não aceita mídia [TH 450-459; Poll 32-37, 432-445; TPoll 22-25]. Uma resposta de thread pode ter sua própria enquete; a pergunta é o texto da resposta [TH 83-90].

### 4.3 Espera (em processo)
`GET /{container}?fields=status,error_message` a cada 3 s, até 30 vezes; em `FINISHED` espera mais 2 s; `ERROR` = erro `server_error` "processamento falhou"; estouro = erro `server_error` "demorou demais" (sem reagendamento) [TH 31-35, 380-424]. Consulta com falha só é logada e repete até estourar (não classifica) [TH 388-397].

### 4.4 Retentativa interna
Erro 400 com código 24 e subcódigo 4279009 em `threads_publish` ("container não encontrado") refaz todo o segmento (cria container de novo), até 3 tentativas [TH 31, 307-329, 338-341; TME 11-31].

### 4.5 Retomada e duplicidade
Checkpoint só de thread (`thread_progress`), e somente quando há respostas [PTH 46-64]. Post sem respostas não tem checkpoint: queda entre `threads_publish` e o registro do resultado pelo job duplica no retry [PTH 49-52; TH 331-358]. Respostas já publicadas e checkpointadas não repetem [PTH 57-59].

### 4.6 Limites
Texto 500; até 10 mídias; imagem 8 MB, proporção 0,1-10; vídeo 1 GB, 5 min; fantasma e enquete sem mídia [PLT 252; CT 261-262, 357, 453, 386, 296]. Máx. 24 respostas [CFG 691; TR 33]. Post fantasma não aceita respostas [CFG 692-694].

### 4.7 Erros [THE 13-63]
- Código 190: token expirado. Corpo contendo "text can't be blank": `content_policy`. HTTP 429 ou códigos 4, 17, 32, 341, 613, 80001, 80002: `rate_limit` (código de plataforma = status HTTP; "da conta" se 17/80001/80002). 5xx: `server_error`. Resto: `unknown` com mensagem da Meta [THE 23-62; GE 63, 73].
- Conexão que cai fora do permalink não é tratada: sobe como exceção genérica, falha `unknown` [TH 365-370; JOB 169-175].

---

## 5. TikTok

URL base `https://open.tiktokapis.com/v2` [CFG 595]. Token Bearer da conta; refresh proativo [TT 82-86, 160-163].

### 5.1 Escopos
Pedidos `user.info.basic, user.info.profile, user.info.stats, video.publish, video.upload, video.list` [CFG 599]; obrigatório `user.info.basic` [CFG 600]; publicar exige `video.publish` [CFG 590]. Erro `scope_not_authorized` ou `scope_permission_missed` é `permission` [TTE 66-67].

### 5.2 Decisão do formato
O publicador decide pela **primeira mídia**, não pelo tipo de conteúdo: vídeo → fluxo de vídeo; imagem → fluxo de fotos; outro → erro `media_format`; sem mídia → erro `media_format` [TT 99-123]. Se há `tiktok_publish_id` no `error_context`, salta o init e só retoma a consulta de status [TT 88-97].

Privacidade obrigatória, sem padrão: `meta.privacy_level` ∈ {`PUBLIC_TO_EVERYONE`, `MUTUAL_FOLLOW_FRIENDS`, `FOLLOWER_OF_CREATOR`, `SELF_ONLY`}, senão erro `content_policy`; `SELF_ONLY` combinado com `brand_content_toggle` é inválido [TT 165-183; Enums/TikTok/PrivacyLevel.php 14-17; PMR 606-619].

### 5.3 Sequência: vídeo
1. `POST /post/publish/video/init/` com `post_info` {`title` = legenda (`''` se vazia), `privacy_level`, `disable_duet` (verdadeiro salvo `allow_duet`), `disable_comment` (salvo `allow_comments`), `disable_stitch` (salvo `allow_stitch`), `is_aigc` (se `is_aigc`), `brand_content_toggle`, `brand_organic_toggle` (se ligados), `video_cover_timestamp_ms` (de `cover_offset_ms`)} e `source_info` {`source=PULL_FROM_URL`, `video_url`} [TT 192-221, 252-261].
2. Grava checkpoint (`tiktok_publish_id`, `tiktok_init_at`) [TT 273-275, 505-524].
3. Dorme 5 s e faz a primeira consulta de status no próprio job [TT 45, 277-279, 526-529].
4. `POST /post/publish/status/fetch/` com `publish_id` [TT 442-445].

### 5.4 Sequência: fotos
- Seleciona só imagens (vazio = erro `media_format`) [TT 284-291].
- Cada imagem com largura conhecida ≤ 1080 passa como está; maior, ou largura desconhecida, é baixada (timeout 120 s), reduzida a JPEG de largura máx. 1080 e até 20 MB, hospedada no disco público em `social-tiktok-photos/<uuid>.jpg`, e a URL do derivado vai ao TikTok (o TikTok busca por URL e rejeitaria > 1080 com `picture_size_check_failed`) [TT 361-430; MO 266-271; TPD 14].
- `POST /post/publish/content/init/` com `post_info` {`description` = legenda, `privacy_level`, `disable_comment`, `brand_content_toggle`, `brand_organic_toggle`, `auto_add_music` se `auto_add_music`}, `source_info` {`source=PULL_FROM_URL`, `photo_cover_index=0`, `photo_images=[urls]`}, `post_mode=DIRECT_POST`, `media_type=PHOTO`. Fotos não levam duet/stitch/`is_aigc` [TT 223-250, 307-325].
- Depois: checkpoint (inclui caminhos dos derivados), dorme 5 s, consulta status. Erros antes do checkpoint apagam os derivados [TT 335-346].

### 5.5 Espera assíncrona e agenda de consultas
- Janela total 3600 s a partir de `tiktok_init_at`. Consultas aos 5 s, 30 s e 60 s, depois 1 por minuto [TT 39-55, 548-561]. Máx. de retentativas pelo job = 2 + (3600 - 60)/60 = 61 [TT 55]. O cálculo do atraso usa o tempo decorrido desde `tiktok_init_at` [TT 548-556].
- Status `PUBLISH_COMPLETE`: sucesso. `FAILED`: erro por `fail_reason`. Qualquer outro (`PROCESSING_UPLOAD`, `PROCESSING_DOWNLOAD`, `SEND_TO_USER_INBOX`, ou desconhecido): pendente → `PlatformUnavailableException` com `tiktok_publish_id` e `tiktok_status` no contexto [TT 465-480, 531-546; Enums/TikTok/PublishStatus.php 14-18].
- Falha na consulta: 429 ou 5xx = pendente. Outra recusa: se a categoria for `permission` ou `content_policy`, falha já; senão continua pendente até 300 s desde o init, depois falha com "TikTok não confirmou este post, confira seu perfil antes de publicar de novo" (nunca reenvia o post) [TT 57-63, 432-463; TTE 92-105].
- Resultado: id = `publicaly_available_post_id[0]` (grafia do campo exatamente assim) se for só dígitos, senão o `publish_id`; url `https://www.tiktok.com/@{username}/video/{id}`, ou só o perfil, ou null sem username [TT 596-630]. Quando o id ficou sendo o `publish_id` (post ainda em moderação) e o post é público, `ResolveTikTokVideoId` roda após 60 s, faz a consulta de status e grava o id real; não há reagendamento dentro do job [POST 478-486; JOB 226-230; RTV 30, 49-76; TT 126-158].

### 5.6 Retomada e anti-duplicidade
- `tiktok_publish_id` e `tiktok_init_at` são gravados imediatamente após o init (antes de qualquer espera); uma reexecução não cria segundo publish [TT 497-524, 88-97]. Checkpoint sem `tiktok_init_at` (versão antiga ou `posts:retry`) recomeça a janela [TT 95, 497-503].
- Derivados de foto são mantidos enquanto o publish for retomável (indisponível, token expirado, queda) e apagados quando o TikTok confirma morte (`TikTokPublishException`) ou conclusão [TT 563-594].
- Falha definitiva só limpa derivados se não houver publish em voo [JOB 541-545; TPD 29-36].
- Mídia não é revalidada ao retomar com `tiktok_publish_id` [JOB 291-293].

### 5.7 Limites
Vídeo: 1 mídia, 4 GB, 10 min, `title` até 2200. Fotos: 1 a 35, 20 MB cada; fotos e vídeo não se misturam; legenda 2200 pelo limite geral (o comentário do código cita 4000 runas no endpoint de fotos) [CT 256-257, 309-310, 388, 298, 358, 885; PLT 248; TT 223-227]. Rate/limite diário: `spam_risk_too_many_posts`, `spam_risk_too_many_pending_share`, `rate_limit_exceeded`, `reached_active_user_cap` [TTE 68-74].
Não lido pelo publicador: flag `disclose` das regras do post [PMR 131]. O publicador só usa `brand_content_toggle` e `brand_organic_toggle`.

### 5.8 Informações do criador (consulta auxiliar usada pela UI, não pelo publicador)
`POST /post/publish/creator_info/query/` com corpo `{}`; resposta cacheada 5 min em `tiktok:creator_info:<contaId>`; devolve apelido, username, avatar, opções de privacidade (interseção com as 4 conhecidas), `comment_disabled`, `duet_disabled`, `stitch_disabled`, `max_video_post_duration_sec`. `spam_risk_user_banned_from_posting` devolve payload vazio (sem opções); códigos de limite viram `PlatformUnavailableException` 429 (com reset); outra falha 502; timeout 503; falhas não são cacheadas [TTC 27-40, 63-130, 146-205]. As recusas desta chamada podem vir com HTTP 200 e `error.code` preenchido [TTC 22-26, 158-159].

### 5.9 Erros [TTE 49-90, 107-132, 157-162]
- Token morto: `error.code` ∈ {`access_token_invalid`, `access_token_expired`, 10001, 10002}; um 401 sozinho não é token morto (pode ser escopo faltando) [TTE 139-162].
- Códigos: `scope_*`, `unaudited_client_can_only_post_to_private_accounts`, `url_ownership_unverified`, `privacy_level_option_mismatch`, `app_version_check_failed` → `permission`; `rate_limit_exceeded`, `reached_active_user_cap`, `spam_risk_too_many_posts`, `spam_risk_too_many_pending_share` → `rate_limit`; `invalid_file_upload`, `invalid_param` → `media_format`; `internal_error` → `server_error`; `spam_risk_user_banned_from_posting` → `content_policy`; `invalid_publish_id`, `token_not_authorized_for_specified_publish_id` → `unknown` ("TikTok não reconhece mais este upload").
- `fail_reason`: `file_format_check_failed`, `duration_check_failed`, `frame_rate_check_failed`, `picture_size_check_failed` → `media_format`; `video_pull_failed`, `photo_pull_failed`, `internal` → `server_error`; `publish_cancelled`, `spam_risk_user_banned_from_posting`, `spam_risk_text`, `spam_risk` → `content_policy`; `auth_removed` → `permission`; `spam_risk_too_many_posts` → `rate_limit`.
- Rejeições de rede (não reportadas): `scope_not_authorized`, `scope_permission_missed`, `rate_limit_exceeded`, `invalid_file_upload`, `spam_risk_too_many_posts`, `spam_risk_too_many_pending_share`, `spam_risk_user_banned_from_posting`; e razões de falha `file_format_check_failed`, `duration_check_failed`, `frame_rate_check_failed`, `picture_size_check_failed`, `auth_removed`, `spam_risk_too_many_posts`, `spam_risk_user_banned_from_posting`, `spam_risk_text` [TTE 21-47].

---

## 6. YouTube (Shorts)

Publica com a biblioteca oficial do Google (cliente resumível); a reimplementação precisa reproduzir o protocolo de upload resumível do `videos.insert`. Config de escopos [CFG 604-611]; `YouTubeScopes::UPLOAD` é lista de alternativas, cujos quatro primeiros itens lidos são `youtube.upload`, `youtube`, `youtube.force-ssl` e `youtubepartner` (arquivo lido só até a linha 25) [Support/Analytics/YouTubeScopes.php 21-25]. Escopos pedidos: `youtube.upload, youtube.readonly, youtube.force-ssl, yt-analytics.readonly` [CFG 604]. Obrigatório o escopo de leitura (`YouTubeScopes::READ`, valor não lido) [CFG 605].

### 6.1 Pré-condições [YT 47-88]
- Título com `<` ou `>` é erro `content_policy` [YM 63-72].
- Descrição: `meta.description` se tiver texto, senão a legenda; precisa ser UTF-8 válido e ≤ 5000 **bytes** [YD 11-37; YT 328-342].
- Sem texto e sem `meta.title`: erro "título obrigatório" [YM 55-58; YT 193-200]. Título = `meta.title` aparado, senão a primeira linha não vazia da legenda, sem `<` `>`, truncada em 100 caracteres [YM 18, 24-37]. `requiresContent` é verdadeiro só para YouTube [PLT 358-363].
- Exige mídia e que seja vídeo (erros `media_format`) [YT 71-85].

### 6.2 Sequência
1. Baixa o vídeo para arquivo temporário (GET, timeout 600 s, `sink`); HTTP erro = `server_error` [YT 202-212, 236-248].
2. Arquivo < 1024 bytes aborta (`media_format`) [YT 255-262].
3. Cliente Google com `access_token`, `refresh_token` (se houver), `expires_in` calculado de `token_expires_at` (3600 s se desconhecido) [YT 163-186].
4. `videos.insert` com partes `snippet,status`, modo adiado, upload resumível com blocos de 10 MB, mime do item ou `video/mp4` [YT 39, 275-285].
5. Obtém a URI de retomada; envia blocos (`nextChunk`) até o objeto `Video` voltar; sem objeto = `server_error` [YT 288-311].
6. Resultado: id do vídeo, url `https://www.youtube.com/shorts/{id}` [YT 213-219].

### 6.3 Corpo do vídeo e opções por post
`snippet`: `title`, `description`, `categoryId` (`meta.category_id`, padrão "People & Blogs" = `22`; 15 categorias aceitas) [YT 358-361; YM 42-45; Enums/YouTube/Category.php 17-33]. `status`: `privacyStatus` (`public` | `unlisted` | `private`, padrão `public`) [YT 364; Enums/YouTube/PrivacyStatus.php 14-18]; `license` (`youtube` | `creativeCommon`, padrão `youtube`) [YT 365; License.php 14-17]; `embeddable` (padrão true); `selfDeclaredMadeForKids` de `made_for_kids` (padrão false); `containsSyntheticMedia` de `is_ai_generated` (padrão false) [YT 366-368]. `notify_subscribers` (padrão true): se false, parâmetro de query `notifySubscribers=false` [YT 348-351]. Valores inválidos de enum caem no padrão (`tryFrom ?? DEFAULT`) [YT 364-365].

### 6.4 Capa (miniatura) pós-publicação (assíncrona)
Só se o post foi publicado pelo TryPost e tem capa [YC 25-32].
- `SetYouTubeCover`: a cada 60 s, até 30 tentativas, consulta `videos.list` com `processingDetails`; `processing` repete; `succeeded` dispara `ApplyYouTubeCover`; outros estados e vídeo inexistente: aviso `failed` ou nada (se o vídeo não é mais listado) [YT 96-102; SYC 32-37, 76-160].
- `ApplyYouTubeCover`: baixa a imagem; JPEG/PNG vão como estão, qualquer outra é reconvertida a JPEG (≤ 50 MB); `thumbnails.set` com `uploadType=media`. 5 tentativas, esperas 1, 2, 5 e 10 min em 5xx ou falha de download; 404 encerra sem aviso; 4xx vira aviso (403 `forbidden`, 429 `daily_limit`, 400 `invalid_image`, outro `failed`); imagem inconvertível vira `invalid_image` [YT 42-45, 113-153; AYC 32-41, 64-153; YC 49-64; CR 22-48].
- O post continua publicado; o aviso fica em `error_context.youtube_thumbnail_warning` [YC 15-22, 67-70].

### 6.5 Retomada e duplicidade
Sem checkpoint (nenhuma leitura ou escrita de `error_context` no publicador) [YT 1-376]. Proteção deliberada: falha 5xx **no último bloco** do upload não é reagendada; vira `server_error` "upload não confirmado" porque o vídeo pode ter sido criado e uma nova tentativa o duplicaria [YT 299-304; YTE 17-25, 82-89]. Falhas 500/502/503/504 (ou razões `backendError`/`internalError`) na obtenção da URI ou em blocos não finais viram `PlatformUnavailableException` (política padrão) [YT 288-291, 299-303, 320-326; YTE 15-25, 104-107]. Uma queda de worker durante ou após o upload, antes de o job registrar o resultado, repete o upload inteiro.

### 6.6 Limites
Um vídeo de até 3 min, 256 GB; proporção listada 9:16; legenda 5000 [CT 258, 293, 383, 220; PLT 249]. A duração e o tamanho não são verificados pelo publicador em si; a revalidação de mídia é do job [JOB 283-314].

### 6.7 Erros [YTE 43-150]
- 401, ou razão `authError`/`unauthorized` (exceção Google): token expirado [YTE 52-56, 75-80, 120-123].
- Razões: `invalidTitle`, `invalidDescription`, `invalidTags`, `invalidCategoryId`, `invalidVideoMetadata`, `invalidPublishAt`, `invalidRecordingDetails`, `invalidVideoGameRating` → `content_policy`; `invalidFilename`, `mediaBodyRequired`, `failedPrecondition` → `media_format`; `uploadLimitExceeded`, `quotaExceeded`, `rateLimitExceeded`, `userRateLimitExceeded`, `uploadRateLimitExceeded` → `rate_limit`; `forbidden`, `forbiddenLicenseSetting`, `forbiddenPrivacySetting` → `permission`; resto `unknown`.
- Rejeição de rede (não reportada): `invalidTitle`, `invalidDescription`, `uploadLimitExceeded`, `uploadRateLimitExceeded` [YTE 36-41].

---

## 7. Pinterest

URL base `https://api.pinterest.com/v5` [CFG 707]. Token Bearer da conta; refresh proativo [PI 52-54].

### 7.1 Escopos
Pedidos `boards:read, boards:write, pins:read, pins:write, user_accounts:read` [CFG 699]; obrigatórios `boards:read, boards:write, user_accounts:read` [CFG 700]; publicar exige `pins:write` [CFG 702].

### 7.2 Tipos
`pinterest_pin`, `pinterest_video_pin`, `pinterest_carousel`; outro = erro `content_policy` [PI 58-66; CT 63-65]. O tipo, quando o post não informa, é derivado da mídia: vídeo = pin de vídeo; mais de 1 imagem = carrossel; senão pin [CT 992-994, 1025-1029].

Campos comuns do pin [PI 69-105]: `description` = legenda truncada em 800; `title` de `meta.title` truncado em 100; `link` de `meta.link` (URL http/https, ≤ 2048); `board_id` de `meta.board_id`, senão `default_board_id` da conta, senão erro `content_policy` "board_id é obrigatório" [PMR 136-137].

### 7.3 Sequências
**Pin de imagem** [PI 151-207]: exige mídia. Baixa a imagem (timeout 600 s); se for imagem não GIF, otimiza para JPEG (largura máx. 1000, até 20 MB); envia em base64 em `POST /pins` com `media_source` `{source_type: image_base64, content_type: image/jpeg, data}` (o content_type é fixo mesmo para GIF não otimizado), `alt_text` (máx. 500) apenas da primeira imagem [PI 166-204; MO 278-283; PLT 195].

**Pin de vídeo** [PI 209-322]:
1. `POST /media` `{media_type: video}` → `media_id`, `upload_url`, `upload_parameters`; ausência de qualquer um é erro `server_error`.
2. Baixa o vídeo (timeout 600 s) e envia `multipart` para `upload_url` com `upload_parameters` + `file` (sem cabeçalho de autorização), timeout 600 s [PI 258-305].
3. Espera `GET /media/{id}` a cada 5 s, até 60 vezes (em processo). `succeeded` segue; `failed` = erro `server_error` com `failure_code`; falha HTTP exceto 401 apenas loga e continua; 401 = token; queda de conexão = indisponibilidade; estouro = `PlatformUnavailableException` política padrão [PI 352-415; Enums/Pinterest/MediaUploadStatus.php 14-17].
4. `POST /pins` com `media_source` `{source_type: video_id, media_id, cover_image_key_frame_time = round(cover_offset_ms/1000)}` (0 se não há) [PI 311-321].

**Carrossel** [PI 324-349]: exige 2 a 5 mídias (`media_format`); `POST /pins` com `media_source` `{source_type: multiple_image_urls, items: [{url}]}`; sem otimização e sem `alt_text`.

Criação do pin [PI 111-140]: resultado id do pin, url `https://pinterest.com/pin/{id}`.

### 7.4 Pin recusado com código 1
HTTP 400 e corpo `code == 1` ("este site não permite salvar Pins") é tratado como transitório: `PlatformUnavailableException` com 120 s, 5 retentativas, e `failure` = erro categoria `refused` com a mensagem da Pinterest; esgotadas, o alvo falha com ele. Cada retentativa refaz o publish inteiro, incluindo uploads [PI 30-37, 116-124, 142-149; PIE 84-96; JOB 344-348].

### 7.5 Quadros (boards)
- `GET /boards?page_size=100` seguindo `bookmark` até esvaziar; teto de 1000 páginas; bookmark repetido encerra e marca `truncated` [PI 423-495].
- `POST /boards` `{name}` [PI 502-520].
- Mensagens de falha ao ler/criar boards: token expirado ou `permission` → reconectar; `rate_limit` → limitado; resto → falha genérica [PBF 17-25].

### 7.6 Retomada e duplicidade
Sem checkpoint. A mídia registrada e o upload são refeitos a cada retentativa; um pin recusado com código 1 não foi criado, e o retry recria tudo [PI 30-37]. Risco de duplicado em queda entre `POST /pins` bem-sucedido e o registro do resultado.

### 7.7 Limites
Pin: 1 imagem, 20 MB, proporção 2:3 recomendada (1000x1500). Vídeo: 1 mídia, 2 GB, 15 min. Carrossel: 2 a 5 imagens, 20 MB cada. Descrição 800 [CT 263-264, 309, 355, 384, 294, 207, 222-223; PLT 253].

### 7.8 Erros [PIE 12-81, 128-131]
401 = token expirado. 403 = `permission` ("sem autorização no board"; rejeição de rede). 429 = `rate_limit` com reset. 404 = `content_policy` ("board não encontrado"). 400 com a palavra "board" no corpo = `content_policy`. 5xx = `server_error`. Resto: `unknown` com o corpo inteiro como mensagem.

---

## 8. Telegram

Um **único bot compartilhado** (`TELEGRAM_BOT_TOKEN`); o usuário o adiciona como administrador do canal. Endpoint `https://api.telegram.org/bot<token>/<método>` [CFG 742-748; TGA 21-27]. O destino é `meta.chat_id` da conta [TG 35]. Não há OAuth nem escopos; a conexão usa um código `/connect` assinado e criptografado com `workspace_id`, nonce, expiração e `reconnect_id` (fluxo de conexão fora do escopo) [TGC 12-27, 36-58].

### 8.1 Sequência [TG 30-49, 51-122]
- Sem mídia: `sendMessage` com `chat_id`, `text`, `parse_mode=HTML`.
- Só as **10 primeiras** mídias são consideradas; as demais são descartadas em silêncio [TG 28, 39].
- 1 mídia: método por tipo — imagem `sendPhoto`, vídeo `sendVideo`, outro `sendDocument` — com `caption` e `parse_mode=HTML` [TG 84-96; TGM 19-38].
- 2+ mídias: `sendMediaGroup` com `media` JSON (`type`, URL), legenda e `parse_mode` só no primeiro item [TG 101-122].
- Legenda máxima 1024 caracteres; se o texto passa disso, a mídia sai sem legenda e o texto completo vai logo depois como `sendMessage` separado [TG 21-26, 62-79]. O id do post é o da primeira mensagem (mídia), não o do texto [TG 69-78].
- Chamada falha se HTTP erro ou `ok !== true` [TG 132-141].
- URL do resultado: `https://t.me/{username}/{id}` se `meta.username`, senão `https://t.me/c/{chat_id sem prefixo -100}/{id}` [TG 143-155].

### 8.2 Opções, limites, retomada
- Sem opções por post além do texto e das mídias [TG 30-49].
- Texto 4096; até 10 mídias; imagem 5 MB, vídeo 20 MB, GIF aceito, proporção de imagem 0,05-20 [PLT 256; CT 268, 361, 391, 321-322, 454]. Sem respostas de thread (não há `replies` na config e não há tipo de resposta) [CFG 742-753; TR 39-49].
- Sem checkpoint. Texto longo posto como segunda mensagem não é idempotente: uma queda após a mídia e antes do texto reenvia a mídia no retry [TG 62-79].
- O cliente HTTP comum não tem tratamento especial de queda de conexão aqui; sobe como exceção genérica (falha `unknown`) [TG 134; JOB 169-175].

### 8.3 Erros [TGE 11-62]
403 = `permission` ("bot não é admin do canal"). 401 = `permission` (token do bot inválido, problema do operador). 429 = `rate_limit` com reset (`retry_after` / `parameters.retry_after`) [NLR 44-45]. 5xx = `server_error`. Resto: `unknown` com `description` do Telegram. Nenhum é marcado como rejeição de rede. Para a verificação de saúde, 400/403 de `getChat` significam chat perdido; 401 nunca [TGE 69-88].

---

## 9. Pontos de atenção para a reimplementação

1. A espera por processamento é feita **de duas formas**: laço em processo (Facebook Reel ~5 min, Threads ~90 s, Pinterest vídeo ~5 min) e reagendamento pelo job (Instagram 60 s x 120, TikTok agenda x 61). O estouro do laço em processo no Facebook e no Threads é falha definitiva (`server_error`); no Pinterest vira indisponibilidade com política padrão [FB 591-594; TH 419-423; PI 412-414].
2. Persistência de checkpoint de Instagram e TikTok ocorre pelo contexto da `PlatformUnavailableException` (Instagram) ou diretamente (TikTok `rememberPublishId`); o contrato do job de mesclar `e.context` em `error_context` é parte da especificação [JOB 334-336, 373-381; TT 505-524].
3. Anti-duplicidade só existe em Instagram (container/mídia/comentário), TikTok (publish_id), threads (hash por segmento) e na regra do YouTube de não repetir o último bloco. Facebook, Pinterest, Telegram e YouTube (fora do último bloco) repetem o publish inteiro em retry.
4. `PlatformUnavailableException` tem dois sentidos que a reimplementação deve manter: "ainda processando" (política própria, contador `processing_retry_count`) e "rede fora" (política padrão, `retry_count`) [JOB 329-333].

---

## 10. O que NÃO li (e portanto não afirmo)

- `Services/Social/ConnectionVerifier.php` (refresh e verificação de token), `TokenRefreshClient.php`, `TokenRedactor.php` (apenas a chamada foi vista).
- `ProcessScheduledPosts` e qualquer agendador que redispare alvos em `Retrying` após limite; `posts:retry`; `FinalizePostPublication`; `AssignTikTokVideoId`; reconciliações de TikTok fora de `ResolveTikTokVideoId`.
- `Exceptions/Social/InstagramCommentSkippedException.php` (uso inferido do código do publicador: expõe `root`); `IncompleteMetaGraphPaginationException.php`.
- `Support/FacebookLinkPreview.php` e `Post::attachesLinkPreview()` (regra de quando há prévia de link).
- `Support/Social/Poll.php` (lido só trechos de limites e validação), `InstagramAudio.php` (lido inteiro, mas não a busca de áudio em si), `Services/Social/Meta/ManagedPages.php`, `GrantedPermissions.php`, `GraphPaginator.php`, `ManagedPageList.php`.
- Fluxos de conexão OAuth de cada plataforma, listagem de contas/páginas, webhooks, análises, importação de histórico, sincronização de publicações, exclusão remota.
- `SocialAccount::maxContentLength()` (override por conta), `extendsAccessTokenOnRefresh()`/`hasTokenRefreshFlow()` (corpo), `Enums/SocialAccount/Platform.php` linhas 1-33, 86-157, 205-242, 296-335, 374-435, 479-627.
- `Support/ChannelPermissions.php` (lido só `featureBlockingPost` e `reconnectMessage`), `GatedFeature` (lido só `holdsBackPublishing` e `isRequiredToPublish`), `YouTubeScopes` além da linha 25, valor de `YouTubeScopes::READ`.
- `Rules/ContentTypeCompatibleWithMedia`, `Support/PostMediaRules`, `MediaItem` (lido só alguns métodos), `MediaOptimizer` (lido só tabela de imagens e `maxWidthForPlatform`), `HeicConverter`, `VideoDurationProbe`.
- `PostPlatformMetaRules` (lido só trechos: campos de meta, coletores, topic tag, violações de Reel e TikTok), `ThreadReplies` (lido início, `supports`, `violation` e trechos).
- Onde a regra de "máx. 5 hashtags" do Instagram é aplicada (`Platform::hashtagOverflow`).
- Tabelas, migrations, modelos além dos trechos de `Post` e `SocialAccount` citados, Resources/Controllers/Actions que montam o `Post` e `meta`.
- Publicadores e exceções de LinkedIn, X, Bluesky, Mastodon, Discord e Google Business (fora do escopo pedido), `ContentSanitizer` trecho de X.
- Testes automatizados (`tests/`), traduções (`lang/`), e valores de mensagens `posts.errors.*`.
