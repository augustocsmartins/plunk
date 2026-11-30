# Editor e telas: comportamento (TryPost e OpenReply)

Escopo de redes: Instagram, Facebook, Threads, TikTok, YouTube, Pinterest, Telegram. Caminhos relativos a `trypost/` (T) ou `openreply/` (O). Citações `arquivo:linha`.

## 1. Compositor de posts do TryPost

Arquivo principal: `T/resources/js/components/posts/composer/PostComposerDialog.vue` (3860 linhas; lido só por trechos). Rotas web em `T/routes/app.php`.

### 1.1 Estrutura e campos
- Seleção de canais: busca por nome/usuário/plataforma, "selecionar todos/nenhum" (aplica só aos visíveis), cada item mostra avatar+status e checkbox (`ComposerAccountOptions.vue:22-33,59-71,74-109`). Sem canais: mensagem `posts.no_channels` (`:110-115`).
- Corpo: texto compartilhado (`content`), com override por destino (`destinations.*.content`, `meta`, `media`) (`StorePostRequest.php:31-36`). Passo "compartilhado" vs grupo por rede (`PostComposerDialog.vue:1129-1131` usa `sharedStep`/`openGroupKey`).
- Payload de criação: `status` (draft|scheduled|publishing), `content`, `media`, `scheduled_at`, `queue` (string), `queue_slot` (data), `label_ids`, `destinations[]` {`social_account_id` uuid, `content_type`, `meta`, `content`, `media`}, `recover_post_id` (`StorePostRequest.php:24-37`).
- Edição (`PUT posts/{post}`): `status` obrigatório; `social_account_id` proibido (canal não muda após criar); `content_type` precisa casar com o canal; `label_ids.*` uuid existente no workspace (`UpdatePostRequest.php:54-82`). Se vier `platforms[]` (aba antiga) a página recarrega (`:34-39`).
- Tipos de conteúdo por rede (enum): Instagram `instagram_feed|reel|story`; Facebook `facebook_post|reel|story`; TikTok `tiktok_video|photo`; YouTube `youtube_short`; Threads `threads_post|ghost_post|poll`; Pinterest `pinterest_pin|video_pin|carousel`; Telegram `telegram_post` (`ContentType.php:27-81`).

### 1.2 Contagem de caracteres
- Contagem = pontos de código (`Array.from`), emoji conta 1 (`lib/characters.ts:1-2`); texto medido é aparado e 3+ quebras viram 2 (`:11-16`). Espelha `mb_strlen` e `ContentSanitizer::displayText()` do servidor.
- Limite por rede (`Platform.php:243-260`, valores `:26-39` do match): Instagram 2200, Threads 500, TikTok 2200, YouTube 5000, Facebook 10000, Pinterest 800, Telegram 4096. Limite de hashtags: só Instagram = 5 (`Platform.php:61-63`). O front usa `platformConfigs[account.id].maxContentLength` e `maxHashtags` (`PostComposerDialog.vue:1249-1251,1519-1525`).
- Restante = limite − aviso de conteúdo (só Mastodon) − `displayLength(conteúdo)`; tipos sem legenda (stories IG/FB) retornam null (sem contador) (`PostComposerDialog.vue:1177-1192`; `ContentType.php:93-96`). Por grupo de rede usa-se o menor restante (`:1194-1200`).
- Contador visual: `<CharacterCounter>` (`PostComposerDialog.vue:3316,3363`).
- Servidor: `PostContentFitsMaxLength` sempre; `ContentFitsPlatformLimits` só quando status = scheduled|publishing (`UpdatePostRequest.php:56-68`).

### 1.3 Validação (por destino)
Front: `destinationIssues` junta, por conta, erros de mídia (aspecto Instagram, `:1570-1583`), `content_exceeds_platform` (`:1585-1593`), `hashtags_exceed_platform` (`:1596-1604`), meta incompleta (`:1606-1611`), thread indisponível/permissão do canal (`:1613-1634`), respostas de thread vazias/longas (`:1636-1669`). Botões de agendar/publicar ficam bloqueados se houver issue; rascunho nunca bloqueia (`:2043-2046`). `canSubmit` exige ≥1 conta, sem envio em curso, sem upload/crop em andamento ou falho (`:1170-1176`).
Servidor (`PostPlatformMetaRules.php`):
- Obrigatórios ao agendar/publicar (`:456-461,56`): TikTok `privacy_level` (e SELF_ONLY não combina com `brand_content_toggle`, `:604-616`); Pinterest `board_id`; YouTube título (meta.title ou 1ª linha); enquete (threads_poll) com ≥2 opções e texto como pergunta; post agendado/publicado precisa de texto ou mídia.
- Instagram reel: `audio.id` exige conta Instagram via Facebook (`:593-597`); `trial_graduation` não combina com `collaborators` (`:597`).
- Regras de campos (`:100-170`): thread_replies máx. `ThreadReplies::MAX_REPLIES`=24 (`Support/ThreadReplies.php:33`), cada resposta com texto ≤ `Post::CONTENT_MAX_LENGTH`; `title` Pinterest ≤100; `link` Pinterest url http/https ≤2048; YouTube `description` (ValidYouTubeDescription, ≤5000 bytes `:266`), `category_id` enum, `privacy_status`, `license`, `notify_subscribers`, `embeddable`, `made_for_kids` bool; `topic_tag` Threads 1-50 chars sem `.` e `&`, `#` inicial removido (`:152,271`); `link_preview` bool estrito (FB/Bluesky/LinkedIn).
- Mídia vs tipo: `ContentTypeCompatibleWithMedia` só em scheduled/publishing (`UpdatePostRequest.php:78`).

### 1.4 Opções por rede (componentes em `components/posts/editor/`)
Roteamento: `ComposerNetworkSettings.vue:112-166`. TikTok e Pinterest esperam dados "ao vivo" da conta (`ComposerLiveDataPending`, `:52-57,135`). Telegram e Facebook reel/story: sem configurações ("Telegram, Facebook reels and stories: no settings", `PostPlatformMetaRules.php:275`); verifiquei que `ComposerNetworkSettings.vue` não tem ramo Telegram nem Facebook (apenas `:112-180` listados).
- Instagram (`InstagramSettings.vue`): `is_ai_generated` (feed/reel/story, `ComposerNetworkSettings.vue:77-88`), `share_to_feed` padrão true (só reel, `InstagramSettings.vue:119`), `collaborators` até 3 usernames (feed/reel/carrossel, não story; `PostPlatformMetaRules.php:48,267`), `trial_graduation` MANUAL|SS_PERFORMANCE (só reel), `audio` {id,title,artist,cover_url,preview_url,audio_volume,video_volume 0-100} só reel e conta via Facebook (busca em `InstagramAudioController`, rota `/instagram-audio`), tags de pessoas por mídia `meta.user_tags`, capa por frame `meta.cover_offset_ms` ou imagem `meta.cover` (`:267`). Primeiro comentário: `thread_replies` com 1 resposta só texto, ≤2200 (`:58`). Feed com um único vídeo publica como Reel (`:267`).
- Threads (`ThreadsSettings.vue`, 49 linhas; oculto em ghost_post, `ComposerNetworkSettings.vue:126-130`): `topic_tag` (primeiro post do thread). Enquete `threads_poll`: `meta.poll.options` 2..Poll::MAX, cada ≤`ThreadsPoll::OPTION_MAX_LENGTH`, sem duplicatas, vazias descartadas (`:270`). Ghost post: só texto, arquiva em 24h, sem mídia/tópico/respostas (`:271`). Thread exige permissão de respostas da conta (conta antiga precisa reconectar; rascunho permitido) (`:271`).
- TikTok (`TikTokSettings.vue`): `privacy_level` (opções vindas de creator_info; fallback `publishConfig.privacyLevelOptions`, `:135-145`), SELF_ONLY desabilitado se `brand_content_toggle`; ligar branded com SELF_ONLY limpa a escolha (`:189-194`); `allow_comments` (foto e vídeo), `allow_duet`/`allow_stitch` só vídeo, forçados a false quando creator_info marca desabilitado (`:150-156,199`); `disclose` + `brand_organic_toggle` + `brand_content_toggle`; `auto_add_music` só foto; `is_aigc` só vídeo; aviso se duração do vídeo > `max_video_post_duration_sec` (`:167-174,276-284`). Regras servidor `:112-120`.
- YouTube Shorts (`YouTubeSettings.vue`): `title` (≤100, sem `<`/`>`; derivado da 1ª linha se vazio), `description`, `category_id` (padrão `Category::DEFAULT`), `privacy_status` public|unlisted|private (padrão public), `license` youtube|creativeCommon, `notify_subscribers`/`embeddable` padrão true, `made_for_kids` padrão false, `is_ai_generated`, capa `meta.cover` (`PostPlatformMetaRules.php:266`).
- Pinterest (`PinterestSettings.vue`, `PinterestBoardPicker.vue`): `board_id` obrigatório, `title` ≤100, `link`; descrição do pin = texto do post; capa de video pin `meta.cover_offset_ms` (`:264`). Quadros: `GET pinterest/accounts/{account}/boards`, criar `POST` mesma rota (`routes/app.php:205-208`).
- Facebook: apenas `link_preview` (`:272`).

### 1.5 Mídia
- Limites por tipo de conteúdo (`ContentType.php:247-420`): máx. mídias IG feed 10, reel/story 1; FB post 10, reel/story 1; TikTok vídeo 1, foto 1..35; YouTube Short 1; Threads post 10 (poll/ghost 0); Pinterest pin/video 1, carrossel 2..5; Telegram 10. Duração máx.: IG feed 60s, reel 15min, story 60s; FB post 240min, reel 90s, story 60s; Short 3min; video pin 15min; Threads 5min; TikTok 10min (`:283-300`). Tamanho imagem: IG feed/story 8MB, FB post 4MB, FB story 10MB, Pinterest 20MB, Threads 8MB, TikTok foto 20MB, Telegram 5MB; vídeo: IG feed/story 100MB, reel 300MB, FB post 10GB, FB reel/story 1GB, Short 256GB, video pin 2GB, Threads 1GB, TikTok 4GB, Telegram 20MB (`:348-400`), limitados por teto global `capToHardLimit` (`:813`). GIF aceito: só X/Bluesky/Mastodon/Discord/Telegram/LinkedIn (`:318-326`). Aspecto IG feed imagem 0.75-1.91, FB reel/story vídeo 0.5-0.6, Telegram 0.05-20 (`:449-470`). `requiresMedia` true por padrão (IG, TikTok, YouTube, Pinterest, FB reel/story); false para FB post, Threads, Telegram (`:899-915`).
- Fontes de mídia: upload (chunked `POST media/chunked`, `routes/app.php:302`), Giphy (`media/giphy/search|trending`, `:305-308`), Unsplash (`:311-314`), importações (`POST media/imports`, `GET media/imports/{import}`, `:317-320`), Google Photos (sessões, `:321-325`), Google Drive e Canva (`MediaSourceMenu.vue:34-43`), lista vinda de `page.props.mediaSources.menu` (`:179-181`). Link preview com mídia: `POST posts/link-preview` e `/media` (`routes/app.php:269-272`).
- Editor de mídia (`MediaEditorDialog` + painéis): recorte com presets por tipo (`ContentType.php:516-537`: IG feed 3:4, 4:5, 1:1, 1.91:1; TikTok vídeo/Short 9:16; TikTok foto 4:3,16:9,9:16,1:1; Pinterest 2:3,1:1; Threads 1:1,4:5,1.91:1), texto alternativo, miniatura/capa, tags de pessoas, linha do tempo de vídeo. Alt text por IA: `POST posts/ai/alt-text` (`routes/app.php:279`; body `media_id` uuid, `GenerateMediaAltTextRequest`).
- Autosave guarda referências de mídia e as descarta se passou `upload_retention_hours` (`useComposerAutosave.ts:403,437`).

### 1.6 Autosave
Local (browser storage por usuário+workspace, chave `composer.autosave`), não vai ao servidor: debounce 800ms (`useComposerAutosave.ts:24,337-361`), grava no `flush` e ao destruir o escopo. Snapshot v1: `content`, `overrides`, `accountIds`, `media`, `labelIds`, `scheduleMode`, `scheduledAt` (UTC) (`:80-92`). Ativo só em post novo (`!initialPost && !postId && !initialDraft`, `PostComposerDialog.vue:2128`). Diálogo "retomar post inacabado" (`ResumeUnfinishedPostDialog`); inacabado = texto não vazio, conta ainda existente, ou mídia dentro da retenção (`:416-442`); sidebar marca botão Novo via `useHasUnfinishedPost` (`:446-460`). Ao enviar, `autosave.flush()` (`PostComposerDialog.vue:2063`) e `unsavedChanges.markSaved()`. Guarda de alterações não salvas: `ComposerDiscardDialog`, `useUnsavedChanges`.

### 1.7 Agendamento, fila, recorrência
- Modos (`PostComposerDialog.vue`): `now`, `next`, `top`, `custom`. `next`/`top` = fila do canal (envia `queue`); `custom` = `scheduled_at` ISO UTC (+ `queue_slot` se o horário inicial era slot de fila, `:2056-2060`). Fila bloqueada se algum canal não tem horários (`accountsWithoutSlots`, `:980-985`), forçando `custom` (`:1004-1008`). Ação padrão do usuário (`defaultPostAction`) pré-seleciona next/top (`:990-1000`). Aprovação obrigatória remove `now` e força `next`/`custom` (`:1011-1017,1824`). Mudança de modo `custom` abre o `ComposerSchedulePicker` (`:2118-2122`).
- Regras servidor: `scheduled_at` obrigatório se scheduled e sem fila e (sem data prévia ou no passado); `after:now` quando scheduled (`PostStatusRules.php:71-98`). `queue` enum `next|top` (`QueuePosition.php:9-10`), proibido sem status scheduled e junto de `scheduled_at` (`:105-113`). `queue_slot` instante ISO de slot livre, recusado se ocupado ou retido por aprovação (`:22`).
- Endpoints: slots livres da fila `GET channels/{account}/queue/slots`; slots ocupados no compositor `GET posts/composer/accounts/{account}/taken-slots`; dados por conta `GET posts/composer/accounts/{account}`; dados vivos `GET posts/composer/live` (`routes/app.php:253-255`); reagendar `PUT posts/{post}/schedule` (`:260`).
- Recorrência: `PATCH|DELETE posts/{post}/recurrence`. Campos: `interval` 1..365, `frequency` day|week|month|year, `times` 1..100 (`UpdatePostRecurrenceRequest.php:22-24,44-48`, `RecurrenceFrequency.php:12-15`). Só post `scheduled` com `scheduled_at`; `interval*times` não pode passar de `PostingSchedule::MAX_INSTANT` (`:58-77`). Autorização: `update` do post + `publishDirectly` do workspace (`:26-36`), logo usuário que exige aprovação não cria recorrência.
- Status do post: draft, pending_approval, scheduled, publishing, published, failed (`Status.php:9-14`). Edição bloqueada em published/failed/publishing; exclusão idem salvo post apagado na rede (`PostStatusRules.php:31-61`).

### 1.8 Aprovação
- Quem exige: membro com `requires_approval` e não admin (`HasWorkspace.php:119-139`). `publishDirectly`/`approvePosts` = pode publicar direto (`WorkspacePolicy.php:76-84`).
- Aprovar `PUT posts/{post}/approve` (body `publish_now` ou `scheduled_at`; senão mantém fila/horário do autor; se horário passou, erro `time_passed`) (`ApprovePost.php:27-45`); rejeitar `PUT posts/{post}/reject` (`PostApprovalController.php:23-30`). Policy `approve`: workspace igual e `approvePosts` (`PostPolicy.php:81-88`). Post pendente é invisível (404) para quem não aprova e não é o solicitante (`:94-105`). Excluir: exige `createPost`, e se exige aprovação só o autor ou o solicitante de post pendente (`:47-66`). Salvar nunca tira post de revisão (`PostComposerDialog.vue:2048-2051`). Decisões: `ApprovalDecision` approved|rejected; notificações `NotifyApprovalRequested/Decision`.

### 1.9 Labels, assinaturas, templates, notas, IA
- Labels: `label_ids` no post; `PATCH posts/{post}/labels` (`routes/app.php:263`). CRUD: `name` ≤255, `color` `#RRGGBB` (`LabelRequestRules.php`), API `/labels`, tela `pages/labels/Index.vue`.
- Assinaturas: `name` ≤255, `content` obrigatório (`SignatureRequestRules.php`); CRUD em `settings/workspace/signatures` (`routes/app.php:297-300`) e `/signatures` na API.
- Templates: `PostTemplateController`/`PostTemplatePickerController`; campos `emoji` ≤16, `title` ≤120, `description` ≤255, `body` ≤10000, `visibility` personal|team (`Store/Update` PostTemplate requests; `Visibility.php`). Painel `ComposerTemplatesPanel.vue` busca com `search` (`:61-62`) e exclui via DELETE (`:190-196`). (Rota exata do picker não verificada.)
- Notas por post: `GET/POST posts/{post}/notes`, `GET/PUT/DELETE .../notes/{note}`, `PUT/DELETE .../reactions`, menções `GET .../notes/mentionables` (`routes/app.php:283-289`); `body` obrigatório ≤2000 (StorePostNoteRequest). Componentes `PostNotesPanel`, `PostNoteMention`, `PostNoteReactions`.
- Duplicar: `POST posts/{post}/duplicate` (`:268`). Grupo do post: `GET posts/{post}/group` (`:266`).
- IA de texto: `POST posts/ai/assist`; `mode` generate|regenerate|rephrase|shorten|expand|more_casual|more_formal (`PostAssistantMode.php:9-15`); `prompt` ≤10000 (`AiPromptRules.php:15`); envia `current_content`, `previous_content`, `platform`, `content_type`, `social_account_id` (`AssistPostContentRequest.php`). O limite passado à IA é o da rede mais restritiva do grupo (`PostComposerDialog.vue:1141-1160`). Geração de ideias: `IdeaGenerateController`.
- Preferências do usuário gravadas pelo composer: `updatePreferences` via PATCH (`PostComposerDialog.vue:1038`); últimas contas usadas (`useLastUsedAccounts`).

> Nota: citações de linha do `PostComposerDialog.vue` na seção 1 foram colhidas de trechos lidos por faixa; onde cito um número isolado (ex.: `:2128`, `:1170-1176`) ele é aproximado em poucas linhas. Os arquivos de regras (PHP) têm linhas exatas.

## 2. Calendário, quadro de posts e quadro de ideias (TryPost)

### 2.1 Calendário (`pages/posts/Calendar.vue`, props em `app/Actions/Post/BuildCalendarPageProps.php`)
- Rotas: geral `GET schedule/calendar/{view?}` (`routes/app.php:248-250`), por canal `GET channels/{account}/calendar/{view?}` (`:225-227`).
- Visões: `days` (3 dias, `DAYS_SPAN=3`), `week`, `month`; padrão `week` se inválida (`BuildCalendarPageProps.php:26-30,41`; `Calendar.vue:103,164`). Parâmetros de navegação: `day`, `week`, `month` (YYYY-MM-DD); semana começa conforme `user.week_starts_on` (`:46-52`).
- Filtros: `status` all|drafts|scheduled|sent (`:30`), canais, labels (`label_ids`), "sem label" (`untagged`) via `PublishFilters::fromRequest` (`:38-43`); fuso de exibição `displayTimezone` (seletor com `Timezone::options()`, `:109-110`).
- Que posts aparecem: publicados/falhos (`SENT_STATUSES`) por `published_at` dentro do intervalo; os demais por `scheduled_at` (`:78-86`). Cards agrupados por dia no fuso de exibição, ordenados por `calendar_at` (`:90-97`). Rascunhos pendentes de aprovação só aparecem para o solicitante ou quem aprova (`visiblePendingApprovalsFor`, `:68-70`; `PostPolicy.php:94-105`).
- Rascunhos sem data: só com `?undated=1`; paginação por scroll (`undated_page`), ordem created_at desc, tamanho `config('app.pagination.default')` (`:116-126`).
- Slots da fila (horários livres de postagem) vêm sob demanda (`slots`, prop opcional) e só se não há filtro de label e status é all|scheduled (`:128-148`); lógica em `BuildQueueTimeline`.
- Ações: criar post a partir de dia/slot, abrir card, excluir (`destroyPost.url`, `Calendar.vue:128`), arrastar card para outro dia/slot (reagendar; dica `calendar.reschedule.drag_hint`, `:776-777`; estado `calendarDrag.draggingPostId` `:528`). Reagendar: `PUT posts/{post}/schedule` com `action` = draft|publish_now|queue_next|queue_top|reschedule (`ScheduleAction.php:11-15`); `reschedule` exige `scheduled_at` presente, `after:now`, `before:2038-01-19`, e `queue_slot` bool opcional (`UpdatePostScheduleRequest.php:25-35`). Em `publish_now`, post em status que bloqueia edição é ignorado (`PostScheduleController.php:35`). Erros: `calendar.reschedule.errors.past|too_far` (`:46-49`).
- Estado vazio sem canais: links para configurações/grade do canal (`Calendar.vue:651,686`).

### 2.2 Quadro de posts (`pages/posts/Board.vue`, `BuildBoardPageProps.php`)
- Rotas: `GET schedule/board` (`routes/app.php:251`), `GET channels/{account}/board` (`:228`).
- Agrupamento `group` = status|tag|channel (por canal, `channel` removido) (`BuildBoardPageProps.php:25,98-107`). Colunas por status: draft, approvals, scheduled, published, failed (`:27`); por tag: uma coluna por label (+ "untagged") (`:129-150`); por canal: uma por conta. Sem canais conectados: sem colunas, estado `posts.board.no_columns` (`Board.vue:313-315`).
- Cada coluna é carregada diferida com paginação por scroll (`Inertia::scroll(...)->defer()`, `:75-77`); filtros: canal, labels, untagged (`:61-64`). Ações do card (aprovar, rejeitar, labels, excluir) recarregam todas as colunas pela 1ª página (`Board.vue:83-87,132-139`).
- Verifiquei por busca que `Board.vue` não tem nenhuma ocorrência de drag/sortable (contagem 0): o quadro de posts não permite arrastar entre colunas.
- Atualização em tempo real: recarrega colunas quando chega rajada de eventos de post (`Board.vue:163-165`).

### 2.3 Página de publicação (aba Fila/Rascunhos/Enviados/Aprovações)
`BuildPublishPageProps` define abas `queue|drafts|sent|approvals` e janela de fila entre 14 e 90 dias (`:37-47`); página `pages/publish/Index.vue` e grade por canal `channels/{account}/grid`. (Detalhes de UI não lidos.)

### 2.4 Quadro de ideias (`pages/create/Ideas.vue`, 723 linhas, lido só por grep)
- Rotas web: `GET create/ideas`, `create/ideas/new`, `create/ideas/{idea}`, `POST create/ideas`, `PUT create/ideas/{idea}`, `DELETE create/ideas` (em lote), gerar `POST create/ideas/generate` com `throttle:10,1` (`routes/app.php:358-364`); etapas (colunas): `POST create/idea-stages`, `PUT .../order`, `PUT/DELETE .../{ideaStage}` (`:353-356`). API: `/ideas`, `/ideas/{idea}/duplicate`, `/ideas/{idea}/move`, `/idea-stages` (`routes/api.php:79-93`).
- Campos da ideia: `title` ≤255 (nulo ok), `body` ≤10000, `idea_stage_id`, `media_ids` ≤ `Idea::MAX_MEDIA`=10, `label_ids` (`IdeaRequestRules.php:34-52`; `Idea.php:24`). Etapa: `name` obrigatório ≤60; reordenar com `stage_ids` uuid[] (`:101,119-120`).
- Mover (`PUT ideas/{idea}/move`): `idea_stage_id`, `idea_ids` uuid distintos até `MAX_BATCH`=500, `after_idea_id` (posição) (`MoveIdeaRequest.php:28-35`). Exclusão em lote até 500 (`IdeaRequestRules.php:141-142`).
- Gerar com IA: `business` ≤1000 e `audience` ≤1000 obrigatórios, `notes` ≤10000 (`GenerateIdeaRequest.php:24-26`).
- Filtros da lista: `view`, `stage`, `stages[]`, `labels[]`, `untagged`, `unassigned` (`IdeaRequestRules.php:152-181`). Ações no front: criar na etapa, arrastar entre etapas (`move.url`, `Ideas.vue:296-297`), reordenar etapas (`:357-358`), criar/renomear/excluir etapa (`:393,411,459`), duplicar (`:530`), excluir/ excluir em lote (`:485,543`), atualizar (`:518`).

## 3. Construtor e lista de automações do OpenReply

Aviso de escopo: o OpenReply é somente Instagram (comentário para DM). Busca por tiktok|facebook|youtube|pinterest|telegram|threads em `prisma/schema.prisma` achou apenas um comentário sobre `graph.facebook.com` (`schema.prisma:153`); não há suporte às demais redes. "Automações" são chamadas "Campaigns" na UI.

### 3.1 Rotas de tela
`app/(dashboard)/automations/page.tsx:1-5` redireciona para `/campaigns`; `automations/new` redireciona para `/campaigns/new` (`new/page.tsx`). Telas reais: `campaigns/page.tsx` (lista, 623 linhas), `campaigns/new`, `campaigns/[id]` (detalhe, 422), `campaigns/[id]/edit`, `campaigns/import` (CSV, 159). Construtor: `components/campaign-builder.tsx` (1035 linhas), modos `new` e `edit` (`:138-141`).

### 3.2 Campos do construtor (estado em `campaign-builder.tsx:143-186`)
- `name` (≤100; vazio vira "Campaign for @usuario" `:406`), conta Instagram (`instagramAccountId`), `isActive`.
- Gatilho de post (`triggerScope`): `specific` (escolhe post/reel via `PostPicker`, que sinaliza posts já usados por outra campanha `post-picker.tsx:31`), `any` (`matchAnyPost`), `next` (`pendingNextReel`: sem post, um cron associa quando sair o próximo reel; `route.ts:365-367`; `lib/automation/attach-next-reel.ts`). Só o gatilho `specific` grava `postId`/`postUrl` (`route.ts:359-361`).
- Palavras-chave (`matchMode` specific|any): `KeywordInput`, máx. 10 (`keyword-input.tsx:15,26`), Enter ou vírgula adiciona; `wholeWordMatch` padrão true; `matchAnyWord` zera as palavras (`route.ts:368`).
- `dmTriggerEnabled` (bool), `dmMessage` (obrigatório ≤1000; botão insere `{link}` se ausente `:388`).
- DM de abertura: `openingDmEnabled` + `openingDmMessage` ≤1000 + `openingDmButtonLabel` ≤64 (padrão "Send link"); ambos obrigatórios se ligado (`:400-401`).
- Resposta pública: `publicReplyEnabled` + lista `publicReplyMessages` (até 10, cada ≤1000; vazias filtradas, `route.ts:54-58,116`; `campaign-builder.tsx:422`).
- Links rastreados: `trackedDestinationUrl` (URL ou vazio) + `linkButtonLabel` (≤20, padrão "Open link") e segundo link `secondaryDestinationUrl` + `secondaryButtonLabel` (≤20) (`:60-69`).
- Exigir seguir: `requireFollow`, `followPromptMessage` ≤1000, `followPromptButtonLabel` ≤20 (padrão "i'm following").
- Follow-up: `followUpEnabled`, `followUpMessage` ≤1000, `followUpDelayMinutes` inteiro 0..1440 (`route.ts:51`); mensagem "enviado X min após o clique" (`:986`).
- Pré-visualização `previewTab` (dm etc., `campaign-preview.tsx`). Importação CSV: fila em localStorage; após salvar cada linha avança para a próxima; "pular linha" (`:361-380,452-470`).

### 3.3 Validações
- Cliente (`campaign-builder.tsx:392-402`): conta conectada; post escolhido se `specific`; ≥1 palavra se não "qualquer palavra"; `dmMessage` não vazia; DM de abertura com mensagem e rótulo.
- Servidor (zod, `app/api/automations/route.ts:27-90`): `name` 1..100, `goal` ≤120, `keywords` até 10 itens de 1..50 chars, `dmMessage` 1..1000, `postUrl` URL; refinamentos: precisa de post OU qualquer post OU próximo reel (`:74-77`); palavra-chave ou matchAnyWord (`:79-82`); abertura exige mensagem e rótulo (`:84-91`). Erros 400 `Invalid input` e a UI mostra `campo: mensagem` do primeiro `fieldErrors` (`campaign-builder.tsx:495-507`). 400 "Connect Instagram before creating campaigns" sem conta (`route.ts:350-355`).
- Permissão: criar/editar/excluir só OWNER/ADMIN (`canManageWorkspace`, `lib/workspace-access.ts:26-28`; mensagens 403 em `route.ts:299,448,579`); sem sessão 401.

### 3.4 Endpoints
`GET /api/automations?instagramAccountId=` (lista com analytics, `route.ts:134-150`), `POST /api/automations` (201), `PATCH /api/automations?id=` (inclui `reportShareEnabled`, `route.ts:119`), `DELETE /api/automations?id=`, `POST /api/automations/duplicate?id=` (`campaigns/page.tsx:248`), `/api/automations/import` (CSV), `GET /api/instagram/posts?instagramAccountId=&limit=50` (seletor), `GET /api/instagram/accounts`, `GET /api/dashboard/stats`, API pública `app/api/v1/campaigns`.

### 3.5 Lista (`campaigns/page.tsx`)
Filtro de status all|active|paused (`:322-335`), busca por nome, palavra-chave ou mensagem (`:321`), contagem "X de Y" (`:288`). Cartão: miniatura (prévia de vídeo em modal para reel, `:383-411,585-607`), nome, selos Ativa/Pausada, "Aguardando próximo reel", "Follow gate", "2 links" (`:433-447`), mensagem da DM, métricas runs, CTR, enviados, ignorados, falhos, cliques (`:477-490`). Ações: copiar URL do reel, ativar/pausar (PATCH `isActive`, `:204`), duplicar, excluir com confirmação (`:233-235`), importar CSV, nova campanha. Estado vazio com CTA (`:346-354`).

## 4. Inbox, logs, links e relatório público (OpenReply)

### 4.1 Inbox (`app/(dashboard)/inbox/page.tsx`, 424 linhas)
Conversas de DM do Instagram da conta selecionada (`AccountSelect`); lista e thread por polling a cada 12s (`POLL_MS`, `:21,144,189`); cache cliente de 60s para abrir rápido (`:22-26`). Meta expõe só as 20 mensagens mais recentes por thread (`:5-9`). Envio: textarea, Enter envia, Shift+Enter quebra linha (`:259-262`), mensagem otimista com rollback e restauração do rascunho em erro (`:222-253`); janela de 24h do Instagram: o erro da Meta é mostrado literalmente (`:8-10`). Endpoints: `GET /api/instagram/conversations?instagramAccountId=` (401 sem sessão; 400 "Instagram account not connected."; 500 erro), `GET /api/instagram/conversations/{id}?instagramAccountId=`, `POST /api/instagram/conversations` body `{instagramAccountId, recipientId, text}` (400 se faltar destinatário/texto; 502 falha da Meta) (`route.ts:29-162`). Estados: lista vazia "No conversations yet.", erro de carga, thread com falha parcial (`:294-361`). Não verifiquei restrição de papel no POST.

### 4.2 Logs (`logs/page.tsx`, `app/api/logs/route.ts`)
Tabela de execuções (`DmLog`). Filtros de status na UI: ALL, SENT, FAILED, PENDING, SKIPPED_RATE_LIMIT, SKIPPED_PLAN_LIMIT, SKIPPED_DEDUP (`:33-41`; o enum ainda tem SKIPPED_NO_MATCH, `schema.prisma:391-399`, sem botão de filtro); filtro de conta; paginação 20 por página (`limit` máx. 50, `route.ts:15-22`), ordem createdAt desc, inclui nome/keywords da campanha e @conta (`:44-54`). Campos do log: comentarista, texto, comentário id, palavra casada, status, tentativas, `dmSentAt`, `errorMessage`, `publicReplySentAt/Error`, flags de entrega não confirmada (`schema.prisma:243-270`). Único por (`automationId`,`commentId`) (`:271`). Badge de status em `components/status-badge.tsx`. Somente leitura; escopo por workspace; 401 sem sessão.

### 4.3 Links rastreados
Modelo `TrackedLink` (`slug` único, `label`, `destinationUrl`, `position` = botão da DM) e `LinkClick` (`ipHash`, `recipientHash` do `?r=`, userAgent, referrer) (`schema.prisma:294-330`). Redirecionamento público `GET /r/{slug}` (`app/r/[slug]/route.ts:13-52`): slug inexistente redireciona 302 para `/`; senão registra o clique e redireciona 302 ao destino. Cliques contados uma vez por destinatário, ou por IP se não houver `r` (`schema.prisma:306-308`). Não há tela própria de links: aparecem no detalhe da campanha (`campaigns/[id]/page.tsx:153-154,254-264`) e como cliques/CTR na lista.

### 4.4 Relatório público (`app/reports/[shareSlug]/page.tsx`, `lib/reports/data.ts`)
Página sem login, `robots: noindex,nofollow` (`:53,60`), somente leitura. Só abre se `reportShareSlug` bate e `reportShareEnabled` é true (padrão true, `schema.prisma:226-227`; `data.ts:33-40`); caso contrário `notFound()` (`page.tsx:70`). Slug = 9 bytes aleatórios base64url (`lib/reports/share.ts`), URL `/reports/{slug}`. Conteúdo: nome/estado da campanha, workspace, data de geração, KPIs DMs enviadas, ignoradas, falhas, cliques, CTR, gráfico "Last 7 Days" (enviados x cliques por dia), última entrega, "Top Keywords" (`page.tsx:129-213`). Ativar/desativar via `PATCH /api/automations` `reportShareEnabled`. Rótulo "Powered by OpenReply" fixo; `isReportBranded()` retorna false.

## 5. Configurações de publicação do TryPost (por canal)

Tela `pages/channels/Settings.vue` (266 linhas; lida só por grep). Props: `channel`, `schedule`, `timezones`, `otherChannels` (`:16-20`). Rota `GET channels/{account}/settings` (`routes/app.php:233`).
- Campos do horário de postagem (`UpdatePostingScheduleRequest.php`): `timezone` obrigatório (`timezone:all`); `posting_goal` inteiro 1..`PostingSchedule::MAX_GOAL` ou nulo; `posting_schedule` array de exatamente 7 itens: `day` 0..6 distinto, `enabled` bool, `times` array (`max` = `MAX_TIMES_PER_DAY`) de `H:i` únicos no dia. Salva via `PUT channels/{account}/posting-schedule` (`Settings.vue:101`).
- Gerar automaticamente: `POST channels/{account}/posting-schedule/generate` com `mode` goal|recommended e `goal` 1..MAX_GOAL opcional (`GeneratePostingScheduleRequest.php`; `Settings.vue:135`).
- Copiar de outro canal: `POST channels/{account}/posting-schedule/copy` com `from` uuid (`CopyPostingScheduleRequest.php`; `Settings.vue:126`); lista `otherChannels`.
- Atualização otimista com fila serial de requisições e retorno ao estado confirmado em erro (`Settings.vue:30-37`).
- Permissão: `manageAccounts` do workspace = admin (`ChannelPostingScheduleController.php:47-51`; `WorkspacePolicy.php` manageAccounts=isAdmin).
- Fila do canal: slots livres `GET channels/{account}/queue/slots`; reordenar `PUT channels/{account}/queue/order`; mover post para slot `PUT channels/{account}/queue/slot` (`routes/app.php:236-237`, `api.php:139-145`); requests `ReorderChannelQueueRequest`, `MoveChannelPostToQueueSlotRequest` (campos não lidos).
- Outras telas relacionadas (não lidas a fundo): ordenação de canais `PUT settings/workspace/channels/order` e lista `settings/workspace/channels` (`routes/app.php:221-222`), conexão/desconexão de canais (`:143-158`, DELETE `channels/{account}` exige admin conforme `manageAccounts`), Labels (`pages/labels/Index.vue`), Assinaturas (`pages/signatures/Index.vue`), Webhooks (`pages/webhooks/*`, `manageWebhooks`=admin), Repurposes (`manageRepurposes`=publishDirectly).

## O que NÃO li
- `PostComposerDialog.vue` (3860 linhas) só por grep/faixas: layout visual, atalhos, fluxos de "salvar e conectar Facebook"/"salvar e reconectar", painel de pré-visualização (`components/posts/previews/*`), `usePostComposition.ts` (materialização do payload), `useComposerData.ts`.
- Corpo dos componentes `InstagramSettings.vue` (só estado/regras), `TikTokSettings.vue`, `YouTubeSettings.vue`, `PinterestSettings.vue`, `ThreadRepliesField.vue`; valores de `Poll::MAX_OPTIONS`, `ThreadsPoll::OPTION_MAX_LENGTH`, `Category::DEFAULT`, `PostingSchedule::MAX_*`; regras de `ContentFitsPlatformLimits` e `ContentTypeCompatibleWithMedia` (só citadas).
- Rota exata de `PostTemplateController`/picker e `InstagramAudioController`; `PostAiAssistantController` (resposta); `StorePostNoteRequest` por arquivo (campo `body` ≤2000 visto no grep).
- `Calendar.vue` (787 linhas) e `Board.vue`/`Ideas.vue` apenas por grep: interações de arrastar no calendário, menus de card; `PostCardResource`, `PublishFilters`, `BuildQueueTimeline`, `pages/publish/Index.vue`, `channels/Grid.vue`.
- Detalhe do TryPost: Requests de reordenar fila/mover slot; telas de Webhooks, Labels, Assinaturas, Canais (workspace) e conexão de redes (OAuth Telegram/Instagram etc.).
- OpenReply: corpo de `campaign-builder.tsx` além do estado/validação/submit (JSX, prévia), `campaigns/[id]/page.tsx`, `campaigns/import/page.tsx`, `/api/automations/import` e `duplicate`, `PATCH`/`DELETE` internos, planos/limites (`SKIPPED_PLAN_LIMIT`), worker de envio, `lib/tracking/*`, rota `/api/instagram/conversations/[id]`.

### Adendo (valores confirmados no fim)
`PostingSchedule::MAX_TIMES_PER_DAY`=4 e `MAX_GOAL`=28 (`T/app/Support/PostingSchedule.php:19,21`). Reordenar fila: `post_ids` uuid distintos até 500 (`ReorderChannelQueueRequest.php`); mover para slot: `post_id` uuid + `slot_at` date (`MoveChannelPostToQueueSlotRequest.php`). Esses valores já não estão mais na lista "não li" acima.
