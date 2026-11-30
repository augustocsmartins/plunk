# Plataforma unificada: Plunk + OpenReply + TryPost

Data: 28/11/2026
Estado: rascunho para aprovação. Nenhum código foi escrito.

O detalhe de cada função está no [inventário funcional](2026-11-28-inventario-funcional.md).

Este documento cobre a visão geral, o modelo de dados, a ordem de construção e o desenho das etapas 1 e 2. As demais etapas terão documento próprio.

## 1. Intenção

Uma aplicação só para a Versaware, no lugar de três: e-mail e automações (Plunk), comentário e DM no Instagram (OpenReply) e criação e publicação em redes sociais (TryPost). Hoje o OpenReply e o TryPost conectam o Instagram cada um por si.

## 2. Objetivos e limites

**Objetivos**

- Um login, um banco, uma conexão por conta social.
- Publicar em Instagram, Facebook, Threads, YouTube (Shorts e vídeo normal), TikTok, Pinterest e Telegram (7 plataformas).
- Automações de comentário e DM dentro do workflow, **somente no Instagram**.
- Calendário e kanban servindo a posts e a e-mail.
- Banco de dados aproveitado do TryPost e do OpenReply, não desenhado do zero.
- Só o que vem do OpenReply entra no workflow. A publicação (TryPost) é um módulo separado.
- WhatsApp e e-mail continuam como são hoje, **com o mínimo de mudança**.
- Interface em pt-BR e inglês.
- IA integrada onde for útil, partindo do que o TryPost já faz (seção 5.2).

**Fora do escopo**

- X, LinkedIn, Bluesky, Mastodon, Google Business e Discord.
- Cobrança, planos e análise de app para atender terceiros (App Review da Meta).
- Compatibilidade com o Plunk original.
- Conexão via Zernio.
- Reescrever o e-mail ou o WhatsApp.
- Telas de boas-vindas e páginas de divulgação dos três projetos.
- Generalizar automação de comentário para redes onde a função não foi comprovada.

**O que seria um fracasso:** juntar as telas e continuar com duas automações separadas, ou obrigando a conectar a mesma conta social em dois aplicativos.

## 3. Restrições

- Não há instalação em produção nem contatos a migrar.
- Só a Versaware usa. Os dados ficam separados por workspace, para que atender clientes no futuro seja acrescentar uma camada.
- Projeto derivado: o núcleo pode mudar. **Consequência:** atualizações e correções de segurança do Plunk original passam a ser trazidas à mão.
- O servidor não processa imagem nem vídeo: o Docker não tem capacidade para isso (inventário, seção 3.2).
- Escala (CLAUDE.md): consultas preparadas para mais de 1 milhão de contatos, paginação por cursor, trabalho pesado em filas.
- O TryPost serve de **especificação** (comportamento e casos de borda), não de código a traduzir. TryPost e Plunk são AGPL e o OpenReply é MIT: onde houver reaproveitamento, os avisos de copyright são mantidos.

## 4. Abordagens consideradas

| Abordagem | Ganha | Perde |
|---|---|---|
| **A. Plunk como base (escolhida)** | Workflow, contatos, e-mail e WhatsApp prontos; OpenReply usa quase a mesma base técnica | Publicação em 7 plataformas precisa ser escrita em TypeScript |
| B. TryPost como base | Publicação pronta e mantida pelo projeto original | Reescrever em PHP o OpenReply, o workflow e o e-mail |
| C. Painel único sobre os três apps | Entrega rápida | Contatos e automações continuam separados |

A foi escolhida porque o workflow é a peça central e mais delicada, e já existe no Plunk.

## 5. Arquitetura

- **Workspace:** o `Project` atual, renomeado para `Workspace` em tudo. Um por marca.
- **Contatos:** `Contact` continua sendo o contato de e-mail, sem mudança. Usuários de rede social não entram nele.
- **Publicação:** módulo próprio, com o agendamento, a fila, os estados e a aprovação do TryPost. Não passa pelo workflow.
- **Automações:** o que vem do OpenReply vira gatilhos e passos do workflow, somente no Instagram.
- **Canal (adaptador):** cada plataforma social implementa um contrato (conectar e renovar token, publicar, reconciliar status, coletar métricas). E-mail e WhatsApp não passam por ele.
- **Calendário:** lê os posts e as campanhas de e-mail; o motor de campanhas não muda.
- **Kanban:** um quadro de posts (por situação, etiqueta ou canal) e um de ideias, como no TryPost. Uma ideia pode virar post ou campanha de e-mail (único campo novo).

**Menu:** Publicar · Caixa de entrada · Automações · Contatos · E-mail · Resultados · Configurações. "Campanha" significa e-mail; as campanhas do OpenReply passam a ser automações, com formulário simples para "comente LINK".

### 5.1 Modelo de dados

**Regra:** usar as tabelas existentes, com os mesmos campos, índices e restrições de unicidade. Adaptar só o necessário: nomes no padrão do Prisma deste repositório, `workspaceId` como dono e o tipo de identificador do Plunk. Campo ou tabela nova precisa de justificativa.

| Assunto | Origem | Tabelas de origem |
|---|---|---|
| Conta social conectada, horários de publicação | TryPost + OpenReply | `social_accounts`; de `InstagramAccount`, `webhookSubscribed` e `metaLogin` |
| Posts, mídia, modelos | TryPost | `posts`, `medias`, `post_templates` |
| Ideias e kanban | TryPost | `ideas`, `idea_stages` |
| Etiquetas, assinaturas, notas | TryPost | `workspace_labels`, `workspace_signatures`, `post_notes`, `post_note_mentions`, `post_note_reactions` e ligações com etiquetas |
| Métricas | TryPost | `analytics_publications`, `analytics_publication_daily_snapshots`, `analytics_account_daily_snapshots`, `analytics_sync_states` |
| Seguidores do Instagram | Comparar | `FollowerSnapshot` é coberto por `analytics_account_daily_snapshots`: ficar com a do TryPost |
| RSS e reaproveitamento | TryPost | `rss_feeds`, `rss_feed_items`, `rss_feed_collections`, `repurposes`, `repurpose_items` |
| Webhooks de saída | TryPost | `webhooks`, `webhook_logs` |
| Envios de DM, links e cliques | OpenReply | `DmLog`, `TrackedLink`, `LinkClick`, `PostbackDelivery` |
| Webhooks recebidos e eventos de operação | OpenReply | `WebhookEvent`, `OperationalEvent` |
| Convite | OpenReply | `WorkspaceInvitation` |
| Permissão de aprovação | TryPost | `requires_approval` de `user_workspace`, somado ao `Membership` do Plunk |

**Não entram:** contas, planos, assinaturas, ofertas e novidades do TryPost; usuários e sessões dos dois (vale o do Plunk); `ZernioConnection`; `ProcessedComment` (o próprio OpenReply o marca como sem uso).

**Ajustes conhecidos**

- A mesma conta pode estar em vários workspaces, como no `social_accounts`. O webhook da Meta é um endereço só por app e cada evento traz o id da conta: o evento é entregue a todos os workspaces que a têm conectada.
- A Meta aceita uma resposta privada por comentário. Por isso, para cada conta, automações e caixa de entrada ficam ativas em **um** workspace por vez, escolhido na tela; publicação e métricas funcionam em todos.
- Em `DmLog`, `TrackedLink` e `LinkClick`, `automationId` passa a ser `workflowId`.
- As tabelas são criadas na etapa que as usa, não todas de uma vez.

### 5.2 IA

Um serviço único de IA, usado por todos os módulos. Cada função fornece a instrução e o formato da resposta; os textos de instrução do TryPost (`resources/views/prompts`) são o ponto de partida.

| Onde | Função | Origem | Etapa |
|---|---|---|---|
| Ideias | Gerar ideias a partir de negócio, público e observações | TryPost | 4 |
| Editor de post | Assistente de escrita | TryPost | 4 |
| Editor de post | Encurtar para o limite da rede | TryPost | 4 |
| Mídia | Texto alternativo de imagem | TryPost | 4 |
| Reaproveitamento | Adaptar legenda para outra rede | TryPost | 6 |
| E-mail e WhatsApp | Assunto, texto e variações | Novo | 4 |
| Automações | Variações de DM e de resposta pública | Novo | 4 |
| Caixa de entrada | Sugerir resposta | Novo | 4 |
| Resultados | Resumir o desempenho e sugerir ideias a partir dele | Novo | 6 |
| API e MCP | As mesmas funções para agentes externos | TryPost | 6 |

**Regras**

- A IA sugere e uma pessoa confirma. Nada é publicado ou enviado sozinho.
- Dados pessoais de contatos e de quem comenta não vão para o provedor. A sugestão de resposta precisa do texto da conversa: é a exceção, acionada a cada vez por quem atende.
- Texto vindo de fora (comentário, DM, RSS) é tratado como dado, nunca como instrução.
- Sem chave configurada, os botões de IA não aparecem e o resto funciona.
- Provedor: OpenRouter, que o Plunk já usa na detecção de phishing (`OPENROUTER_API_KEY`), com modelo configurável. O texto alternativo exige um modelo que leia imagens.

## 6. Ordem de construção

| Etapa | Entrega | Pode desligar |
|---|---|---|
| 0 | Teste com a Meta: publicar no Instagram e no Facebook; no Instagram, receber comentário por webhook, responder em privado, ler a conversa e puxar métricas | |
| 1 | Renomeação para Workspace e convite por link | |
| 2 | Canais e adaptador do Instagram. Pedir as aprovações de TikTok, YouTube e Pinterest | |
| 3 | Automações no workflow e caixa de entrada | OpenReply |
| 4 | Editor, upload de vídeo, calendário, kanban, publicação no Instagram com automação ligada ao Reel; serviço de IA | |
| 5 | Facebook → Threads → YouTube → TikTok → Pinterest → Telegram, uma de cada vez | |
| 6 | Resultados unificados, ideias, etiquetas, assinaturas, notas, aprovação, recorrência, RSS, reaproveitamento, API e MCP | TryPost |

**Etapa 0:** o webhook da Meta exige um endereço HTTPS público. É preciso um ambiente publicado ou um túnel.

**Plataformas**

- Facebook e Instagram podem usar o mesmo app da Meta. O Threads tem identificador e segredo próprios (no TryPost, `THREADS_CLIENT_ID`).
- O TryPost só publica Shorts no YouTube, já com upload em partes. O vídeo normal é função nova: formatos, limites, miniatura e metadados.
- Regras de aprovação de TikTok, YouTube e Pinterest: **conferir na documentação oficial antes de planejar** (não verificadas aqui).
- Telegram usa bot.

## 7. Etapa 1: workspaces

### 7.1 Situação atual

- `Project` já isola os dados e tem membros (`OWNER`, `ADMIN`, `MEMBER`).
- Só é possível adicionar quem já tem conta (`POST /projects/:id/members`). Com o cadastro fechado, não dá para incluir uma segunda pessoa.

### 7.2 Renomeação

- `Project` para `Workspace` e `projectId` para `workspaceId` em banco, código, API, web, MCP e documentação. Sem compatibilidade com os nomes antigos.
- É grande e mecânica (cerca de 170 arquivos e 3.300 ocorrências de `projectId`), inclusive no e-mail e no WhatsApp. Vai **primeiro e sozinha**, sem mudar comportamento, com os testes passando antes e depois.

### 7.3 Convite por link

- Seguir o `WorkspaceInvitation` do OpenReply: e-mail, papel, token único, situação, quem convidou, validade e data de aceite; um convite por e-mail em cada workspace.
- Reaproveitar o comportamento e os casos de borda já testados lá.
- Ajuste para este projeto: um convite válido permite criar conta mesmo com `DISABLE_SIGNUPS=true`, só para aquele e-mail. O link é copiado na tela.

## 8. Etapa 2: canais e Instagram

- Conta conectada conforme `social_accounts` (seção 5.1), com tokens criptografados.
- O contrato do adaptador declara capacidades; as telas consultam a capacidade, não o nome da plataforma.
- Instagram: login, renovação de token por tarefa agendada, um webhook por app da Meta, com verificação de assinatura e distribuição por id da conta, resposta imediata e processamento em fila, registrando em `WebhookEvent` sem duplicar eventos.
- Permissões pedidas de uma vez: básica, publicação, comentários, mensagens e métricas.
- Como só a Versaware usa, cada conta é adicionada como testadora do app.
- Novas variáveis de ambiente seguem a regra dos três arquivos do CLAUDE.md.

## 9. Regras para a etapa 3 (registradas para não se perderem)

- A automação do OpenReply se divide assim: post, palavras-chave e tipo de correspondência viram a configuração do gatilho; DM, botões, resposta pública, exigir seguir e follow-up viram passos.
- `WorkflowExecution` passa a aceitar execução sem contato, identificada pela conta conectada e pelo id e nome do usuário na rede (como `commenterId` e `commenterName` em `DmLog`). Não há cadastro de perfis sociais, porque nenhum dos dois projetos tem.
- Os testes atuais do workflow devem passar antes e depois.

- Gatilhos: comentário com palavra-chave (um post, todos ou o próximo Reel), DM recebida, resposta a Story.
- Passos: DM, botões com links rastreados, resposta pública, exigir seguir, follow-up.
- Proteções de envio e varredura de comentários conforme a seção 5.3 do inventário.
- Uma resposta privada por comentário, chave de idempotência por comentário, limite por conta (o OpenReply usa 750 por hora) e janela de 24 horas conferida antes de cada envio.
- Cada execução fica presa à versão publicada do workflow.
- Envio com resultado incerto não é repetido sem conferência.
- Troca conta por conta: comparar o que cada lado dispararia, desligar no OpenReply e ligar aqui. Nunca os dois ativos na mesma conta.

## 10. Decisões tomadas em 28/11/2026

1. Não há Plunk em produção: a migração é direta.
2. Zernio fica de fora.
3. Interface só em pt-BR e inglês.
4. E-mail e WhatsApp mudam o mínimo necessário e não viram adaptadores de canal.
5. Contatos de e-mail e usuários de rede social não se misturam.
6. Um conceito tem um nome só: `Workspace` em tudo.
7. O banco vem do TryPost e do OpenReply sempre que fizer sentido.
8. Só o que vem do OpenReply entra no workflow.
9. IA integrada onde for possível.

## 11. A critério de quem implementar

Nomes internos, formato do contrato do adaptador em TypeScript, divisão das migrações e desenho das telas, seguindo os componentes atuais.

## 12. Em aberto

Cadastro de perfis sociais, com a ligação a um contato de e-mail quando a pessoa o informa. Nenhum dos dois projetos tem isso, então ficou de fora. Sem ele não há o fluxo "comentou no Reel e passou a receber e-mail".

### Decisão (30/11/2026) sobre perfil social e contato de e-mail
O perfil social existe sozinho, sem depender de e-mail. Quando uma automação pedir o e-mail por DM e a pessoa responder, os dois podem ser associados (perfil social ↔ `Contact`). Por isso nenhuma tabela, execução ou fluxo pode exigir essa ligação agora; ela é opcional e entra depois.
