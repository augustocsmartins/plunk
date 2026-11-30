# Etapa 3 — progresso da tarefa 2 (esquema e migração)

## Feito
- Migração `20261130120000_add_instagram_workflows` e `schema.prisma`: `WorkflowVersion`, `InstagramAutomationChannel`, `InstagramNextReelBinding`, `DmLog`, `PostbackDelivery`, `TrackedLink`, `LinkClick`, `InstagramSendOperation`, `InstagramLastInteraction`, `InstagramAdMediaMapping`; `SocialAccount.webhookSubscriptionRevision` (0 = legado).
- Enums: gatilho `INSTAGRAM`; passos `INSTAGRAM_DM`, `INSTAGRAM_PUBLIC_REPLY`, `INSTAGRAM_FOLLOW_GATE`.
- `WorkflowExecution`: `contactId` opcional, novos campos sociais, `CHECK` (contato ou conta+usuário), `UNIQUE(workflowId, sourceEventKey)`, índice de retomada. Gatilhos no banco: conta no Workspace do workflow; versão do mesmo workflow (execução, passo, ponteiro publicado).
- Linhas existentes continuam válidas (verificado em banco no estado da etapa 2 com execução ativa). Versões só para workflows INSTAGRAM; e-mail e WhatsApp sem mudança de comportamento.
- `InstagramSendOperation` usa FKs `SET NULL`: a chave `private-reply:<id profissional>:<comentário>` (única global) sobrevive a exclusão de workflow, conta e Workspace.
- DmLog/TrackedLink/LinkClick usam FK composta (id, workspaceId) para workflow e conta: bloqueia mistura de Workspaces.
- Teste: `apps/api/src/__tests__/integration/instagram-workflow-schema.test.ts`; `test/helpers/database.ts` ganhou as tabelas sem FK em cascata.

## Pontos de TypeScript afetados por `contactId` opcional
- `ActivityService.ts` (3 linhas): `contactId ?? undefined`.
- `WorkflowExecutionService.ts`: `requireContact()` nas 3 entradas do motor de e-mail/WhatsApp (lança erro se não houver contato) e `contact?.email` na notificação de falha.
- `WorkflowService.getExecution`: retorno com `contact` anulável (o tipo `WorkflowExecutionWithDetails` em `packages/types` não foi editado; a tarefa 1 deve torná-lo anulável).
- Web: `workflow-steps/shared.tsx` (rótulos dos novos passos) e `WorkflowBuilder.tsx` (cast exclui `INSTAGRAM_*` até o schema compartilhado da tarefa 1 aceitá-los).
- Não tratados (sem erro de tsc, mas assumem contato): demais leituras de `execution.contact` em serviços/controllers; ficam para as tarefas 5 e 6.

# Etapa 3 — tarefas 1/3 (revisão) e 5 (versões e execução sem contato)

## Revisão das tarefas 1 e 3
- Suíte e tsc passaram. Correção: `SocialAccountService.connect` agora grava `webhookSubscriptionRevision` junto com `webhookSubscribed` (antes contas novas ficavam com revisão 0 e eram reassinadas na primeira manutenção).
- `WorkflowExecutionWithDetails.contact` agora é `{id,email} | null` (packages/types).
- Manutenção confere: revisão atual 2; legado 0 entra na fila mesmo com `webhookSubscribed=true`.

## Tarefa 5 (só gatilho INSTAGRAM; e-mail/WhatsApp sem alteração de contrato)
- `WorkflowVersionService` (novo): `publish` (transação RepeatableRead + `FOR UPDATE`; cópias imutáveis de passos e transições; ponteiro `publishedVersionId`; 409 em conflito de serialização), `assertStepType`, `assertTriggerChange`, `validateSocialGraph`. Rota `POST /workflows/:id/publish`.
- `WorkflowService`: leitura, contagem, ordenação por passos (SQL), duplicação, passos/transições filtram `workflowVersionId: null`; cópias publicadas dão 404 nas rotas de edição; Instagram não bloqueia edição do rascunho com execuções ativas; não habilita sem publicar; início manual recusado; tipo do gatilho não troca.
- `WorkflowEntryService.enterSocial`: entrada sem contato, versão fixada, `UNIQUE(workflowId, sourceEventKey)` => `duplicate-event`.
- `WorkflowExecutionService`: passo precisa ser da versão da execução; caminho sem contato (TRIGGER/EXIT; demais passos via `WorkflowExecutionService.contactlessStepRunner`, a registrar nas tarefas 6/7); `handleEvent` ignora execuções sem contato; notificação de falha usa `networkUsername`.
- Testes: `apps/api/src/services/__tests__/WorkflowVersionService.test.ts` (17). Escritos junto da implementação, não antes (limitação deste agente).

## Gancho para a tarefa 10 (dentro da transação de publicação)
`WorkflowVersionService.registerPublishHook(hook)`; `hook(tx, ctx): Promise<void>`, ctx = `{workspaceId, workflowId, versionId, versionNumber, socialAccountId, steps: [{draftStepId, publishedStepId, type, config}], links: [{publishedStepId, label, url}]}`. Registro previsto:
`registerPublishHook((tx, c) => createInstagramTrackedLinks(tx, {workspaceId: c.workspaceId, workflowId: c.workflowId, workflowVersionId: c.versionId, socialAccountId: c.socialAccountId, links: c.links}).then(() => undefined))`. Exceção no gancho desfaz a publicação. O gancho ainda NÃO está registrado em lugar nenhum (registrar no app/worker ao aplicar a tarefa 10; o proprietário da tarefa 4 pode ser consultado dentro do gancho com `getInstagramAutomationOwner(tx, scope, purpose)`).

# Etapa 3 — integração das tarefas 4/10 e tarefa 7 (envio protegido)

## Integração 4 e 10
- `SocialAccountService`: mesclado a mão. Mantém `webhookSubscriptionRevision` na conexão e acrescenta `automation` no DTO, `setAutomation` e `disconnect` pela titularidade. `InstagramAutomationOwnership` ganhou `lockInstagramIdentity` exportada e uma correção de tipo (narrowing a `never`).
- Gancho de publicação registrado em `app/socialRouting.ts` (`registerSocialPublishHooks`, chamado em `app.ts`): `createInstagramTrackedLinks` na transação de publicação. O controller `TrackedLinks` continua para a tarefa 15.

## Tarefa 7 — API exportada (para 8, 9, 11)
Arquivos: `services/social/{InstagramSendPolicy,InstagramSendService}.ts`, `jobs/instagram-send-processor.ts`; migração `20261130130000_add_instagram_send_protection` (colunas `payload`, `ownerEpoch`, `holdUntil`, `providerMessageId` + índice por conta/reserva).
- `enqueueInstagramSend({kind, idempotencyKey, workspaceId, socialAccountId, ownerEpoch, workflowId?, workflowExecutionId?, recipientId?, commentId?, content?|message?, commentAt?, scheduledFor?, holdMs?}, {now?, db?})` => `{status:'created'|'existing', operation} | {status:'not-owner'}`. Confere titularidade e época no mesmo transação. Chave de resposta privada: `instagramPrivateReplyKey(platformUserId, commentId)`; qualquer outra chave é do chamador (DM: execução+passo; inbox: conta+conversa+conteúdo). `content` já renderizado. `recipientId` é obrigatório em PRIVATE_REPLY (autor do comentário) e DM.
- `processInstagramSend(id, deps?)` => `sent | rescheduled | failed | uncertain | cancelled | skipped`. É o único caminho até a Meta. Para o inbox, chamar logo após enfileirar. Terminais: `INSTAGRAM_SEND_TERMINAL_STATUSES` (SENT, FAILED, UNCERTAIN, CANCELLED); a tarefa 8 avança o grafo lendo `getInstagramSendOperation(id)`.
- Fila: `jobs/instagram-send-processor.ts` exporta `INSTAGRAM_SEND_QUEUE`, `createInstagramSendWorker`, `wakeInstagramSend(queue, op)`, `runInstagramSendSweep`, `INSTAGRAM_SEND_SWEEP_JOB`/`SCHEDULER_ID`/`EVERY_MS` (30 s). **Tarefa 15**: registrar o worker e o scheduler fixo do sweep. Jobs com `attempts: 1`.
- Regras: reserva sob lock da identidade profissional (tentativa gravada antes da chamada); timeout do adaptador = prazo restante de `reservedAt + 10 s`; reserva vencida => `UNCERTAIN` (nunca reenvia); sucesso persistido também repara UNCERTAIN por vencimento/drenagem; incerto (5xx, timeout, rede, qualquer erro não do adaptador) bloqueia; só `RATE_LIMITED` é rejeição transitória (3 tentativas, 5 e 15 min, pausa de conta de 15 min + jitter ate 2 min); template de links rejeitado => uma tentativa em texto; teto de 750 reservas privadas na hora móvel (a 751ª espera a saída da mais antiga); pausa de 30 min após 3 destinatários distintos com recusa de thread em 10 min sem entrega entre eles (só bloqueia resposta privada); janela de 7 dias da resposta privada (`commentAt`) e de 24 h para DM (`InstagramLastInteraction`; `kind` seen/read/messaging_seen não abre a janela, **a tarefa 6 deve gravar `kind` assim**); hold de até 24 h (`holdUntil`), vencido vira FAILED `HOLD_EXPIRED`; execução CANCELLED cancela; `DmLog` reivindicado como no OpenReply `claimCommentDelivery`.
- Opcional novo: `INSTAGRAM_PRIVATE_REPLY_MAX_PER_HOUR` (espaçamento; nos 3 arquivos de env).

## Regras do OpenReply não portadas literalmente
- Redis (contadores, slots, `held`) substituído por Postgres (hora móvel exata, em vez de TTL de 1 h; espera até a saída da reserva mais antiga, em vez de 30 min x 3). `MAX_HELD_REQUEUE_ATTEMPTS` (48) e slot por comentário (`duplicate`) substituídos por `holdUntil` de 24 h e pela chave idempotente única.
- Rate limit também pausa respostas públicas e DMs da conta (no OpenReply só pausava DM de comentário). Decisão conservadora; ajustar se a pausa pública atrapalhar.
- Vetor de 45 min não gera quarta tentativa. Erros Zernio e `hasLegacyUnconfirmedDelivery` não se aplicam (sem legado). `SKIPPED_RATE_LIMIT` do `DmLog` não é usado: hold vencido vira `FAILED`/`HOLD_EXPIRED`.
- `TOKEN_REJECTED` falha a operação, mas não marca a conta com erro (a manutenção verifica o token).

# Etapa 3 — revisão das tarefas 6 e 12 e tarefa 8 (passos Instagram no motor)

## Revisão 6 e 12
- Matcher conferido contra `openreply/lib/utils/keyword-matcher.ts`: fiel (Unicode, árabe, O/0 só em código numérico). Sem escape de regex no port, mas a palavra já passa por `stripSpecialCharacters` (só letras, números, marcas, espaço).
- Leitura (`SEEN`) não é gravada em `InstagramLastInteraction` (`recordInteraction` ignora COMMENT e SEEN). Decisão mantida: a tabela guarda uma linha por pessoa, então gravar `seen` por cima de uma DM real fecharia a janela de 24 h indevidamente. Se a tarefa 7 precisar da linha `seen`, gravar só com `createMany skipDuplicates`.
- Falha única encontrada na suíte: `InstagramWorkflowForm.test.tsx` (4 testes) por `dist` de `@plunk/shared` desatualizado (sem `InstagramWorkflowSchemas.draft`); resolvido com `yarn build --filter=@plunk/shared...`. tsc do web: erro TS7022 em `readDraft` (`edge`/`step` sem tipo); corrigido com anotações.
- E-mail/WhatsApp: sem mudança de contrato; testes existentes não alterados.

## Tarefa 8
Arquivos: `services/social/InstagramWorkflowSteps.ts` (runner + `registerInstagramWorkflowSteps`, registrado em `createWorkflowWorker`), `InstagramWorkflowSignals.ts` (taps, leitura, fallback, rechecagem, `sweepInstagramWorkflows`), `__tests__/InstagramWorkflowSteps.test.ts` (15 testes, escritos antes da implementação; a execução vermelha não foi feita). Motor: `processStepExecution` retorna se o passo sem contato devolve `parked: true`; novo `WorkflowExecutionService.resumeContactlessStep`. Fila: tipos `instagram-read-fallback` e `instagram-follow-recheck` (`attempt`).
- Payload de botão `igwf:{executionId}:{stepId}`. Toque só vale com mesma conta, usuário, época, versão e, se conhecido, o `mid` da mensagem enviada.
- Primeira mensagem de um comentário = resposta privada (chave global); depois, DM por IGSID. Abertura/espera de botão pulam em DM/Story. Follow-up (DM após DELAY) usa chave `followup:workflow:conta:usuário`.
- Envio pendente (hold/reagendado): execução fica WAITING e o mesmo passo roda de novo via job `process-step`; falha/incerto encerra a execução COMPLETED com `exitReason`. Resposta pública nunca bloqueia o grafo.
- Gate: toque da abertura libera salvo `false`; sem abertura exige `true`; toque do prompt com `false` rechecagem 20 s e 40 s, depois reenvia o prompt; `unknown` libera. Fallback de leitura: 5 min, janela aberta e, com gate, `true`.
- Toque duplicado: `PostbackDelivery` (`tap:{conta}:{evento}`), na mesma transação do reenvio. Novo toque após conteúdo confirmado reenvia.
- Sinais chegam por `webhook_events.payload.signal`; `sweepInstagramWorkflows` (a agendar na **tarefa 15**, não ligado ao `drain` para não alterar `SocialWebhookProcessor.test`) inicia execuções sem passo e aplica sinais não despachados (marca `signalDispatchedAt`; sinal "not-ready" fica 1 h). Lacuna conhecida: queda entre a reivindicação da espera e `processNextSteps` deixa a execução parada (mesmo risco do `handleEvent` atual).

## Tarefas 13–15 — fechamento

- Rodada D conferida contra o patch. As adaptações da caixa de entrada mantêm o estado da janela e consultam a conversa na Meta antes de um novo envio.
- Editor visual e histórico usam a versão publicada do Instagram. A caixa de entrada e a titularidade ficam no Workspace selecionado. Interface em inglês com tradução pt-BR.
- Rotas e workers registrados. A reconciliação roda a cada 5 min e as varreduras recuperam envios, esperas com prazo e follow-ups a partir do Postgres. O teste de ponta a ponta cobre webhook assinado, DM, botão, link e recuperação do follow-up.
- TypeScript passou nos quatro projetos. O Prisma não detectou divergências e o banco sombra foi removido.

### Verificação na retomada

- As alterações da Rodada D e das tarefas 13–15 já estavam no workspace. A comparação com a base `470fa2c` confirmou que os testes existentes foram preservados.
- Vitest (`plunk`, `web`, `mcp`): 2.342 testes aprovados em 134 arquivos, código 0. TypeScript: código 0 em `apps/api`, `packages/shared`, `apps/mcp` e `apps/web`.
- `prisma migrate diff`: código 0, sem divergências. Banco `shadow_codex` removido. A validação com eventos reais da Meta na Forge segue pendente.
