# Inventário funcional: o que entra no Plunk e como

Data: 28/11/2026. Complementa o [desenho da plataforma](2026-11-28-plataforma-unificada-design.md).

Cada função está descrita como parte do Plunk. A origem aparece só para quem for implementar: **OR** = OpenReply, **TP** = TryPost.

**Nível de leitura do código**

- **Lido:** comportamento conferido no código.
- **Estrutura:** identificado por nomes de classes, funções, opções e configurações. Precisa de leitura completa antes de implementar.

## 1. Como as funções passam a parecer originais

| Regra | Na prática |
|---|---|
| Mesma arquitetura | Controllers e serviços na API atual, filas e tarefas repetidas no BullMQ e no worker, Prisma, schemas em `@plunk/shared`, tipos em `@plunk/types` |
| Mesma interface | Componentes de `@plunk/ui`, mesmo padrão de lista, edição, barra de salvar e confirmação; pt-BR e inglês |
| Mesma identidade | Um login, um seletor de Workspace, as mesmas chaves de API, um app MCP, uma documentação |
| Mesma escala | Paginação por cursor, nada de carregar listas inteiras, contagens em segundo plano |
| Um conceito, um nome | Ver o glossário. Nenhum nome de produto de origem aparece em tela, código, rota ou tabela |
| Uma coisa, uma implementação | Mídia, links rastreados, etiquetas, IA, webhooks, notificações e métricas são módulos únicos |

**Glossário**

| Termo no Plunk | Significado | Nome na origem |
|---|---|---|
| Workspace | Marca | Project, Workspace |
| Canal | Conta conectada de rede social | social account, InstagramAccount |
| Post | Uma publicação em um canal | Post |
| Grupo de posts | O mesmo conteúdo enviado a vários canais | post group |
| Fila | Horários semanais de um canal | posting schedule, queue |
| Automação | Workflow, incluindo os de comentário e DM | Automation/campaign (OR) |
| Campanha | Somente e-mail | |
| Modelo de e-mail / Modelo de post | Dois tipos distintos | Template, post template |
| Nota | Conversa interna sobre um post | post note |
| Comentário | Somente o que vem da rede social | |

## 2. Canais (conexões)

| Função | Comportamento | Origem | Leitura |
|---|---|---|---|
| Conectar | OAuth por plataforma; Instagram por Login do Instagram ou pelo Facebook; Telegram por bot e código de conexão | TP, OR | Estrutura |
| Permissões | Guarda o que foi concedido; antes de publicar, confere e pede reconexão se faltar | TP | Lido |
| Renovar token | A cada 15 min: plataformas que estendem o token, 1 dia antes; as demais, 30 min antes | TP | Lido |
| Exceção de renovação | Token do login unificado da Meta não se renova: exige reconectar | OR | Lido |
| Verificar conexões | Diariamente, e a cada 15 min para posts da próxima hora, avisando no máximo uma vez por dia | TP | Lido |
| Situação do canal | Conectado, token vencido ou desconectado; os dois últimos fazem o post falhar com motivo | TP | Lido |
| Organização | Reordenar, fuso por canal, padrões por canal, meta semanal de posts | TP | Estrutura |

**No Plunk:** tela Configurações → Canais; tokens criptografados; aviso pelo `NtfyService` e por e-mail da plataforma.

## 3. Publicar

### 3.1 Editor

- Escreve uma vez e adapta por canal, com prévia, contador e limite de cada rede (TP, estrutura).
- Cada destino vira um post próprio, ligado aos irmãos pelo grupo (TP, lido).
- Rascunho, publicar agora, próximo horário da fila, topo da fila ou data escolhida (TP, lido).
- Assinaturas reutilizáveis, etiquetas, modelos de post (próprios e de uma biblioteca), duplicar post (TP, estrutura).
- Primeiro comentário e respostas em sequência onde a rede permite (TP, lido no Instagram e Threads).
- Editar um post enfileirado sem tocar no horário mantém a posição (TP, estrutura).

### 3.2 Mídia

- Limites gerais: imagem 10 MB, vídeo 1 GB, documento 100 MB, configuráveis. Envio em partes direto para o armazenamento (TP, estrutura).
**Como o TP faz hoje (lido)**

| Tarefa | Onde |
|---|---|
| Recorte por proporção | Navegador |
| Capa do vídeo (escolher um quadro) | Navegador; não há corte nem conversão de vídeo |
| HEIC para JPEG | **Servidor** (Imagick) |
| Redimensionar e comprimir imagem por plataforma | **Servidor**, na hora de publicar |
| Encaixe em fundo desfocado (stories) | **Servidor** |
| Duração do vídeo | Servidor lê só o cabeçalho do arquivo, ou recebe do navegador |

Limites de imagem por plataforma (JPEG): largura máxima e tamanho. Instagram e Threads 1440 px e 8 MB; Facebook 2048 px e 4 MB; TikTok 1080 px e 20 MB; Pinterest 1000 px e 20 MB; YouTube 1920 px e 2 MB; Telegram 2048 px e 10 MB. Se passar do tamanho, reduz as dimensões em 10% por vez, sem baixar a qualidade.
- Capa de vídeo por quadro ou imagem enviada (TP, lido no envio).
- Texto alternativo, escrito à mão ou por IA (TP).
- Importar de Unsplash, Giphy, Google Drive, Google Photos e Canva: **todos entram**. As chaves são preenchidas no `.env`; fonte sem chave não aparece no menu (TP, estrutura).
- Limpeza de envios temporários de hora em hora (TP, lido).
- A mídia é revalidada na hora de publicar, porque regras mudam depois do agendamento (TP, lido).

**No Plunk:** o upload atual aceita só imagens de até 10 MB e carrega o arquivo na memória da API. Vira uma biblioteca de mídia única, usada por posts, ideias e e-mail.

**Regra: o servidor não processa mídia.**

| Tarefa | Onde acontece |
|---|---|
| Envio | Direto do navegador ao armazenamento, sem passar pela API |
| Recorte, redimensionamento, fundo desfocado, HEIC | No navegador; as versões por plataforma são geradas antes de salvar |
| Capa por quadro, duração e dimensões do vídeo | No navegador |
| Conversão de vídeo | Não existe: arquivo fora das regras é recusado, com o motivo |
| Mídia que não passa pelo navegador (API, MCP, RSS, reaproveitamento) | Só conferida; se não atender, o item vira rascunho com aviso |

Isso **muda** o comportamento do TP: as três tarefas que ele faz no servidor passam ao navegador, e converter HEIC ali exige uma biblioteca nova.

O servidor apenas confere tipo, tamanho e dimensões lendo o cabeçalho do arquivo. Se o ajuste automático fizer falta fora do navegador, um serviço externo de transformação de imagens pode ser ligado depois.

### 3.3 Formatos e limites por plataforma (TP, lido)

| Plataforma | Formatos | Texto | Mídia |
|---|---|---|---|
| Instagram | Feed, Reel, Story, primeiro comentário | 2.200 | Feed até 10; imagem 8 MB; Reel 15 min e 300 MB; Story e vídeo de feed 60 s e 100 MB |
| Facebook | Post, Reel, Story | 10.000 | Post até 10; Reel 90 s; Story 60 s; vídeo de post 240 min |
| Threads | Post, ghost post, enquete | 500 | Até 10; imagem 8 MB; vídeo 5 min e 1 GB |
| TikTok | Vídeo, fotos | 2.200 | Vídeo 10 min e 4 GB; até 35 fotos |
| YouTube | Short (o vídeo normal é novo) | 5.000 | Short 3 min |
| Pinterest | Pin, Pin de vídeo, carrossel | 800 | Carrossel de 2 a 5; vídeo 15 min e 2 GB |
| Telegram | Post | 4.096 (legenda 1.024) | Até 10; imagem 5 MB; vídeo 20 MB |

O limite geral de envio (3.2) pode ser menor que o da rede.

### 3.4 Opções próprias de cada rede (TP, estrutura)

| Plataforma | Opções |
|---|---|
| Instagram | Colaboradores, marcação de pessoas, local, música, Reel de teste, capa, aviso de conteúdo por IA |
| Facebook | Prévia de link, capa |
| Threads | Sequência de respostas, enquete, tópico |
| TikTok | Privacidade **sem valor padrão** (exigência do TikTok), permitir comentários, dueto e stitch, conteúdo de marca, música automática, aviso de IA |
| YouTube | Título, descrição, privacidade, categoria, feito para crianças, incorporação, licença, notificar inscritos, miniatura |
| Pinterest | Pasta (listar e criar), título, link |

### 3.5 Publicação confiável (TP, lido)

- A cada minuto, os posts vencidos são reservados um a um, para nunca publicar duas vezes.
- Token vencido: renova e tenta mais uma vez.
- Rede fora do ar: até 6 tentativas, de 10 em 10 minutos.
- Limite da rede: a espera fica gravada no banco e sobrevive a reinício do worker.
- Processamento assíncrono: guarda o identificador antes de consultar o status, e retoma de onde parou (Instagram, TikTok).
- Travado há mais de 1 hora: marcado como falha, com motivo.
- Depois de publicar: TikTok resolve o id público mais tarde (moderação pode levar horas); capas de YouTube e Facebook são aplicadas quando o vídeo fica pronto.
- Estados do post: rascunho, aguardando aprovação, agendado, publicando, publicado, falhou.
- Estados do envio: pendente, publicando, tentando de novo, em análise, publicado, falhou, rejeitado, apagado.
- Erros guardam categoria, código da rede e mensagem legível.

**No Plunk:** fila `publish` no BullMQ, uma por plataforma. Não usa o workflow.

### 3.6 Fila, calendário e quadro (TP)

- Horários semanais por canal, no fuso do canal; podem ser gerados a partir da meta semanal e copiados entre canais (lido/estrutura).
- Post enfileirado mantém o horário enquanto ele existir; "topo" empurra os seguintes até a primeira vaga; mudança de fuso preserva a hora local; trava por canal evita disputa (lido).
- Reordenar e arrastar para um horário livre (estrutura).
- Calendário de dias, semana e mês, com filtros e horários vagos (estrutura).
- Quadro de posts agrupado por situação, etiqueta ou canal (estrutura).
- Visão de grade do Instagram (estrutura).

**No Plunk:** as campanhas de e-mail entram no calendário e no quadro, só para leitura e reagendamento, sem mudar o motor de envio.

### 3.7 Aprovação, notas e recorrência (TP)

- Membro marcado como "precisa de aprovação" envia o post para revisão; aprovar respeita o horário ou a posição pedida; rejeitar devolve a rascunho; quem pediu é avisado (lido).
- Horário já passado na aprovação exige escolher outro (lido).
- Notas internas com menções e reações (estrutura).
- Recorrência por dia, semana, mês ou ano, contada a partir do início da série para não derivar em fim de mês e horário de verão; a próxima nasce quando a atual termina, mesmo com falha (lido).

## 4. Ideias e fontes (TP)

| Função | Comportamento | Leitura |
|---|---|---|
| Quadro de ideias | Etapas configuráveis, arrastar, título, texto, mídia, etiquetas, duplicar | Estrutura |
| Gerar ideia por IA | Entrada: negócio, público e observações; saída: título e texto no idioma do usuário | Lido |
| RSS | Até 50 fontes e 100 itens por fonte; descobre o feed a partir do site; coleções; espera crescente em erro; busca imagem; salvar item como ideia | Lido/estrutura |
| Reaproveitamento | Origem: Reels, vídeos ou Stories de Instagram ou Facebook; consulta a cada 5 min; publica ou cria rascunho; ignora o que já foi publicado pela própria plataforma; pausa com motivo; uma regra por origem e formato | Lido/estrutura |
| Adaptação de legenda | Corta hashtags além do limite; se ainda não couber, encurta por IA; sem IA, corta na última palavra | Lido |

**No Plunk:** uma ideia pode virar post ou campanha de e-mail.

## 5. Automações de comentário e DM (OR, lido)

### 5.1 Gatilhos

- Comentário em um post, em qualquer post ou no **próximo Reel** publicado depois da criação (verificado a cada 5 min).
- DM recebida, o que cobre respostas de texto a Stories.
- Comentário em anúncio conta para o post que originou o anúncio.
- Comentários do próprio perfil são ignorados.
- Palavra-chave: até 10, com palavra inteira ou parte, ou qualquer palavra. Ignora maiúsculas, acentos e emojis; trata variantes de escrita árabe e confusão entre "O" e zero em códigos.

### 5.2 Ações

| Ação | Detalhe |
|---|---|
| Resposta pública | Até 10 variações; independente da DM: uma falha não bloqueia a outra |
| DM direta | Até 1.000 caracteres, com `{username}` e `{link}` |
| DM de abertura | Mensagem com botão; o toque libera o conteúdo |
| Leitura sem toque | Se leu e não tocou em 5 min, tenta enviar; com exigência de seguir, só para seguidor confirmado |
| Botões de link | Até 2 na tela (a Meta aceita 3); se o modelo for recusado, envia os links no texto |
| Exigir seguir | Pede para seguir e tocar; confere de novo após 20 s e 40 s; se a Meta não informar, entrega o link |
| Follow-up | Mensagem depois do link, com espera de 0 a 1.440 min |
| Novo toque | Reenvia o conteúdo |

### 5.3 Proteções de envio

Esta é a parte que não pode se perder na passagem para o workflow.

- Um registro por automação e comentário; até 3 tentativas, com esperas de 5, 15 e 45 min.
- A tentativa é reservada no banco **antes** do envio.
- Resultado incerto (rede, erro genérico da Meta) não é repetido. Só recusa explícita permite nova tentativa.
- Toque em botão tem registro próprio permanente, para não reenviar mesmo após a fila esquecer.
- 750 respostas privadas por hora por conta, com espaçamento opcional menor.
- Limitação da Meta: pausa de 15 min. Bloqueio da conta para novas conversas (reconhecido por recusas de várias pessoas): pausa de 30 min, segurando os comentários por até 24 h.
- **Varredura de segurança** a cada 5 min: o webhook não entrega todos os comentários; busca os últimos 3 dias, até 30 novos por rodada.

### 5.4 Como entra no workflow

| Precisa | Situação do workflow atual |
|---|---|
| Gatilhos de comentário e DM, com filtro por post e palavra | Novo |
| Passos: resposta pública, DM, DM com botões, exigir seguir | Novos |
| Espera por toque em botão ou leitura | Estende o `WAIT_FOR_EVENT` |
| Follow-up | `DELAY`, limitado a 24 h depois de mensagem da pessoa |
| Execução sem contato (id e nome na rede) | Muda o motor |
| Proteções de 5.3 | Novas, dentro dos passos de DM |
| Volume de um Reel popular | Fila própria, com ritmo por canal |

A tela comum é um **formulário guiado** ("comente LINK"), que gera o workflow. O editor visual fica para casos avançados.

### 5.5 Apoio

- Modelos prontos por segmento (loja, imóveis, fitness, curso, beleza, restaurante, evento, criador).
- Duplicar e importar automações (até 200 por vez, por post).
- Registro de envios com situação e motivo, filtrável por canal.

## 6. Caixa de entrada (OR, lido na API)

- Lista as conversas do Instagram consultando a Meta, com última mensagem, e responde por texto.
- Mostra o motivo quando a Meta recusa (janela de 24 h fechada).
- Conversas sem detalhes disponíveis aparecem sinalizadas.

**No Plunk:** item de menu próprio, com sugestão de resposta por IA. Comentários de posts e atribuição a membros **não existem em nenhum dos dois**; seriam funções novas.

## 7. Links rastreados (OR, lido)

- Endereço curto próprio que registra o clique e redireciona.
- Guarda IP só como hash, navegador e origem; conta um clique por destinatário.

**No Plunk:** um módulo só, usado por DM, posts e, se você quiser, e-mail.

## 8. Resultados

| Função | Comportamento | Origem | Leitura |
|---|---|---|---|
| Painel de automações | Enviadas, situações, palavras mais usadas, cliques e taxa, atividade recente | OR | Estrutura |
| Relatório público | Página por link secreto, por automação, que pode ser desligada | OR | Lido |
| Seguidores | Registro diário por canal; o Instagram só guarda cerca de 30 dias | OR, TP | Lido no esquema |
| Descoberta de publicações | A cada 3 h, inclui o que foi publicado fora da plataforma | TP | Lido no agendamento |
| Métricas por publicação | Coleta diária: reações, comentários, compartilhamentos, salvos, visualizações, alcance, impressões, cliques, tempo assistido, retenção, métricas de Story | TP | Estrutura |
| Relatórios | Por canal e por workspace, com período e exportação | TP | Estrutura |
| Hábito de publicação | Atividade, sequência de semanas e progresso da meta | TP | Estrutura |
| Retenção | Histórico de posts por 730 dias, configurável | TP | Lido |

**No Plunk:** entram na área de análises atual, ao lado de e-mail, inclusive na visão de vários workspaces.

## 9. IA

Funções e regras na seção 5.2 do desenho. Lido: o assistente de escrita recebe modo, texto atual, versão anterior, rede e limite; o encurtador mira 95% do limite.

## 10. Plataforma

| Função | Comportamento | Origem | No Plunk |
|---|---|---|---|
| Webhooks de saída | Eventos de post (criado, agendado, desagendado, publicado, falhou, apagado, restaurado, apagado na rede); assinatura, histórico, reenvio, teste, troca de segredo, pausa após falhas | TP | Módulo novo, aberto a eventos de e-mail |
| Notificações | Post publicado, falhou, em risco, pronto; canal desconectado; nota e menção; por e-mail, no app ou ambos, por preferência | TP | Central nova no app |
| API | Posts, mídia, filas, ideias, métricas, webhooks | TP | Mesmo padrão e chaves da API atual |
| MCP | Cerca de 80 ferramentas no TP; 3 de leitura no OR | TP, OR | Entram no `apps/mcp` |
| Membros | Convite por link; permissão de aprovação | OR, TP | Etapa 1 |
| Diagnóstico | Sinal de vida do worker, alertas e eventos de operação | OR | Tela administrativa |

## 11. Fica de fora

- LinkedIn, X, Bluesky, Mastodon, Discord e Google Business.
- Cobrança, planos, ofertas, limites por plano e contas acima do workspace.
- Boas-vindas, tour, novidades, pesquisa de origem, análise de produto e afiliados.
- Páginas de divulgação; Zernio; os 16 outros idiomas.

## 12. Pontos que mudam o desenho anterior

1. A **varredura de segurança** de comentários não estava prevista e é necessária.
2. São **dois quadros**: o de posts e o de ideias.
3. A mídia é tratada **fora do servidor** (seção 3.2), sem mudar os recursos do Docker.
4. **Notificações no app** e **webhooks de saída** são módulos novos inteiros.
5. "Execução presa à versão publicada do workflow" não vem de nenhum dos dois: é proposta nova.

## 13. Afirmações conferidas no código

| Afirmação | Resultado |
|---|---|
| O TP não converte vídeo | Confirmado: sem ffmpeg no Dockerfile e nas dependências; o editor de vídeo só escolhe a capa |
| O TP só processa imagem no servidor | Confirmado: Intervention Image e Imagick |
| Caixa de entrada de comentários não existe | Confirmado como tela. O OR lê comentários na varredura e responde; o TP só publica o primeiro comentário |
| Atribuição de conversa a membro não existe | Confirmado por busca nos dois |
| Execução presa à versão não vem de nenhum | Confirmado nos esquemas |
| O workflow atual não tem as proteções de 5.3 | Confirmado em parte: há novas tentativas automáticas e ritmo global no WhatsApp; não há ritmo por conta nem tratamento de envio incerto |

**Atenção:** as filas atuais repetem o trabalho que falha. Um passo de DM não pode usar essa repetição, ou a pessoa recebe a mensagem duas vezes.

## 14. Falta ler por completo

Antes de desenhar cada etapa: os publicadores de cada rede (só o esqueleto foi lido), coletores de métricas, processamento de mídia, conexões OAuth, telas do editor e as ferramentas de API e MCP.
