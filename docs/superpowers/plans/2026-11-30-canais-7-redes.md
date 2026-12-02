# Paridade de canais das sete redes

## Escopo e ponto de partida

A referência funcional é `../trypost`, consultada em modo somente leitura. O Plunk usa sua própria navegação, componentes de `@plunk/ui`, chaves de tradução em inglês e traduções pt-BR. O trabalho abrange conexão, identidade, saúde, permissões e configuração de canais. Publicação, fila de posts, histórico, métricas e composer pertencem às etapas 4–6.

A aba Canais sociais, os dois logins do Instagram, o gerenciador de credenciais, o worker de manutenção e a automação do Instagram já existem. Consulte os planos de [etapa 2](2026-11-28-etapa-2.md), [progresso da etapa 2](2026-11-28-etapa-2-progresso.md), [paridade dos canais](2026-11-29-paridade-canais.md) e o [inventário das conexões](../specs/inventario/conexoes.md). As limitações de redes e configurações de canal do plano de 29/11 foram ampliadas pelo escopo atual.

## Telas e opções

Os caminhos Vue desta seção são relativos a `../trypost/resources/js`. A cópia de interface vem de `../trypost/lang/{en,pt-BR}/{channels,accounts}.php`. A matriz registra os testes de comportamento e onde o DOM pode verificar contrato responsivo, acessibilidade e ações. O acabamento segue os componentes do Plunk.

| Tela no TryPost | Comportamento no Plunk |
| --- | --- |
| `pages/settings/workspace/Channels.vue` | Aba Canais sociais com título, descrição e Conectar canal. Carregamento, estado vazio com ilustração nativa e CTA centralizado, busca por nome, @usuário e rede, filtro pesquisável quando há mais de uma rede, mensagem sem resultados, paginação incremental sem duplicar canais (25 por vez, botão Carregar mais ou rolagem; no cliente). Colunas Canal, Fuso horário (inclui deslocamento quando necessário), Horários (número de horários ativos por semana ou vazio) e Esta semana (meta ou Definir meta). |
| `components/channels/ChannelListItem.vue`, `ChannelAvatar.vue` | Avatar, ícone da rede, nome, @usuário e variante Instagram via Facebook. Exibir conexão perdida ou permissões faltantes, nessa ordem, com ação Reconectar para quem pode gerenciar; aviso para consultar admin sem ação de alteração para membros. Engrenagem de configurações e menu acessíveis com tooltips. Menu com Ver perfil quando houver URL, Vincular a uma página do Facebook quando aplicável, Atualizar conexão e Desconectar. Exibir botão Reconectar abaixo da linha em telas estreitas. A visualização de saúde e o controle de automação existentes do Instagram continuam disponíveis conforme seu contrato. |
| `components/NavChannels.vue`, `composables/useChannelOrder.ts` | Entrada nativa de navegação para canais, ações Configurações e Conectar para administradores, indicador de saúde e lista com nomes truncados. Reordenação acessível pelo teclado e por arraste com indicador de posição, cancelamento via Escape, rolagem durante arraste, atualização otimista e restauração com mensagem quando lista estiver desatualizada. A lista de configurações reflete a ordem salva. Atalhos de Publish, Insights e Novo post ficam para as etapas correspondentes. |
| `ChannelPlatformGrid.vue`, `ConnectChannelDialog.vue`, `ConnectChannelFlow.vue` | Diálogo Conectar um novo canal com fechar e voltar. Grade de duas colunas (`channel-platform-grid`) alfabética Facebook (Página), Instagram (Empresa, Criador ou Pessoal), Pinterest (Perfil), Telegram (Canal ou grupo), Threads (Perfil), TikTok (Empresa ou Pessoal) e YouTube (Canal). Cada cartão tem ícone, nome, subtítulo e botão de detalhes independente. `*_ENABLED` controla a presença, com padrão habilitado. Instagram usa uma única entrada para os métodos habilitados. Janela de até 840 × 700 com rolagem interna e tela cheia no celular. Grade e detalhes fecham diretamente. Uma conexão em andamento pede confirmação com Continuar conexão e Sair. |
| `ConnectChannelDetails.vue` | Voltar, ícone, nome, subtítulo, seção Por que [rede] com três razões, dica com atribuição e recursos suportados conforme os tipos e capacidades de cada rede. Seção de redes complementares só com opções da grade. Menu Ajuda com guia de conexão, documentação quando aplicável e requisitos de mídia. Botão Conectar [rede] segue a ação do cartão. Os textos descrevem a rede e os recursos do consentimento. |
| Detalhes por rede | Facebook → combina com Instagram e YouTube; Instagram → Pinterest, TikTok e YouTube; Pinterest → Instagram e TikTok; Telegram → sem opções das redes suportadas; Threads → Instagram; TikTok → YouTube e Instagram; YouTube → TikTok, Instagram e Facebook. Aplicar flags a essas sugestões. Usar os três motivos, a dica e os rótulos de formatos específicos de cada rede da referência. |
| `InstagramConnectStep.vue`, `InstagramHelpMenu.vue` | Pergunta e descrição, dois cartões lado a lado no desktop e empilhados no celular. Profissional Empresa/Criador com logo, selo Publicação automática, publicação e métricas, orientação expansível de conversão e ação Conectar ao Instagram. Profissional vinculado a página do Facebook com ambos os logos, selo, publicação, métricas, música em reels e ação Conectar pelo Facebook. Menu Ajuda com verificar tipo e converter conta. Exibir apenas métodos habilitados. |
| `InstagramFacebookRequirementsStep.vue`, `InstagramFacebookRequirementsList.vue` | A ação Vincular a uma página do Facebook abre o passo dedicado com título, nota e ação de conectar. Requisitos expandidos inicialmente: conta profissional, página vinculada com Saiba como, controle total de administrador e todas as permissões de páginas e contas. Mantém o alvo local e verifica identidade canônica antes de mudar o método. |
| `pages/accounts/ConnectFinish.vue`, `layouts/ConnectLayout.vue` | Retorno OAuth com identidade da rede, fechar/voltar ao contexto de origem e remoção do fragmento do provedor. Cartões com avatar, nome, usuário, tipo e Conectado se travado. Seleção inicial de uma identidade quando aplicável, contagem e Selecionar tudo em oferta múltipla, ignorando cartões travados, indicação de que todas já estão conectadas quando aplicável. Salvar apenas escolhas oferecidas. Botão Concluir desabilitado durante envio. Cancelado, falha com razão ou sessão expirada exibem a ação de voltar e tentar novamente, reconectar ou reiniciar. Ajuda com guia, docs e motivo de conta ausente. Cartões largos e rodapé visível no celular. |
| Trocar de conta em `ConnectFinish.vue`, `SwitchAccountTest.php` | Ação Trocar de conta com rótulo curto no celular, passo intermediário com instruções sobre o site da rede, voltar à lista ou iniciar consentimento novo no mesmo contexto. Emitir parâmetros específicos do provedor. Invalidar oferta anterior. |
| `TelegramConnectStep.vue` | Instruções numeradas para adicionar o bot como administrador e mandar `/connect <código>` em canal ou grupo. Nome do bot, link Abrir bot quando configurado, comando copiável, estado copiado, aguardar, ERRO/expiração, regenerar e menu Ajuda. Exibir confirmação ao sair durante conexão. Alterações de estado chegam por mecanismo vinculado ao workspace e ao nonce. Quando a reconexão chega do chat errado, manter o mesmo código válido e ensinar a tentar no chat certo. |
| `DisconnectChannelDialog.vue` | Título com nome, avatar e identidade da conta, aviso sobre perda da conexão, link Atualizar conexão que fecha o diálogo, palavra de confirmação localizada com botão Copiar, campo, Cancelar e Desconectar desabilitado até validar. Apagar credenciais, retirar da lista de conectados e guardar o registro local necessário à automação e histórico do Plunk. As exclusões de posts da referência pertencem à etapa de publicação. |
| `pages/channels/Settings.vue`, `ChannelTimezoneSetting.vue`, `ChannelPostingGoalSetting.vue` | Página protegida por papel, com voltar, avatar, nome e identificação. Fuso com busca de cidade/zona, sugestões do usuário e navegador, validação IANA e confirmação/cancelamento. Meta semanal com stepper e persistência. Exibir slots ou estado vazio e salvar sem perder edições rápidas. Usar a nomenclatura de slots e retirar da confirmação apenas o efeito sobre posts enfileirados, que pertence à etapa 4. |
| `PostingScheduleGrid.vue`, `PostingScheduleAddSlot.vue`, `PostingScheduleGenerateMenu.vue` | Sete dias na ordem da preferência, grid no desktop e dias empilhados no celular. Horário 12h/24h, controle de ativar/desativar dia, edição de hora/minuto e remover. Adicionar para todos os dias, dias úteis, fins de semana ou um dia; até quatro horários distintos por dia. Limpar todos com confirmação. Gerar para meta, aplicar recomendados ou copiar pesquisando outro canal, confirmando substituição. Copiar horários sem fuso, impedir cópia inexistente e desabilitar geração por meta atingida com dica. |
| `PostingGoalFlow.vue` | Na primeira conexão e ao clicar Definir meta, opções 1/3/5 vezes ou meta personalizada com stepper, Próximo, ajuda de horários recomendados e link para docs. Segunda etapa com janelas recomendadas em negrito, explicação, Alterar meta, Personalizar (abre configurações) e Entendi. Botões empilhados no celular, celebração com limpeza e preferência de movimento reduzido. Sem toast de sucesso nessa etapa. |
| `usePinterestBoards.ts`, `PinterestBoardPicker.vue` | A conexão confirma o perfil, sem selecionar quadro. Após conectar, incluir listagem, busca, atualização, capas e criação de quadros no contexto do canal, usando os contratos testados do TryPost. A escolha de quadro para um Pin pertence ao composer. |
| `pages/channels/Grid.vue`, `pages/channels/Insights.vue`, `ChannelInsightsPermissionNotice.vue` | A grade de plataformas e os avisos de permissão na lista fazem parte deste plano. Mosaico de posts, visualização de mídia, tabs de Publish/Insights e avisos no relatório esperam as telas das etapas 4–6. |

## Conexão e persistência

- Configuração vem do ambiente. Documentar mudanças conjuntamente em `apps/api/.env.example`, `.env.self-host.example` e `apps/wiki/content/docs/self-hosting/environment-variables.mdx`. Manter `.env` e `.env.local` vazios. Flags ausentes usam os padrões da referência. Chaves ausentes não escondem um cartão habilitado. Resolver tentativa sem chaves como falha controlada no fluxo, sem enviar segredos ao navegador.
- OAuth vincula início, callback e oferta ao usuário, navegador, workspace, rede, destino, alvo de reconexão e escopos congelados. Revalidar a administração e a flag ao chegar ao callback e ao finalizar. Expirar e consumir estado uma vez. Recusa ou erro expurga credenciais pendentes. Evitar reutilizar consentimentos antigos e validar retornos internos.
- Solicitar a lista configurada somada aos requisitos de identificação e publicação. Persistir o concedido segundo a fonte de cada rede, com fallback apenas como previsto no TryPost. Usar o mapa de escopos por recurso para exibir permissões faltantes, inclusive alternativas equivalentes do YouTube, sem implementar as ações de publicação ou métricas.
- Facebook usa páginas gerenciadas diretamente e por portfólio, com paginação limitada, credencial de página, permissões concedidas, distinção entre paginação incompleta e nenhuma página, filtro do alvo de reconexão e escolha de várias páginas. Guardar credenciais criptografadas. Tentar contato com o perfil conforme a referência.
- Instagram continua compartilhando a identidade da rede entre os dois métodos. Preservar as exigências de identidade e credenciais para automações existentes. Testar mudança de método, colisões de alias e variantes quando a identidade é diferente.
- Threads troca código, obtém token longo, consulta perfil e inspeciona escopos do token longo; TikTok usa perfil e refresh token do OAuth; YouTube consulta canais próprios, mostra seleção múltipla e reutiliza credenciais do login para cada identidade; Pinterest confirma um perfil; Telegram usa código autenticado de curta duração, webhook autenticado, consumo único por nonce e prova de chat.
- Identidade única por workspace, rede e ID externo efetivo. Identidades distintas convivem na mesma rede. Reconectar conserva o registro, a posição, a configuração e o vínculo existente. Serializar alterações concorrentes do mesmo workspace/rede. Discordâncias de alvo não sobrescrevem um vínculo. Persistir IDs externos como strings.
- Saúde distingue rejeição definitiva, falha transitória e rejeição da credencial compartilhada de Telegram. Usar endpoints e janelas de cada provedor, renovar sem reabilitar sem verificação e descartar resultados obsoletos. Aplicar proteção de logs de callback e webhook existente.
- Timezone inicial do operador, com fallback ao proprietário para Telegram sem sessão, resolução de aliases, meta 3 e horários gerados. Manter horários personalizados ao reconectar. Reordenar apenas com lista completa, sem duplicatas e do workspace atual, com posição, criação e ID como desempate.
- A página de gerenciamento segue permissões de admin/proprietário. Preservar acesso de membros à leitura restrita que as automações do Plunk já consomem; validar isoladamente os controles administrativos. Pinterest segue a permissão de membro para quadros que a referência exercita.

## Progresso por rede

| Rede | Situação inicial | Testes traduzidos | Implementação / verificação |
| --- | --- | --- | --- |
| Instagram Login | Fluxo e manutenção existentes | [ ] Revisar equivalências e traduzir lacunas | [ ] Validar paridade com o contrato comum |
| Instagram via Facebook | IDs opacos preservados; paginação segue a URL da Meta; páginas com e sem token são preservadas e deduplicadas; token de página não é renovado; recusa confirmada na verificação expira o token | [x] Casos obrigatórios traduzidos para o fluxo Instagram | [x] Suítes direcionadas aprovadas | 
| Facebook | Rotas, seleção, escopos, reconexão, desconexão, interface e verificação de saúde iniciados; páginas já cadastradas exigem reconexão; paginação de permissões distingue consentimento registrado de legado | [x] Casos de Facebook, escopos, confirmação e guardas traduzidos ou justificados na rastreabilidade | [x] Paridade Facebook validada; ver rodada final |

- [x] Rodada final Facebook: acrescentados o teste de não renovação de token de Página, o esquecimento das Páginas oferecidas após cancelamento e seis testes de confirmação (seleção parcial, selecionar tudo, Páginas bloqueadas, tudo conectado, fechar, carregando, ajuda). Linhas Facebook da rastreabilidade cobertas ou justificadas.
- [ ] Rodada atual: passou o teste de isolamento entre workspaces e conclusao da conexao apos reinicio de consentimento legado; suite Facebook isolada: 77 testes, incluindo escopos, isolamento, callbacks simultaneos, troca de conta e cursores repetidos ou fora da Meta. Paginas gerenciadas Facebook: 18 testes. Manutencao: 24 testes. Interface: 21 testes, incluindo troca de conta, cancelamento, erros e tentativa de reconexao Facebook; TypeScript da API e do web passou. A suite completa, executada em paralelo com outros testes que compartilham banco, teve 2584 aprovados e 10 falhas (140 arquivos aprovados, 2 com falhas), incluindo desempenho; repetir sem concorrencia depois de concluir os casos restantes.

- [x] Rodada 6 atual: traduzida a perda de acesso por remoção do workspace após abrir a seleção; a confirmação responde 404 e não cria conta. A suíte Facebook passou com 63 testes. Permanecem traduções e validação da paridade completa.

- [x] Rodada 5 atual: traduzida a confirmação por administrador distinto do proprietário, verificado o isolamento da oferta Facebook nas rotas Instagram e a seleção prévia de uma página. Passaram 62 testes Facebook e 16 da interface; permanecem casos da referência e validação de paridade.

- [x] Rodada 4 atual: traduzidas a confirmação de um subconjunto de três páginas oferecidas e a recusa após expiração da oferta; a suíte Facebook passou com 61 testes. Permanecem casos de confirmação, escopos e guardas, e a validação completa da paridade.

- [x] Rodada 3 atual: as quatro suítes existentes passaram (110 testes); traduzido o caso de reconexão com publicação recusada, preservando a conta e a credencial anteriores. A suíte Facebook ampliada passou (59 testes). Ainda faltam casos de confirmação, escopos e guardas, além de verificar isolamento entre navegadores e concorrência de callbacks.

- [x] Rodada 2 atual: traduzida a guarda que descarta a oferta abandonada ao iniciar outra conexão Facebook; o teste falhou antes da correção. A oferta anterior do mesmo usuário e workspace é apagada do Redis; os 58 testes de conexão passaram. Falta verificar o isolamento entre navegadores e corridas entre callbacks, além das demais traduções e da paridade completa.

- [x] Rodada 6 desta sessão: traduzido o cancelamento Facebook com apenas `error_reason=user_denied`; o teste falhou antes da correção da guarda do callback. Reforçado o caso de escopos configurados com sentinela e todas as permissões obrigatórias omitidas; traduzidos também os casos legados de status desconhecido e falha de conexão ao consultar permissões; ampliada a seleção de páginas do portfólio para incluir arestas owned e client e confirmar os dois tokens; a suíte Facebook passou com 53 testes. Restam traduções e validação da paridade completa.

- [ ] Rodada 5 desta sessão: a implementação Facebook já presente passou nas quatro suítes direcionadas (94 testes: conexão, canais, manutenção e interface). Traduzidos dois casos de recusa de publicação em consentimento legado e dois de confirmação sem sessão; a suíte Facebook passou com 50 testes. Permanecem casos Facebook a traduzir e validar; não marcar a etapa como concluída.
- [x] Rodada 4 desta sessão: traduzidos os casos de reconexão de Página acessível apenas por portfólio, Página já conectada encontrada em leitura incompleta e ID de reconexão armazenado de outra rede. O último falhou antes da correção; a seleção agora ignora IDs de outra rede ou workspace. Os 46 testes Facebook passaram; permanecem pendentes os demais casos e a validação completa da paridade.

- [x] Rodada 3 desta sessão: confirmada na referência a seleção de página única; corrigido o registro anterior. A foto da Página é solicitada à Meta e preservada na seleção e na conta; o teste falhou antes da correção. Suítes Facebook e interface: 57 testes passaram. Após traduzir a guarda de perda de acesso com seleção aberta, os 43 testes Facebook passaram. Restam traduções e validação de paridade.

- [x] Rodada 2 desta sessão: suíte Facebook existente passou e foram adicionados três casos de permissões legadas: concessões explícitas paginadas e paginação incompleta com publicação concedida ou recusada. Os 42 testes Facebook e 15 testes da interface passaram. Permanecem as demais traduções e a paridade completa. A referência exige confirmação também para página única; não há conexão automática pendente.

- [ ] Rodada 1 atual: implementadas rotas Facebook, estado OAuth e confirmação com tokens criptografados; 35 testes Facebook existentes passaram. Listagem, desconexão e grade implementadas; saúde verifica token de Página e distingue falhas transitórias. Passaram 52 testes de API, 21 de manutenção e 15 da interface. Faltam os demais testes da referência e concluir a paridade da interface; o fluxo de página única requer confirmação, conforme a referência.

- [ ] Rodada 4: traduzidos testes Facebook para erro do provedor, desativação antes da confirmação e isolamento de reconexão entre workspaces e redes, e seleções vazias, duplicadas ou com identidade não oferecida. A suíte completa teve 29 falhas e 2 respostas 404 coincidentes; os dois testes adicionais de isolamento também falham na rota de início ausente. Faltam traduções, implementação, interface, saúde e validação completa; registrar o callback Facebook no TestServer.

- [ ] Rodada 3: acrescentados testes Facebook de reconexão com página correta ou ausente, seleção de várias páginas, repetição do callback, descoberta incompleta de portfólio com ou sem página, permissão de publicação expirada e primeira página de resultados vazia. Os sete casos novos falham na rota de início ainda inexistente (404); os comportamentos posteriores ainda não foram verificados. Restam traduções, implementação, interface, saúde e execução completa.

- [ ] Rodada 2: traduzidos casos Facebook de falha inicial e continuação incompleta de páginas, recusa de publicação e escopos recusados, não mencionados ou indisponíveis e união de páginas diretas e de portfólio em `FacebookConnection.test.ts`. A execução teve 20 falhas por rotas ausentes e 2 respostas 404 coincidentes, ainda sem validar as guardas. Restam os demais testes de Facebook, a implementação e a verificação; registrar o controlador de callback no TestServer.

- [ ] Rodada 6 desta sessão: traduzidos os contratos de seleção entre páginas paginadas, recusa de identidade não oferecida, armazenamento do token escolhido e confirmação expirada em `FacebookConnection.test.ts`. A suíte tem 11 falhas por rotas ausentes e dois retornos 404 compatíveis, mas ainda sem comprovar as guardas; falta traduzir os demais casos antes de implementar Facebook. O callback Facebook deverá ser registrado no `TestServer` quando existir.

- [ ] Rodada 5 desta sessão: traduzidos testes Facebook de guarda por papel, rede desabilitada, sessão ausente, cancelamento, estado divergente e perda de acesso durante OAuth em `FacebookConnection.test.ts`. Execução: 10 falhas por rotas ausentes, 1 resposta 404 compatível com rede desabilitada mas ainda sem comprovar a guarda. Restam os demais casos, implementação e validação completa; registrar o futuro controlador do callback Facebook no TestServer antes de validar esses testes.
- [ ] Rodada atual: paginação preserva a URL de continuação da Meta e o adaptador de Página não anuncia nem tenta renovar tokens pelo Instagram Login; 186 testes de serviço e 43 do callback passaram. A lista de páginas e os casos obrigatórios constam na matriz abaixo. Iniciada a etapa Facebook: adicionados casos de ausência de páginas e de token; suíte Facebook tem 2 testes passando e 13 falhando enquanto as rotas não existem. Compilação da API indisponível: `tsc` não está instalado no ambiente.
- [x] Rodada 1 desta sessão: 58 testes direcionados passaram (Facebook, interface e permissões Instagram), além de 5 testes de saúde Facebook. Corrigida a paginação de permissões e o reinício do consentimento legado quando a concessão é desconhecida; teste legado de recusa posterior usa sessão sem escopos registrados. Permanecem casos de consentimento legado, confirmação, portfólio e interface.
- [x] Rodada 4 desta sessão: nove suítes direcionadas passaram (228 testes); caso adicional de continuação incompleta passou (75 testes na suíte). A confirmação divergente já estava coberta pelo serviço e o checklist foi corrigido. Instagram via Facebook concluído para os casos obrigatórios; iniciada a tradução dos testes Facebook. Dois testes de autorização falham com 404, rota ainda inexistente; os demais casos e a implementação continuam pendentes.
- [ ] Rodada 3 desta sessão: consultada a referência no host; extraída a união de páginas Meta com teste de retenção de páginas sem token e filtro de publicáveis. Quatro suítes direcionadas passaram (112 testes); o teste da interface para sessão expirada passou. A compilação da API não pôde rodar: `tsc` ausente no contêiner. Ainda faltam casos obrigatórios da etapa 1; Facebook não iniciado.
- [ ] Rodada 1 desta sessão atual: traduzidos casos de limitação de requisições, falha do índice, índice paginado e concorrência das bordas de portfólio; 74 testes de páginas gerenciadas passaram. A etapa Instagram via Facebook ainda tem casos obrigatórios pendentes e Facebook não foi iniciado.
- [ ] Rodada 7 desta sessão: o callback consulta a identidade profissional legada e a confirmação preserva o registro original, com verificação da credencial e identidade antes de migrar. O teste com IDs opacos passou; sete suítes direcionadas passaram (201 testes) e o TypeScript da API compilou. Contas legadas que ainda possuem automação não são migradas automaticamente; falta tratar essa condição e traduzir os demais casos Meta obrigatórios antes de marcar Instagram via Facebook como concluído. Facebook permanece não iniciado.

- [ ] Rodada 6 desta sessão: traduzidos os casos de índice de portfólio recusado ou limitado e de recusa definitiva de uma aresta com verificação de completude no fluxo Instagram; a suíte de páginas gerenciadas passou (66 testes). Traduzida também a reconexão de conta legada que precisa consultar o ID profissional: o teste falha no callback (`error` em vez de `select`), pois o alvo ainda é filtrado pelo ID antigo. Falta implementar a migração segura dessa identidade e concluir os demais contratos obrigatórios da etapa 1; Facebook permanece não iniciado.

- [ ] Rodada 5 desta sessão: traduzido e aprovado no callback o caso de nome nulo no perfil, verificando a oferta e a conta salva com o nome de usuário. Quatro suítes direcionadas passaram (188 testes). Permanecem pendentes os contratos Meta compartilhados e casos do callback; Facebook ainda não iniciado.

- [ ] Rodada 4 desta sessão: traduzido o limite de prazo em me/accounts; o teste falhou antes da correção, e a paginação agora interrompe antes de buscar uma continuação após o prazo. Quatro suítes direcionadas passaram (92 testes). O teste do callback também confirmou que o nome da página aparece na seleção e é salvo quando a consulta ao perfil expira (1 teste passou). Permanecem casos obrigatórios da lista Meta compartilhada e do callback; Instagram via Facebook ainda não concluído e Facebook não iniciado.

- [ ] Rodada 2: traduzidos casos do orçamento compartilhado de continuações, completude de cursor externo e sete códigos transitórios no fluxo Instagram e preservação de perfil na reconexão após timeout; cinco suítes direcionadas passaram juntas (131 testes). Os contratos Meta compartilhados e casos de callback ainda estão pendentes; Facebook não iniciado.
- [x] Rodada atual: traduzida a classificação de saúde para recusas confirmadas de token de página (códigos 190 e 100), com testes que falharam antes da correção; códigos transitórios e corpos 4xx interpretáveis também cobertos. Sete suítes passaram (201 testes), seguidas da suíte do adaptador ampliada (63 testes). Permanecem casos da lista Meta compartilhada e do callback; Facebook não iniciado.
- [ ] Rodada 1 desta sessão: corrigida a classificação de resposta Graph 4xx com array JSON válido como recusa confirmada; o teste reproduziu a divergência antes da correção. Cinco suítes direcionadas passaram (135 testes). Permanecem casos da lista Meta compartilhada e do callback; etapa Instagram via Facebook ainda incompleta e Facebook não iniciado.

- [ ] Rodada 6: o índice de portfólios agora aplica o limite de 100 após descartar IDs ausentes e só considera a paginação incompleta quando há continuação, como no TryPost. A confirmação preserva e verifica páginas que compartilham um Instagram, salvando a última para a identidade. Três testes foram acrescentados; quatro suítes Meta e a seleção passaram (84 testes). Contratos Meta compartilhados continuam pendentes; Facebook ainda não iniciado.

- [ ] Rodada 5: alinhada a classificação de erros das arestas de portfólio ao GraphError: código desconhecido ou ausente em resposta JSON com is_transient não torna a leitura incompleta; HTTP 429 e 500 continuam transitórios. Testes reproduziram as divergências antes da correção. Cinco suítes direcionadas passaram (120 testes). A confirmação de páginas com o mesmo Instagram e contratos Meta compartilhados continuam pendentes; Facebook não iniciado.

- [ ] Rodada atual: IDs numéricos de portfólio são convertidos para strings na descoberta, conforme a referência. Cinco suítes direcionadas passaram (115 testes). O contrato de completude compartilhado e a confirmação seguem pendentes; Facebook não foi iniciado. O executador obrigatório contém `docker start` para dois contêineres, em conflito com a proibição de iniciá-los; não voltar a executá-lo sem resolver esse conflito.

- [ ] Rodada 2: teste reproduziu rejeição indevida de ID de portfólio com hífen; descoberta agora aceita IDs opacos e codifica o segmento. Quatro suítes Meta passaram (75 testes); um teste adicional confirmou IDs numéricos. A paridade de confirmação e completude continua pendente; Facebook ainda não iniciado.
- [ ] Rodada 1: referência consultada no host; teste traduzido demonstrou que IDs opacos de Instagram eram descartados, corrigido na descoberta. Paginação, páginas, permissões e autorização: 74 testes passaram. Permanecem confirmação para páginas com o mesmo Instagram e contratos Meta compartilhados; Facebook ainda não iniciado pela ordem solicitada.
- [ ] Rodada 4: consultada a referência no host. Um teste reproduziu página vinculada com token vazio sendo descartada; corrigida a classificação para falta de acesso. As cinco suítes direcionadas de paginação, páginas, permissões, autorização e callback passaram (116 testes). A paridade Meta compartilhada e a seleção de páginas com o mesmo Instagram continuam pendentes; Facebook ainda não iniciado.
| Threads | Troca de código e token longo, inspeção de escopos por `debug_token`, perfil, confirmação, reconexão, desconexão, renovação e verificação de saúde; credenciais próprias (`THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET`) | [x] Casos de Threads e dos contratos compartilhados traduzidos ou justificados na rastreabilidade | [x] Paridade Threads validada; ver rodada final |
| TikTok | OAuth próprio (`TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET`), troca de código, perfil conforme os escopos concedidos, confirmação, reconexão, desconexão, renovação com refresh token e verificação de saúde | [x] Casos de TikTok e dos contratos compartilhados traduzidos ou justificados na rastreabilidade | [x] Paridade TikTok validada; ver rodada final |
| YouTube | OAuth Google próprio (`YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`), troca de código com acesso offline, seleção múltipla dos canais do login, reconexão, desconexão, grants alternativos, renovação e verificação de saúde | [x] Casos de YouTube e dos contratos compartilhados traduzidos ou justificados na rastreabilidade | [x] Implementado; suítes direcionadas e completa passaram |
| Pinterest | OAuth próprio (`PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET`), troca de código com Basic auth, perfil por `user_account`, confirmação, reconexão, desconexão, renovação com refresh token, verificação de saúde e quadros (listar, atualizar, pesquisar, capas, criar) no canal | [x] Casos de Pinterest e dos contratos compartilhados traduzidos ou justificados na rastreabilidade | [x] Paridade Pinterest validada; ver rodada final |
| Telegram | Bot próprio (`TELEGRAM_ENABLED`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_API`, `TELEGRAM_DEEP_LINK`): comando `/connect <código>` assinado e de uso único, webhook `/webhooks/incoming/telegram` autenticado por cabeçalho secreto, prova de chat por `getChat`, reconexão sem trocar de chat, resultado por nonce, saúde diária e diálogo | [x] Casos de Telegram traduzidos ou justificados na rastreabilidade | [x] Implementado; suítes direcionadas aprovadas |
| Transversal | Contratos de Instagram existentes | [x] Grade, permissões, estados OAuth, desconexão, unicidade, ordem, fuso, horários e meta traduzidos ou justificados na rastreabilidade | [x] Implementado; suítes direcionadas e completa passaram; ver rodada final transversal |

- [x] Rodada final transversal: implementados `ChannelPermissions.ts` (mapa único de escopos por rede e recurso, `missing`, `permits`, `blockingFeature`, escopos pedidos conforme o `*_SCOPES` da instalação, o que generaliza `tiktokMissingFeatures` para as sete redes), `ChannelDefaults.ts` (novo canal nasce com fuso UTC, meta 3, horários gerados e posição após os demais; reconectar não toca nesses campos), `ChannelSettings.ts` e as rotas `GET/PUT :accountId/settings`, `POST :accountId/settings/generate`, `POST :accountId/settings/copy` e `PUT order` em `SocialChannels.ts`, o cronograma semanal compartilhado em `packages/shared/src/posting-schedule.ts` (sete dias, até 4 horários por dia, janelas recomendadas por rede, meta 1 a 28, fuso IANA canonizado), `InstagramConnectionSelection.discard` (abandonar uma conexão do Instagram via Facebook e iniciar outra descarta as identidades ofertadas), e na interface `ChannelSettingsDialog`, `ChannelPostingGoalDialog`, confete respeitando movimento reduzido, linhas com fuso, meta e horários, filtro por rede, botões de mover para cima e para baixo com reversão em lista obsoleta, avisos de permissões por canal (membros veem a mensagem para administradores) e de conexão perdida, e dica de renovar no diálogo de desconectar, em inglês e pt-BR. `SocialChannelDto` ganhou `timezone`, `postingGoal`, `postingSchedule`, `position` e `missingPermissions`. Desvios em relação ao TryPost: não há fuso por usuário, então o fuso inicial é UTC e o seletor sugere o do navegador primeiro; os membros leem a lista de canais (só administradores alteram); a barra lateral lista os canais (avatar, submenu com Publicar e configurações, arrastar para reordenar, Esc cancela, rolagem automática na borda, controles só para administradores) e a aba de canais mantém os botões de mover como alternativa por teclado, sem contagem de agendados por canal (a API de canais do Plunk não a expõe) e sem busca de canais pela barra lateral (o Plunk tem a paleta ⌘K global); a desconexão pede a palavra-chave digitada (`disconnect`, pt-BR `desconectar`) com botão Copiar, como no TryPost, embora seja local e reversível; a lista de canais mostra 25 por vez e carrega a próxima página ao rolar (paginação no cliente, pois a API devolve todos os canais, e a busca cobre os canais ainda não exibidos); o diálogo Conectar um novo canal usa duas colunas; o consentimento padrão do Facebook pede `read_insights`, `pages_read_user_content` e `pages_manage_engagement` como o TryPost (`FACEBOOK_SCOPES` os restringe); cada rede tem seu salvamento em vez de um `connectIdentity` central e a confirmação é de uso único, em vez da trava por rede. Etapa 4 (B1/B2, feito em 01/12/2026): remoção dos posts do canal ao desconectar, reordenação da fila ao mudar o fuso e bloqueio pela permissão (`ChannelPermissions.blockingFeature`, ao agendar e ao mover de horário). Pendente: a grade de posts publicados.
- [x] Rodada final Telegram: implementados `TelegramApi.ts` (URLs do Bot API, `getChat`, foto do chat, `setWebhook`), `TelegramConnection.ts` (código assinado com `SOCIAL_TOKEN_ENCRYPTION_KEY`, consumo único por nonce, bloqueio por workspace, upsert por chat, resultado por nonce), `TelegramWebhooks.ts` (cabeçalho `X-Telegram-Bot-Api-Secret-Token` comparado em tempo constante, corpo limitado a 256 KB, 204 sempre, nenhum segredo em log), rotas `POST telegram/connect` e `GET telegram/connections/:nonce` em `SocialChannels.ts`, verificação diária em `social-account-maintenance.ts` (400/403 expiram o canal; 401, 5xx, 429 e rede não), cartão, detalhes e passo do bot na interface (`TelegramConnectStep.tsx`) em inglês e pt-BR, e `yarn workspace api telegram:set-webhook`. Diferenças em relação ao TryPost: o código também carrega o administrador que o pediu, revalidado ao chegar do chat; o bloqueio é tomado antes de gastar o código; o resultado chega por consulta (sem websocket); reações de posts, telemetria e `message_reaction_count` ficam fora; fuso e horários iniciais pertencem ao escopo transversal.

- [x] Rodada final Threads: implementados adaptador (`ThreadsAdapter.ts`), conexão com confirmação (`ThreadsConnection.ts`), rotas de conexão/oferta/confirmação em `SocialChannels.ts`, callback `/threads/callback`, renovação e verificação de saúde em `social-account-maintenance.ts`, cartão e detalhes na grade, confirmação e reconexão na interface, com credenciais próprias (`THREADS_ENABLED`, `THREADS_CLIENT_ID`, `THREADS_CLIENT_SECRET`, `THREADS_SCOPES`) nos três arquivos de ambiente. Testes novos: `ThreadsConnection.test.ts` (77), `ThreadsConfig.test.ts` (9), 17 casos de saúde em `SocialAccountMaintenance.test.ts`, 20 em `SocialChannelsSettings.test.tsx` e 2 em `instagramConfig.test.ts`. Suíte completa: 146 arquivos, 2787 testes aprovados; tsc de `apps/api`, `packages/shared`, `apps/mcp` e `apps/web` com saída 0; `prisma migrate diff --exit-code` sem diferenças (sem mudança de esquema, `platform` é texto). Divergências deliberadas: token Threads já vencido não é renovado (marcado para reconexão) e a conexão só grava a conta após a confirmação, como na referência. Fora do escopo: publicação e respostas encadeadas (compositor).

- [x] Rodada final TikTok: implementados adaptador (`TikTokAdapter.ts`), conexão com confirmação (`TikTokConnection.ts`), rotas de conexão/oferta/confirmação em `SocialChannels.ts`, callback `/tiktok/callback`, renovação com refresh token rotativo e verificação de saúde (renovação e nova checagem diante de 401) em `social-account-maintenance.ts`, cartão, detalhes e confirmação na interface, com credenciais próprias (`TIKTOK_ENABLED`, `TIKTOK_CLIENT_ID`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_SCOPES`) documentadas nos três arquivos de ambiente. Fora do escopo: criador/privacidade de publicação, textos de conformidade do composer (`TikTokI18nStringsTest`), resolução de ID de vídeo e telemetria. `PlatformConnectableOptionsTest` (recursos de TikTok: imagens e vídeos, sem texto puro, com análises) coberto pelos recursos exibidos em `the info button opens the TikTok details and back returns to the grid`. Desvio: o status de permissões faltantes fica em `tiktokMissingFeatures` (testado) e nas capacidades `publish`/`insights` do canal; a lista de avisos por canal pertence à etapa transversal.

- [x] Rodada final YouTube: implementados adaptador (`YouTubeAdapter.ts`: URL de consentimento com `access_type=offline` e `prompt=select_account consent`, troca de código, listagem de canais `mine=true`, renovação sem rotação do refresh token, verificação por `channels?part=id`), conexão com confirmação de seleção múltipla (`YouTubeConnection.ts`; as credenciais do login são compartilhadas entre os canais ofertados), rotas em `SocialChannels.ts`, callback `/youtube/callback`, renovação e saúde no job de manutenção (compartilhado com TikTok), cartão e detalhes na grade, inglês e pt-BR. Escopos como alternativas (`YOUTUBE_FEATURE_SCOPES`): qualquer escopo de upload satisfaz a publicação. Divergências deliberadas: credenciais dedicadas (`YOUTUBE_CLIENT_ID`/`YOUTUBE_CLIENT_SECRET`) em vez do app Google compartilhado com o login; sem `userinfo` (o `google_user_id` do meta não é lido em lugar nenhum). Publicação (Shorts e vídeo) fica para a etapa 4.
- [x] Rodada final Pinterest: implementados adaptador (`PinterestAdapter.ts`: consentimento com escopos separados por vírgula, troca de código com Basic auth, perfil por `user_account` com `id` ou, na falta dele, o nome de usuário, renovação sem exigir rotação do refresh token, verificação por `user_account`, listagem de quadros por bookmark com limite de páginas e criação de quadro), conexão com confirmação de um perfil (`PinterestConnection.ts`; a confirmação devolve `accountId` e `created`), rotas de conexão, oferta e confirmação em `SocialChannels.ts`, callback `/pinterest/callback`, quadros no canal (`PinterestBoards.ts`; leitura em cache de cinco minutos, `?refresh=true` e criação, para qualquer membro do workspace, com as três mensagens da referência), renovação (um dia de antecedência) e saúde em `social-account-maintenance.ts`, cartão e detalhes na grade, confirmação, botão Quadros e diálogo de quadros na interface, com `PINTEREST_ENABLED`, `PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET` e `PINTEREST_SCOPES` documentados nos três arquivos. Desvios: o redirecionamento deriva de `API_URI` (sem `PINTEREST_CLIENT_REDIRECT`) e a URL da API é fixa (sem `PINTEREST_API`), como nas demais redes; não há rota por chave de API nem ferramenta MCP de canais no Plunk, então os casos de API e MCP dos quadros ficam como não aplicáveis, com a versão web coberta; a renovação sem `expires_in` assume 30 dias; quem não é membro recebe 404 em vez de 403; publicação de Pins e a escolha do quadro de um Pin ficam para as etapas 4–6.
- [ ] Rodada 3 atual: testes novos reproduziram a classificação divergente dos códigos Graph 341 e 613 na leitura de arestas; corrigida conforme GraphError da referência. Seis suítes direcionadas passaram (125 testes). Também congelados no estado OAuth os escopos solicitados para o callback; teste novo falhou antes da correção e quatro suítes passaram (59 testes); callback com mudança de configuração também passou. A compilação da API não rodou porque tsc não está disponível no contêiner. Permanecem contrato compartilhado de completude e seleção de páginas com o mesmo Instagram; Facebook ainda não iniciado pela ordem solicitada.
- [ ] Rodada atual: traduzido e corrigido o tratamento de cursor repetido em arestas de portfólio, limitado ao orçamento compartilhado de 25 continuações; o teste falhou antes da correção. Quatro suítes Meta passaram (67 testes). Também alinhados os escopos solicitados com os requisitos de identidade e publicação e a recusa apenas quando falta a permissão de publicação; 67 testes Meta e 39 testes de callback passaram. Permanecem contratos de completude, consentimento congelado e seleção; Facebook ainda não iniciado pela ordem solicitada.
- [x] Criar o plano antes de editar testes ou código.
- [x] Revisar e validar os sete casos de `InstagramProviderTest.php`: seis já cobertos pelo adaptador existente e caso de nome ausente traduzido; 41 testes do adaptador passaram na suíte direcionada.
- [ ] Rodada 4: referência conferida no host. Teste novo confirma preservação de páginas distintas com o mesmo Instagram na descoberta; seleção ainda deduplica por identidade e precisa de paridade. Paginação e guarda que impede renovação de token de página já têm testes; escopos compartilhados e contratos restantes ainda pendentes. Suítes de autorização, paginação, páginas e callback: 99 testes passaram. Facebook não iniciado, conforme a ordem solicitada.
- [x] Traduzir para o fluxo Instagram via Facebook os casos de paginação simples, múltipla, página inicial vazia, falhas HTTP/rede, cursor repetido, limite e proteção contra host externo; dez testes passaram. Ainda é necessário aplicar esses contratos ao fluxo Facebook e cobrir os demais casos do paginador.
- [x] Traduzir oito cenários de portfólios Meta para `InstagramFacebookManagedPages.test.ts` (descoberta, deduplicação de token, páginas sem token, permissão e falhas parciais); oito testes direcionados passaram. Os casos restantes e o fluxo Facebook continuam pendentes.
- [x] Acrescentar cinco cenários de múltiplos portfólios, IDs ausentes, falha da lista direta, acesso ausente e lista vazia em `InstagramFacebookManagedPages.test.ts`; 13 testes direcionados passaram.
- [x] Traduzir cenários adicionais de recusa e limitação de portfólio (incluindo códigos 4 e 32) no fluxo Instagram; 17 testes direcionados passaram. A propriedade de completude da lista ainda requer testes do contrato compartilhado.
- [x] Acrescentar quatro testes de URL de autorização, troca de conta, escopos configurados e configuração Meta para Instagram via Facebook em `InstagramFacebookAuthorization.test.ts`; quatro testes direcionados passaram. A autorização Facebook ainda precisa de testes próprios.
- [x] Acrescentar testes de continuação de portfólio e retenção da lista direta em falha de continuação; 19 testes direcionados passaram. Lacuna: a referência também preserva páginas anteriores da própria aresta e sinaliza incompletude; ainda requer contrato e correção.
- [x] Executar juntas as três suítes de autorização, portfólios e paginação Instagram via Facebook: 33 testes passaram.
- [x] Acrescentar testes de recusa explícita de escopos no fluxo Instagram via Facebook; 21 testes direcionados passaram.
- [x] Traduzir o caso de `paging.next` malformado para Instagram via Facebook. A suíte direcionada registra 10 testes passando e um falhando: o adaptador retorna `INVALID_RESPONSE` em vez de encerrar a paginação. Correção pendente após a tradução dos testes.
- [x] Traduzir retenção de páginas lidas antes da falha de continuação e descarte antes da consulta de perfil. Suíte direcionada: 22 passaram e um falhou porque a aresta perde páginas anteriores; falta corrigir e testar o contrato comum de completude.
- [x] Traduzir fallback para nome de usuário e falha de consulta do perfil no serviço Instagram via Facebook; os dois testes passaram. Ainda faltam timeout e testes do callback.
- [x] Traduzir descarte de páginas sem Instagram entre resultados paginados no serviço; teste direcionado passou. Ainda falta verificar o callback.
- [x] Traduzir conexão de duas identidades Instagram no mesmo workspace e reforçar a verificação de estado expirado sem gravação; dois testes direcionados passaram.
- [x] Executar a suíte `InstagramOAuth.test.ts` completa: 19 testes passaram, incluindo reconexão preservando o registro local e seleção via Facebook.
- [x] Parametrizar a recusa para cada uma das sete permissões obrigatórias Instagram via Facebook, incluindo publicação: sete testes passaram. Falta exercitar configuração unificada pelo callback.
- [x] Traduzir a recusa de conexão direta de identidade já vinculada via Facebook; teste direcionado passou, preservando o registro e credencial existentes. Falta cobrir alias profissional distinto.
- [x] Integrar a resposta real do provedor com IDs distintos de aplicativo e profissional ao callback e à seleção: conexão nova armazena a identidade profissional e a colisão com Facebook é recusada sem alterar a credencial. Dois testes direcionados passaram.
- [x] Traduzir troca de Facebook para Instagram na reconexão e recusa de outra identidade, preservando registro, fuso, meta e posição; dois testes direcionados passaram. A troca inversa continua pendente.
- [x] Traduzir troca de Instagram para Facebook na reconexão e recusa de outra identidade pelo callback real. Após alinhar o erro esperado à referência, um teste passou e outro falhou: o callback retorna `wrong_account` em vez de `page_not_found`; correção pendente após a tradução dos testes.
- [x] Exercitar configuração unificada Meta do início ao callback com permissão de publicação ausente: autorização conserva estado, não oferece contas nem grava dados; teste direcionado passou.
- [x] Traduzir paginação de páginas até o seletor no callback, com login legado, configuração unificada e primeira página vazia; três testes direcionados passaram. A finalização da opção selecionada já é coberta separadamente.
- [x] Traduzir falha de continuação no callback: não oferece contas parciais, consulta perfis ou grava canais; teste direcionado passou.
- [x] Traduzir colisão de identidade direta no callback Facebook e seleção expirada no contrato de API; dois testes direcionados passaram. A apresentação visual de expiração permanece pendente.
- [x] Executar o arquivo completo de callbacks após as traduções desta sessão: 32 passaram e um falhou pela divergência `page_not_found`/`wrong_account` registrada acima.
- [x] Corrigir a tradução do paginador para exigir interrupção ao receber `paging.next` fora do host, como no TryPost; a expectativa anterior aceitava continuar no host confiável e não tinha paridade. Suíte direcionada: dez passaram e dois falharam (host externo e `next` malformado), aguardando implementação após a tradução.
- [x] Traduzir interrupção de cursor externo em uma aresta de portfólio, retenção da página já lida e proteção da credencial; falta expor e testar o indicador de completude compartilhado. Suíte direcionada: 30 passaram e dois falharam (cursor externo e retenção após falha), aguardando implementação após a tradução.
- [x] Ampliar a classificação de erros do adaptador Instagram com códigos transitórios Meta 1, 4, 17, 80001 e rejeição 100; 46 testes do adaptador passaram. Falta o contrato compartilhado de saúde.
- [x] Traduzir o caso de renovação Instagram com resposta de falha não interpretável, que deve ser tratada como indisponibilidade transitória. Teste direcionado falhou: o adaptador retorna `INVALID_RESPONSE`; corrigir após a tradução.
- [x] Traduzir em teste de componente as instruções de troca de conta, retorno à seleção e reinício com indicador de troca para Instagram via Facebook. O teste direcionado passou após gerar e compilar os pacotes; fluxo Facebook e contexto de retorno ainda precisam de cobertura própria.
- [x] Ampliar os testes Meta no adaptador Instagram para código 32 e resposta 4xx sem corpo interpretável ou sem objeto de erro. Na suíte de 51 casos, 49 passaram; verificação e renovação com corpo não interpretável falham com `INVALID_RESPONSE` em vez de indisponibilidade. A classificação definitiva de rejeição na verificação e o contrato para Facebook e Threads seguem pendentes.
- [x] Traduzir no callback Instagram via Facebook falha de timeout na consulta do perfil com finalização da conexão e descarte de página sem Instagram entre páginas paginadas; os dois testes direcionados passaram. O timeout é simulado pela rejeição `TimeoutError`, sem aguardar o prazo real de rede.
- [x] Traduzir a conexão completa de identidade descoberta em portfólio comercial Facebook, incluindo seleção e credencial da página criptografada; teste direcionado passou.
- [x] Traduzir descarte antecipado de identidade já conectada antes da consulta de perfil no callback. Teste direcionado falhou: o Plunk filtra corretamente a oferta, mas consulta o perfil da identidade que será descartada. Correção pendente após tradução dos testes.
- [x] Traduzir erro de acesso à página vinculada sem token no callback, sem consulta ao perfil nem gravação de canal; teste direcionado passou.
- [x] Traduzir consulta de 45 perfis em rodadas concorrentes limitadas, verificando todos os resultados e máximo de 20 requisições simultâneas; teste direcionado do serviço passou. A contagem de identidades na oferta do callback ainda precisa de cobertura.
- [x] Reexecutar paginação, páginas gerenciadas, adaptador e callback Instagram via Facebook: 135 testes passaram. As correções anteriormente registradas como falhas já estão presentes; a referência `../trypost` não está montada no contêiner desta rodada, impedindo conferir os contratos restantes de páginas e renovação. Facebook permanece pendente.
- [x] Adicionar teste de continuação com cursor somente em `paging.next` e corrigir a leitura; teste falhou antes da correção e passou depois.
- [x] Traduzir leitura única do índice de portfólios e marcar como incompleto quando há continuação; teste falhou antes da correção. As suítes direcionadas de paginação, páginas gerenciadas, adaptador e callback passaram: 137 testes. A referência continua indisponível no contêiner; faltam conferir quais páginas são mantidas e a renovação antes de iniciar Facebook.
- [x] Acrescentar teste para ciclo de cursores não consecutivos e interromper a paginação antes de repetir uma requisição; 14 testes direcionados passaram. A referência TryPost segue indisponível no contêiner; páginas mantidas e renovação continuam pendentes.
- [x] Reexecutar as quatro suítes existentes de paginação, páginas gerenciadas, adaptador e callback: 138 testes passaram. Nesta rodada, a referência `../trypost` continua ausente do contêiner; os contratos de páginas mantidas e renovação não puderam ser conferidos, e Facebook permanece pendente.
- [ ] Rodada atual: referência Meta consultada no host. Traduzida a preservação de recusa explícita quando uma continuação da consulta de permissões falha, inclusive junto de uma entrada sem identificador; o teste falhou antes de cada correção. Ajustadas três simulações de callback para responder à consulta de portfólios. Sete suítes direcionadas passaram, com 161 testes. Permanecem contratos de permissões e lista compartilhada; Facebook não iniciado pela ordem solicitada.
- [ ] Rodada 7: referência Meta consultada no host. Traduzido o fallback quando a consulta de permissões falha e há escopos configurados; teste falhou antes da correção. Paginação, páginas gerenciadas, autorização e novo teste de permissões: 64 testes passaram. Permanecem contratos de permissões e lista compartilhada; Facebook não iniciado pela ordem solicitada.
- [ ] Rodada 6: corrigido também o ciclo de paginação que repetia a URL inicial; teste falhou antes da correção e as suítes de paginação e páginas passaram (59 testes). O teste de manutenção confirmou que token de página não usa renovação Instagram (1 teste passou). Corrigida a deduplicação de páginas com token cujo objeto Instagram não contém ID, preservando a primeira página antes de filtrar identidades, como na referência. Teste novo falhou antes da correção; 152 testes direcionados passaram (paginação, páginas, autorização, adaptador e callback). Permanecem a paridade de permissões/completude e a implementação Facebook; não considerar a etapa concluída.
- [ ] Rodada 5: referência Meta lida no host; corrigida a ordem estável das páginas deduplicadas pela primeira ocorrência com token, com teste que falhou antes da correção. Paginação, páginas e autorização: 61 testes passaram. Permanecem contratos compartilhados de completude e permissões; Facebook não iniciado, respeitando a ordem.
- [ ] Rodada 3: referência Meta consultada no host; testes para continuação em branco e paginação nula falharam antes das correções; 55 testes de paginação e páginas gerenciadas passaram. A deduplicação por página e a ausência de renovação de token de página foram conferidas; contratos de permissões e lista compartilhada ainda pendentes. Facebook ainda não iniciado pela ordem solicitada.
- [ ] Rodada 2: referência consultada no host. Corrigidos URL de continuação inválida, falha de continuação após página vazia e resultado filtrado de percurso incompleto; três testes adicionados falharam antes das correções. Suítes direcionadas de paginação, páginas, callback, adaptador e manutenção: 160 testes passaram. Persistem diferenças no contrato de permissões e na extração compartilhada Meta; Facebook ainda não iniciado pela ordem solicitada.
- [ ] Rodada anterior: referência consultada no host. Corrigidos limite de 100 páginas no percurso principal, uso da URL de continuação e deduplicação por página antes de filtrar Instagram; 140 testes direcionados passaram. Tokens de página não têm renovação na referência; teste de manutenção passou. Ainda faltam contratos Meta antes de iniciar Facebook. Facebook permanece pendente.
- [ ] Rodada 18 bloqueada: `../trypost` continua ausente no contêiner permitido. As suítes existentes de paginação, páginas gerenciadas, callback e adaptador passaram (138 testes), mas não comprovam os contratos de páginas mantidas e renovação da referência. Facebook permanece pendente, conforme a ordem solicitada; nenhuma etapa foi concluída nesta rodada.
- [ ] Rodada 17 bloqueada: a referência `../trypost` continua ausente do contêiner permitido; a busca em `/app`, `/tmp`, `/mnt` e `/opt` não encontrou `ManagedPages.php`, `GraphPaginator.php` ou `FacebookControllerTest.php`. A conferência das páginas mantidas e da renovação depende da referência; Facebook permanece pendente pela ordem solicitada. Nenhuma etapa foi concluída.
- [ ] Rodada 16 bloqueada: a referência `../trypost` continua ausente do contêiner permitido; a busca por `ManagedPages.php`, `GraphPaginator.php` e `FacebookControllerTest.php` não encontrou os arquivos. Permanecem pendentes a conferência das páginas mantidas e da renovação no Instagram via Facebook e, pela ordem exigida, os testes e a implementação do Facebook. Nenhuma etapa foi concluída nesta rodada.
- [ ] Rodada 15 bloqueada: `../trypost` permanece ausente do contêiner permitido; a busca por `ManagedPages.php` e `FacebookControllerTest.php` não encontrou os arquivos. Não foi possível conferir os contratos de páginas mantidas e renovação nem traduzir os testes Facebook na ordem exigida; nenhuma etapa foi concluída.
- [ ] Rodada 14 bloqueada: a referência `../trypost` continua ausente do contêiner permitido; a busca por `ManagedPages.php` e `FacebookControllerTest.php` não encontrou os arquivos. Os contratos de páginas mantidas e renovação e os testes Facebook solicitados não podem ser conferidos ou traduzidos; nenhuma etapa foi concluída.
- [ ] Rodada 13 bloqueada: `../trypost` não está montado no contêiner permitido e a busca por `ManagedPages.php` e `FacebookControllerTest.php` não encontrou os arquivos. A primeira etapa ainda exige a referência para confirmar páginas mantidas e renovação; Facebook continua pendente pela ordem solicitada. Nenhuma etapa foi concluída.
- [ ] Rodada 12 bloqueada: a referência `../trypost` continua ausente no contêiner permitido; a busca não encontrou `ManagedPages.php`. Sem a referência não é possível conferir páginas mantidas e renovação nem traduzir os testes Facebook exigidos; nenhuma etapa foi concluída.
- [ ] Rodada 11 bloqueada: `../trypost` continua ausente no contêiner permitido; `ManagedPages.php` e `FacebookControllerTest.php` não foram encontrados. A conferência das três correções e a tradução dos testes Facebook dependem da referência; nenhuma etapa foi concluída nesta rodada.
- [ ] Rodada 10 bloqueada: a referência `../trypost` e os arquivos `ManagedPages.php` e `FacebookControllerTest.php` continuam ausentes do contêiner permitido. Não é possível conferir os contratos restantes nem traduzir os testes Facebook exigidos; nenhuma etapa foi concluída.
- [ ] Rodada 9 bloqueada: a referência `../trypost` continua ausente do contêiner permitido. As suítes existentes de paginação, páginas gerenciadas e autorização passaram (52 testes), mas não permitem confirmar os contratos restantes nem traduzir os testes Facebook; nenhuma etapa foi concluída.
- [ ] Rodada 8 bloqueada: `../trypost` permanece ausente do contêiner permitido; a busca no sistema de arquivos não encontrou a referência. As quatro suítes existentes de paginação, páginas gerenciadas, adaptador e callback passaram (138 testes), mas não comprovam os contratos restantes nem permitem traduzir os testes Facebook. Nenhuma etapa foi concluída.
- [ ] Rodada 7 bloqueada: a referência `../trypost` continua ausente do contêiner permitido; é necessário disponibilizar os arquivos e testes da referência para concluir as três correções e iniciar Facebook na ordem solicitada. Nenhuma implementação ou teste foi alterado nesta rodada.
- [ ] Rodada 6 bloqueada: `../trypost` não está montado no contêiner; sem os arquivos e testes de referência não é possível conferir as páginas mantidas e a renovação, nem traduzir os testes Facebook exigidos. Nenhuma etapa foi marcada como concluída.
- [ ] Traduzir todos os casos aplicáveis antes da implementação. Registrar os destinos e os casos de dados efetivamente portados.
- [ ] Implementar em incrementos, rodar os testes direcionados e atualizar este progresso após cada incremento. Suíte completa quando uma rede estiver pronta.

## Rastreabilidade dos testes

Cada entrada identifica um caso original pelo arquivo e linha. Quando há dados parametrizados, traduzir os exemplos das redes do escopo. **Planejado** indica o nome do teste de destino, ainda sem cobertura demonstrada. **Existente** referencia um teste que já está no Plunk e precisa de verificação na suíte.

Os testes de API e serviços rodam no projeto Vitest `plunk`, os componentes no projeto `web` e as ferramentas MCP no projeto `mcp`. Nas tabelas, os nomes planejados de casos repetem o nome da referência, salvo adaptações explicitadas. Para rotas e permissões, a tradução usa sessão, erro e proteção de origem equivalentes no Plunk.

### `tests/Feature/Social/BlueskyControllerTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 22 | bluesky connect page can be rendered | Fora do escopo — rede explicitamente excluída. |
| 28 | user can connect bluesky account with valid credentials | Fora do escopo — rede explicitamente excluída. |
| 64 | user cannot connect bluesky with invalid credentials | Fora do escopo — rede explicitamente excluída. |
| 86 | bluesky refuses login without a confirmed email and discards pending credentials | Fora do escopo — rede explicitamente excluída. |
| 127 | bluesky rechecks email at finish and keeps an existing account unchanged on refusal | Fora do escopo — rede explicitamente excluída. |
| 173 | bluesky refuses malformed login sessions before offering an identity | Fora do escopo — rede explicitamente excluída. |
| 203 | bluesky refuses an older pending connection when session verification cannot confirm the account | Fora do escopo — rede explicitamente excluída. |
| 227 | the bluesky email confirmation message exists in every locale | Fora do escopo — rede explicitamente excluída. |
| 235 | bluesky discards pending credentials when session verification cannot connect | Fora do escopo — rede explicitamente excluída. |
| 253 | user can connect multiple bluesky accounts | Fora do escopo — rede explicitamente excluída. |
| 287 | bluesky connection validates required fields | Fora do escopo — rede explicitamente excluída. |
| 296 | bluesky store reconnects the original card | Fora do escopo — rede explicitamente excluída. |
| 341 | bluesky reconnect that authenticates another handle says so instead of connecting | Fora do escopo — rede explicitamente excluída. |
| 383 | bluesky connect errors are shown in the user language | Fora do escopo — rede explicitamente excluída. |

### `tests/Feature/Social/ChannelPermissionsConfigTest.php`

Destino: `apps/api/src/services/social/__tests__/ChannelPermissions.test.ts` (junto dos casos de `ChannelPermissionsTest`).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 10 | by default every feature is on | Coberto — `ChannelPermissions.test.ts`, `by default every feature a network gates is on`. Threads: escopos padrão em `ThreadsConfig.test.ts`, `keeps the install scopes and always adds the identity and publish scopes`. Coberto para TikTok — `TikTokConfig.test.ts`, `by default every feature is on: the default scopes cover each feature`. Coberto para YouTube — `YouTubeConfig.test.ts`, `by default every feature is on: the default scopes cover each feature`. Coberto para Pinterest — `PinterestConfig.test.ts`, `by default every feature is on: the default scopes cover each feature`. |
| 21 | each network needs exactly these scopes for each feature | Coberto — `ChannelPermissions.test.ts`, `each network needs exactly these scopes for each feature`. Coberto para TikTok — `TikTokConfig.test.ts`, `each network needs exactly these scopes for each feature`. Coberto para YouTube — `YouTubeConfig.test.ts`, `each network needs exactly these scopes for each feature`. Coberto para Pinterest — `PinterestConfig.test.ts`, `each network needs exactly these scopes for each feature`. |
| 101 | a network scopes env is read comma or space separated, and a blank one falls back to the default | Coberto — `ChannelPermissions.test.ts`, `a network scopes env is read comma or space separated, and a blank one falls back to the default`. Coberto para Threads — `ThreadsConnection.test.ts`, `reads the scope override separated by commas or spaces and falls back when blank`. Coberto para TikTok — `TikTokConnection.test.ts`, `reads the scope override separated by commas or spaces and falls back when blank`. Coberto para YouTube — `YouTubeConnection.test.ts`, `reads the scope override separated by commas or spaces and falls back when blank`. Coberto para Pinterest — `PinterestConnection.test.ts`, `reads the scope override separated by commas or spaces and falls back when blank`. |
| 111 | instagram first comments are on by default and can be turned off on each connection path | Coberto — `ChannelPermissions.test.ts`, `instagram first comments are on by default and can be turned off on each connection path`. |

### `tests/Feature/Social/ConnectConfirmationTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialConnectConfirmation.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 72 | the start route remembers the workspace, the reconnect and a whitelisted return page | Não se aplica — o retorno do Plunk é sempre a aba de canais (`dashboardUrl` fixo), sem destino de retorno configurável; o workspace e o cartão em reconexão viajam no estado assinado (`FacebookConnection.test.ts`, `does not carry a reconnect from another workspace into restarted legacy consent`). Threads: reconnect e workspace ficam no estado OAuth — `ThreadsConnection.test.ts`, `keeps the reconnect target only when the account belongs to this workspace and network`; o retorno é sempre a página de canais. Coberto para TikTok — `TikTokConnection.test.ts`, `tiktok connect redirects to oauth provider and remembers the workspace`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube connect redirects to oauth provider and remembers the workspace`. Coberto para Pinterest — `PinterestConnection.test.ts`, `pinterest connect redirects to oauth provider and remembers the workspace`. |
| 90 | a return target outside the app pages falls back to the channels page | Não se aplica — o retorno do Plunk é sempre a aba de canais (`dashboardUrl` fixo), sem destino de retorno configurável; o workspace e o cartão em reconexão viajam no estado assinado. Não se aplica a TikTok — o retorno é sempre a aba de canais derivada de `DASHBOARD_URI`; o cliente não escolhe destino. Não se aplica a YouTube — o retorno é sempre a aba de canais derivada de `DASHBOARD_URI`; o cliente não escolhe destino. Não se aplica a Pinterest — o retorno é sempre a aba de canais derivada de `DASHBOARD_URI`; o cliente não escolhe destino. |
| 103 | the confirmation page shows the identity without its tokens and pre-checks a single one | Coberto para Facebook — `shows the Facebook Page selection and confirms through the Facebook endpoint` verifica a seleção prévia; a API não expõe tokens em `offers pages from both accounts pages and stores only the selected page token`. Coberto para Threads — `ThreadsConnection.test.ts`, `threads oauth callback creates account only after the identity is confirmed`. Pré-seleção em `SocialChannelsSettings.test.tsx`, `pre-checks the single profile and finishes with its id`. Coberto para TikTok — `TikTokConnection.test.ts`, `the confirmation shows the identity without its tokens and pre-checks the single one`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube oauth callback creates account with single channel` (a oferta não expõe tokens); `SocialChannelsSettings.test.tsx`, `pre-checks a single channel and finishes with its id`. Coberto para Pinterest — `PinterestConnection.test.ts`, `the confirmation shows the identity without its tokens and pre-checks the single one`. |
| 130 | an identity already connected on this platform is shown locked and cannot be picked | Coberto para Facebook — `offers an existing %s page as locked without exposing credentials`, inclusive com token expirado ou desconectada. Coberto para Threads — `ThreadsConnection.test.ts`, `an identity already connected on this platform is shown locked and cannot be picked: %s`. Interface: `locks an already connected profile and says so`. Coberto para TikTok — `TikTokConnection.test.ts`, `an identity already connected on this platform is shown locked and cannot be picked: %s`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube skips an already connected channel and takes the next one`; `SocialChannelsSettings.test.tsx`, `locks an already connected channel and says so`. Coberto para Pinterest — `PinterestConnection.test.ts`, `an identity already connected on this platform is shown locked and cannot be picked: %s`. |
| 162 | finish connects only the identities picked among those offered | Coberto para Facebook — `FacebookConnection.test.ts`, `connects only a selected subset of offered pages`. Threads: o login oferece um único perfil; `ThreadsConnection.test.ts`, `finish refuses an identity the network did not offer and connects nothing`. Coberto para TikTok — `TikTokConnection.test.ts`, `finish refuses an identity the network did not offer and connects nothing`; o login oferece um único perfil. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube offers every channel google returns and connects the one picked`, `every channel picked connects with the credentials of the one login`. Coberto para Pinterest — `PinterestConnection.test.ts`, `finish refuses an identity the network did not offer and connects nothing`; o login oferece um único perfil. |
| 180 | finish refuses an identity the network did not offer and connects nothing | Coberto para Facebook — `offers pages from both accounts pages and stores only the selected page token`, incluindo lista vazia, duplicados e identidade não oferecida. Coberto para Threads — `ThreadsConnection.test.ts`, `finish refuses an identity the network did not offer and connects nothing`. Coberto para TikTok — `TikTokConnection.test.ts`, `finish refuses an identity the network did not offer and connects nothing`. Coberto para YouTube — `YouTubeConnection.test.ts`, `finish refuses a selection with %s and connects nothing` (vazia, canal não oferecido e duplicado). Coberto para Pinterest — `PinterestConnection.test.ts`, `finish refuses an identity the network did not offer and connects nothing`. |
| 197 | finish after the pending connection expired connects nothing and shows the expired state | Coberto para Facebook — `does not finish an expired page selection`; API retorna 404 para consulta e conclusão após expiração. Coberto para Threads — `ThreadsConnection.test.ts`, `finish after the pending connection expired connects nothing and shows the expired state`. Interface: `refreshes the selection when the Threads offer expired while finishing`. Coberto para TikTok — `TikTokConnection.test.ts`, `finish after the pending connection expired connects nothing and shows the expired state`. Coberto para YouTube — `YouTubeConnection.test.ts`, `an offer belongs to the user and workspace that started it, and expires`; `SocialChannelsSettings.test.tsx`, `refreshes the selection when the YouTube offer expired while finishing`. Coberto para Pinterest — `PinterestConnection.test.ts`, `finish after the pending connection expired connects nothing and shows the expired state`. |
| 212 | a pending connection of another network is not finished from this page | Coberto para Facebook — `FacebookConnection.test.ts`, a oferta Facebook retorna 404 na consulta e conclusão pela rota Instagram e permanece utilizável na rota Facebook. Coberto para Threads — `ThreadsConnection.test.ts`, `a pending connection of another network is not finished from this page`. Coberto para TikTok — `TikTokConnection.test.ts`, `a pending connection of another network is not finished from this page`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a pending connection of another network is not finished from this page`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a pending connection of another network is not finished from this page`. |
| 225 | a second finish after the first one does not connect again | Coberto para Facebook — `offers pages from both accounts pages and stores only the selected page token`, segunda confirmação responde 404. Coberto para Threads — `ThreadsConnection.test.ts`, `a second finish after the first one does not connect again` e `consumes a confirmation only once when finishes race`. Coberto para TikTok — `TikTokConnection.test.ts`, `a second finish after the first one does not connect again`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a second finish after the first one does not connect again`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a second finish after the first one does not connect again`. |
| 238 | finish re-checks that the user may still manage the workspace accounts | Coberto para Facebook - FacebookConnection.test.ts, refuses to finish after management rights are lost on an open selection; Coberto para Instagram — `InstagramOAuth.test.ts`, `checks the role in the database when the callback arrives (revoked during OAuth)`. Coberto para Telegram — `TelegramConnection.test.ts`, `does not link a chat when the administrator who issued the code lost the right to manage channels`. Coberto para Threads — `ThreadsConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s` e `rechecks management rights before %s of a confirmation`. Coberto para TikTok — `TikTokConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s` e `rechecks management rights before %s of a confirmation`. Coberto para YouTube — `YouTubeConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s`; `rechecks management rights before %s of a confirmation`. Coberto para Pinterest — `PinterestConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s` e `rechecks management rights before %s of a confirmation`. |
| 252 | a workspace admin who is not the owner can finish a connection | Coberto para Facebook — `allows a workspace administrator who is not the owner to finish a Facebook connection`. Coberto para Threads — `ThreadsConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para TikTok — `TikTokConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para YouTube — `YouTubeConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para Pinterest — `PinterestConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. |
| 264 | finish on a network switched off since the start is refused | Coberto para Facebook - FacebookConnection.test.ts, refuses confirmation after Facebook is disabled; Coberto para Instagram — `InstagramOAuth.test.ts`, `is 404 when Instagram is disabled`. Coberto para Telegram — `TelegramConnection.test.ts`, `acknowledges a webhook while the network is disabled without linking anything`. Coberto para Threads — `ThreadsConnection.test.ts`, `refuses confirmation after Threads is disabled since the start`. Coberto para TikTok — `TikTokConnection.test.ts`, `refuses confirmation after TikTok is disabled since the start`. Coberto para YouTube — `YouTubeConnection.test.ts`, `refuses confirmation after YouTube is disabled since the start`. Coberto para Pinterest — `PinterestConnection.test.ts`, `refuses confirmation after Pinterest is disabled since the start`. |
| 275 | finish lands on the connected channel whatever page the connection started from | Fora do escopo — os destinos de publicação do TryPost pertencem à etapa 4. |
| 296 | the confirmation page sends close and back to the page the connection started from | Não se aplica — o retorno do Plunk é sempre a aba de canais (`dashboardUrl` fixo), sem destino de retorno configurável; o workspace e o cartão em reconexão viajam no estado assinado. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. |
| 313 | a reconnect offers only the card being reconnected and updates it | Coberto para Facebook - FacebookConnection.test.ts, retains the original channel only when its page is offered; Coberto para Instagram — `InstagramOAuth.test.ts`, `keeps the local id, re-encrypts and moves connectedAt from %s`; `InstagramOAuth.test.ts`, `reconnects an Instagram card through Facebook only for the same identity: %s`. Coberto para Telegram — `TelegramConnection.test.ts`, `reconnects the card when its own chat posts the code, keeping its position, schedule and goal`. Coberto para Threads — `ThreadsConnection.test.ts`, `a reconnect offers only the card being reconnected and updates it`. Coberto para TikTok — `TikTokConnection.test.ts`, `a reconnect offers only the card being reconnected and updates it`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube reconnect narrows a multi channel response to its own card`, `youtube reconnect keeps the original card for a single channel`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a reconnect offers only the card being reconnected and updates it`. |
| 340 | the confirmation page shows each stop reason with a way back and a retry | Coberto para Facebook - SocialChannelsSettings.test.tsx, explains Facebook %s and allows retry: %s; demais redes pendentes — `the confirmation page shows each stop reason with a way back and a retry`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `explains Threads %s (%s) with a way back and a retry`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `explains TikTok %s (%s) with a way back and a retry`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `explains YouTube %s (%s) with a way back and a retry`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `explains Pinterest %s (%s) with a way back and a retry`. |
| 358 | the error state explains the reason | Coberto para Facebook - SocialChannelsSettings.test.tsx, explains Facebook %s and allows retry: %s; demais redes pendentes — `the error state explains the reason`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `explains Threads %s (%s) with a way back and a retry`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `explains TikTok %s (%s) with a way back and a retry`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `explains YouTube %s (%s) with a way back and a retry`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `explains Pinterest %s (%s) with a way back and a retry`. |
| 369 | a retry after a failed reconnect starts the same reconnect again | Coberto para Facebook - SocialChannelsSettings.test.tsx, retries a failed Facebook reconnect for the original channel; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `passes the local ID when an admin reconnects an expired account`. Coberto para Telegram — `TelegramConnection.test.ts`, `lets the user retry in the right chat with the same code`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `retries a failed Threads reconnect for the original channel`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `retries a failed TikTok reconnect for the original channel`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `retries a failed YouTube reconnect for the original channel`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `retries a failed Pinterest reconnect for the original channel`. |
| 385 | the confirmation page without any connection shows the expired state | Coberto — `FacebookConnection.test.ts`, `reports an absent confirmation as expired and creates no account`; `SocialChannelsSettings.test.tsx`, `shows an expired connection and lets the user restart`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `shows an expired Threads connection and lets the user start again`. A API responde 404 para oferta ausente. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `shows an expired TikTok connection and lets the user start again`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `shows an expired YouTube connection and lets the user start again`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `shows an expired Pinterest connection and lets the user start again`. |
| 395 | the confirmation page does not exist for networks connected without a redirect | Não se aplica — o Instagram e o Facebook conectam por redirecionamento e sempre têm confirmação; a rede sem redirecionamento (Telegram) tem passo próprio no diálogo, coberto em `TelegramConnection.test.ts`. Não se aplica a Threads — conecta por redirecionamento OAuth e sempre tem página de confirmação. Não se aplica a TikTok — conecta por redirecionamento OAuth e sempre tem página de confirmação. Não se aplica a YouTube — conecta por redirecionamento OAuth e sempre tem página de confirmação. Não se aplica a Pinterest — conecta por redirecionamento OAuth e sempre tem página de confirmação. Coberto para Telegram — `TelegramConnection.test.ts`, `the confirmation of a connection does not exist for a network connected through a bot`. |
| 401 | a guest is sent to log in | Coberto para Facebook — `FacebookConnection.test.ts`, `requires a session for %s of a confirmation`; API responde 401. Coberto para Threads — `ThreadsConnection.test.ts`, `requires a session for the start and for each step of a confirmation`. Coberto para TikTok — `TikTokConnection.test.ts`, `requires a session for the start and for each step of a confirmation`. Coberto para YouTube — `YouTubeConnection.test.ts`, `requires a session for the start and for each step of a confirmation`. Coberto para Pinterest — `PinterestConnection.test.ts`, `requires a session for the start and for each step of a confirmation`. |
| 406 | finishing a connection is a web form protected against forgery | Coberto — `SocialChannels.test.ts`, `requires a session: none or an API key give 401`; `FacebookConnection.test.ts`, `refuses to start for a member without management rights`. Desvio: a confirmação é um POST JSON autenticado por cookie de sessão e papel, sem formulário web de CSRF. Coberto para TikTok — `TikTokConnection.test.ts`, `the confirmation of a connection is a session request, never a plain form post`. Coberto para YouTube — `YouTubeConnection.test.ts`, `the confirmation of a connection is a session request, never a plain form post`. Coberto para Pinterest — `PinterestConnection.test.ts`, `the confirmation of a connection is a session request, never a plain form post`. |
| 410 | a cancelled consent keeps where to return for the retry and connects nothing | Coberto — `InstagramOAuth.test.ts`, `reports cancellation with the validated Workspace id and does not connect`; `FacebookConnection.test.ts`, `reports cancellation without exchanging a token: %s`. Coberto para Threads — `ThreadsConnection.test.ts`, `a user who cancels the consent screen sees the cancelled state without a token exchange: %j`. Interface: `shows a cancelled Threads consent without connecting anything`. Coberto para TikTok — `TikTokConnection.test.ts`, `a cancelled consent keeps where to return for the retry and connects nothing`; `SocialChannelsSettings.test.tsx`, `shows a cancelled TikTok consent without connecting anything`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a cancelled consent keeps where to return for the retry and connects nothing`; `shows a cancelled YouTube consent without connecting anything`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a cancelled consent keeps where to return for the retry and connects nothing`; `SocialChannelsSettings.test.tsx`, `shows a cancelled Pinterest consent without connecting anything`. |
| 426 | several channels connect at once on any plan, since channels have no cap | Coberto — `InstagramOAuth.test.ts`, `offers all 45 identities after describing linked pages in batches`; `SocialChannelsSettings.test.tsx`, `lets the user pick some Pages, select all eligible ones, and finish with the picked ids`. Canais não têm limite no Plunk. Coberto para Threads — `ThreadsConnection.test.ts`, `several channels connect one after another with no cap`. Coberto para TikTok — `TikTokConnection.test.ts`, `several channels connect one after another with no cap`. Coberto para YouTube — `YouTubeConnection.test.ts`, `every channel picked connects with the credentials of the one login` e `user can connect multiple youtube accounts`; não há limite de canais. Coberto para Pinterest — `PinterestConnection.test.ts`, `several channels connect one after another with no cap`. |
| 442 | finishing a new connection dispatches social_account.connected with source | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 463 | reconnecting does not dispatch connected | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 482 | finishing a connection does not dispatch connected when PostHog is disabled | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 495 | finishing a connection still lands on the channel when tracking it fails | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |

### `tests/Feature/Social/ConnectFlowExceptionTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialConnectGuards.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 19 | an expired connection lands on the expired page without filing an error | Coberto — `FacebookConnection.test.ts`, `reports an absent confirmation as expired and creates no account`; `InstagramOAuth.test.ts`, `reports a missing Facebook selection ticket as expired`. Coberto para TikTok — `TikTokConnection.test.ts`, `tiktok callback fails with expired session: no connect session shows the expired page and exchanges nothing`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube callback fails with expired session: no connect session shows the expired page and exchanges nothing`. Coberto para Pinterest — `PinterestConnection.test.ts`, `pinterest callback fails with expired session: no connect session shows the expired page and exchanges nothing`. |
| 32 | an expired callback does not fail a connection another network has pending | Coberto — `InstagramOAuth.test.ts`, `rejects an expired state`. Coberto para TikTok — `TikTokConnection.test.ts`, `an expired callback does not fail a connection another network has pending`. Coberto para YouTube — `YouTubeConnection.test.ts`, `an expired callback does not fail a connection another network has pending`. Coberto para Pinterest — `PinterestConnection.test.ts`, `an expired callback does not fail a connection another network has pending`. |
| 43 | a lost mastodon session leaves no client credentials behind | Fora do escopo — rede excluída (Mastodon). |
| 61 | a lost threads session leaves no oauth state behind | Coberto — `ThreadsConnection.test.ts`, `a lost threads session leaves no oauth state behind`; no Plunk o estado Redis é consumido e o cookie de nonce é limpo. |

### `tests/Feature/Social/ConnectFlowGuardsTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialConnectGuards.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 126 | every connect and channel route points at an action its controller has | Coberto — `SocialChannels.test.ts`, `every connect and channel route points at an action its controller has`. Coberto para Threads — `ThreadsConnection.test.ts`, `every connect route points at an action: start, offer, finish and callback respond`. Coberto para TikTok — `TikTokConnection.test.ts`, `every connect route points at an action: start, offer, finish and callback respond`. Coberto para YouTube — `YouTubeConnection.test.ts`, `every connect route points at an action: start, offer, finish and callback respond`. Coberto para Pinterest — `PinterestConnection.test.ts`, `every connect route points at an action: start, offer, finish and callback respond`. Coberto para Telegram — `TelegramConnection.test.ts`, `every connect route points at an action: start, status and webhook respond`. |
| 137 | a member without admin rights cannot start a connection | Coberto para Facebook - FacebookConnection.test.ts, refuses to start for a member without management rights; Coberto para Instagram — `SocialChannels.test.ts`, `refuses MEMBER (403), non-members (404) and a foreign origin (403)`. Coberto para Threads — `ThreadsConnection.test.ts`, `refuses to start for a member without management rights`. Coberto para TikTok — `TikTokConnection.test.ts`, `refuses to start for a member without management rights`. Coberto para YouTube — `YouTubeConnection.test.ts`, `refuses to start for a member without management rights`. Coberto para Pinterest — `PinterestConnection.test.ts`, `refuses to start for a member without management rights`. Coberto para Telegram — `TelegramConnection.test.ts`, `refuses to start for a member without management rights` (e `requires a session for the start and the status`). |
| 148 | a workspace admin who is not the owner can start a connection | Coberto para Facebook - FacebookConnection.test.ts, allows a workspace administrator who is not the owner to finish a Facebook connection; Coberto para Instagram — `SocialChannels.test.ts`, `requires a session, trusted origin and a fresh OWNER or ADMIN role`. Coberto para Threads — `ThreadsConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para TikTok — `TikTokConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para YouTube — `YouTubeConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para Pinterest — `PinterestConnection.test.ts`, `allows a workspace administrator who is not the owner to start and finish a connection`. Coberto para Telegram — `TelegramConnection.test.ts`, `allows a workspace administrator who is not the owner to start and connect`. |
| 167 | a disabled network refuses to start a connection, even for the owner | Coberto para Facebook - FacebookConnection.test.ts, refuses to start a disabled network even for the owner; Coberto para Instagram — `SocialChannels.test.ts`, `is 404 when disabled, and 404 for a reconnect id from another Workspace`. Coberto para Threads — `ThreadsConnection.test.ts`, `refuses to start a disabled or unconfigured network even for the owner: %s`. Coberto para TikTok — `TikTokConnection.test.ts`, `refuses to start a disabled or unconfigured network even for the owner: %s`. Coberto para YouTube — `YouTubeConnection.test.ts`, `refuses to start a disabled or unconfigured network even for the owner: %s`. Coberto para Pinterest — `PinterestConnection.test.ts`, `refuses to start a disabled or unconfigured network even for the owner: %s`. Coberto para Telegram — `TelegramConnection.test.ts`, `refuses to start a disabled or unconfigured network even for the owner: %s`; `acknowledges a webhook while the network is disabled without linking anything`. |
| 180 | a callback without its connect session shows the expired confirmation page | Coberto para Facebook - FacebookConnection.test.ts, does not exchange a code when the connection session is missing; Coberto para Instagram — `InstagramOAuth.test.ts`, `rejects %s without touching the database`. Não se aplica a Telegram — o Telegram conecta por código assinado e webhook, sem consentimento OAuth nem confirmação; o código adulterado ou vencido é ignorado em `ignores the webhook for a tampered or expired code`. Coberto para Threads — `ThreadsConnection.test.ts`, `a callback without its connect session shows the expired confirmation page and exchanges nothing`. Coberto para TikTok — `TikTokConnection.test.ts`, `tiktok callback fails with expired session: no connect session shows the expired page and exchanges nothing`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube callback fails with expired session: no connect session shows the expired page and exchanges nothing`. Coberto para Pinterest — `PinterestConnection.test.ts`, `pinterest callback fails with expired session: no connect session shows the expired page and exchanges nothing`. |
| 195 | a callback for a user who lost the right to manage channels connects nothing | Coberto para Facebook - FacebookConnection.test.ts, does not exchange a code after the user loses management rights; Coberto para Instagram — `InstagramOAuth.test.ts`, `checks the role in the database when the callback arrives (revoked during OAuth)`. Coberto para Telegram — `TelegramConnection.test.ts`, `does not link a chat when the administrator who issued the code lost the right to manage channels`. Coberto para Threads — `ThreadsConnection.test.ts`, `a callback for a user who lost the right to manage channels connects nothing`. Coberto para TikTok — `TikTokConnection.test.ts`, `a callback for a user who lost the right to manage channels connects nothing`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a callback for a user who lost the right to manage channels connects nothing`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a callback for a user who lost the right to manage channels connects nothing`. |
| 210 | the confirmation page and finish refuse a user who lost the right to manage channels | Coberto para Facebook - FacebookConnection.test.ts, rechecks management rights before %s of a confirmation; Coberto para Instagram — `InstagramOAuth.test.ts`, `checks the role in the database when the callback arrives (revoked during OAuth)`; `SocialChannels.test.ts`, `requires a session, trusted origin and a fresh OWNER or ADMIN role`. Coberto para Telegram — `TelegramConnection.test.ts`, `does not link a chat for a workspace the issuer was removed from`. Coberto para Threads — `ThreadsConnection.test.ts`, `rechecks management rights before %s of a confirmation`. Coberto para TikTok — `TikTokConnection.test.ts`, `rechecks management rights before %s of a confirmation`. Coberto para YouTube — `YouTubeConnection.test.ts`, `rechecks management rights before %s of a confirmation`. Coberto para Pinterest — `PinterestConnection.test.ts`, `rechecks management rights before %s of a confirmation`. |
| 232 | finish by a user who lost the right after the page loaded connects nothing | Coberto para Facebook — `FacebookConnection.test.ts`, `refuses to finish after management rights are lost on an open selection`. Coberto para Threads — `ThreadsConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s`. Coberto para TikTok — `TikTokConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s`. Coberto para YouTube — `YouTubeConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s`. Coberto para Pinterest — `PinterestConnection.test.ts`, `finish by a user who lost the right after the page loaded connects nothing: %s`. |
| 247 | a callback whose state does not match the one issued never reaches the provider | Coberto para Facebook - FacebookConnection.test.ts, rejects a callback with a mismatched state without reaching Meta; Coberto para Instagram — `InstagramOAuth.test.ts`, `rejects %s without touching the database`. Não se aplica a Telegram — o Telegram conecta por código assinado e webhook, sem consentimento OAuth nem confirmação; o código adulterado ou vencido é ignorado em `ignores the webhook for a tampered or expired code`. Coberto para Threads — `ThreadsConnection.test.ts`, `threads callback fails with invalid state and never reaches the provider` e `a state from another browser is refused`. Coberto para TikTok — `TikTokConnection.test.ts`, `tiktok callback fails with invalid state and never reaches the provider` e `a state from another browser is refused`. Coberto para YouTube — `YouTubeConnection.test.ts`, `youtube callback fails with invalid state and never reaches the provider`; `a state from another browser is refused`. Coberto para Pinterest — `PinterestConnection.test.ts`, `pinterest callback fails with invalid state and never reaches the provider` e `a state from another browser is refused`. |
| 262 | a callback replayed after it was used is refused because its state is spent | Coberto para Facebook - FacebookConnection.test.ts, connects several selected pages and refuses to replay the callback; Coberto para Instagram — `InstagramOAuth.test.ts`, `accepts a state once: replay and concurrent callbacks yield a single connection`. Coberto para Telegram — `TelegramConnection.test.ts`, `consumes the code once so it cannot be replayed for another chat`. Coberto para Threads — `ThreadsConnection.test.ts`, `a callback replayed after it was used is refused because its state is spent`. Coberto para TikTok — `TikTokConnection.test.ts`, `a callback replayed after it was used is refused because its state is spent`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a callback replayed after it was used is refused because its state is spent`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a callback replayed after it was used is refused because its state is spent`. |
| 297 | a user who cancels the consent screen sees the cancelled state without a token exchange | Coberto para Facebook - FacebookConnection.test.ts, reports cancellation without exchanging a token; Coberto para Instagram — `InstagramOAuth.test.ts`, `reports cancellation with the validated Workspace id and does not connect`. Não se aplica a Telegram — o Telegram conecta por código assinado e webhook, sem consentimento OAuth nem confirmação, então não há tela de consentimento a cancelar. Coberto para Threads — `ThreadsConnection.test.ts`, `a user who cancels the consent screen sees the cancelled state without a token exchange: %j`. Coberto para TikTok — `TikTokConnection.test.ts`, `a user who cancels the consent screen sees the cancelled state without a token exchange: %j`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a user who cancels the consent screen sees the cancelled state without a token exchange: %j`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a user who cancels the consent screen sees the cancelled state without a token exchange: %j`. |
| 316 | a provider error that is not a cancel still reports a failed connect | Coberto para Facebook - FacebookConnection.test.ts, reports a provider error as a failed connection without exchanging a token; Coberto para Instagram — `InstagramOAuth.test.ts`, `reports provider failures as error with no leak`. Coberto para Telegram — `TelegramConnection.test.ts`, `answers 204 and reports a failure when saving fails, logging nothing but the error name`. Coberto para Threads — `ThreadsConnection.test.ts`, `a provider error that is not a cancel still reports a failed connect` e `a callback without a code reports a failed connect without a token exchange`. Coberto para TikTok — `TikTokConnection.test.ts`, `a provider error that is not a cancel still reports a failed connect`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a provider error that is not a cancel still reports a failed connect`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a provider error that is not a cancel still reports a failed connect`. |
| 330 | a reconnect whose identity is already seated under the other instagram variant says the network is taken | Coberto — `InstagramOAuth.test.ts`, `refuses a new direct connection for an identity already connected through Facebook`; `InstagramOAuth.test.ts`, `refuses a different Instagram identity and leaves the row untouched`. Não se aplica a Threads — não há variante dupla na mesma rede. Não se aplica a YouTube — não há variante dupla na mesma rede. Não se aplica a Pinterest — não há variante dupla na mesma rede. |
| 372 | a successful token refresh never promotes a lost connection back to connected | Fora do escopo para Facebook — token de Página não é renovado (coberto em `does not refresh a Facebook Page token...`); Coberto para Instagram — `SocialAccountMaintenance.test.ts`, `expires a token at its exact deadline without attempting a refresh or changing disconnected accounts`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `never promotes a lost or disconnected connection back to connected, and does not call Threads for it`. Coberto para TikTok — `SocialAccountMaintenance.test.ts`, `a successful token refresh never promotes a lost connection back to connected, and does not call TikTok for it`. Coberto para YouTube — `SocialAccountMaintenance.test.ts`, `a successful token refresh never promotes a lost connection back to connected, and does not call YouTube for it`. Coberto para Pinterest — `SocialAccountMaintenance.test.ts`, `a successful token refresh never promotes a lost connection back to connected, and does not call Pinterest for it`. Não se aplica ao Telegram — o canal não tem token próprio nem renovação; a verificação nunca reabilita um canal perdido (só a conexão pelo bot o reconecta). |
| 394 | a connection that stops forgets the tokens it was offered | Coberto para Facebook — `FacebookConnection.test.ts`, `forgets the Pages it offered when a later connection is cancelled`; Coberto para Instagram — `InstagramConnectionDiscard.test.ts`, `starting a new connection drops the identities an abandoned one left`. Não se aplica a Telegram — nenhum token é oferecido: o bot compartilhado administra o chat. Coberto para Threads — `ThreadsConnection.test.ts`, `a connection that stops forgets the tokens it was offered`. Coberto para TikTok — `TikTokConnection.test.ts`, `a connection that stops forgets the tokens it was offered`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a connection that stops forgets the tokens it was offered`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a connection that stops forgets the tokens it was offered`. |
| 408 | starting a new connection drops the identities an abandoned one left | Coberto para Facebook - FacebookConnection.test.ts, discards an abandoned offer when starting a new Facebook connection; Coberto para Instagram — `InstagramConnectionDiscard.test.ts`, `starting a new connection drops the identities an abandoned one left`; `InstagramConnectionDiscard.test.ts`, `a newer login replaces the offer of the one before it, and other admins keep theirs`. Não se aplica a Telegram — nenhuma identidade fica à espera de confirmação. Coberto para Threads — `ThreadsConnection.test.ts`, `starting a new connection drops the identities an abandoned one left: switch=%s`. Coberto para TikTok — `TikTokConnection.test.ts`, `starting a new connection drops the identities an abandoned one left: switch=%s`. Coberto para YouTube — `YouTubeConnection.test.ts`, `starting a new connection drops the channels an abandoned one left: switch=%s`. Coberto para Pinterest — `PinterestConnection.test.ts`, `starting a new connection drops the identities an abandoned one left: switch=%s`. |

### `tests/Feature/Social/ConnectRequestedScopesTest.php`

Destino: `apps/api/src/services/social/__tests__/ChannelPermissions.test.ts` (junto dos casos de `ChannelPermissionsTest`).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 33 | connect asks for required scopes even when the env leaves them out | Coberto para Facebook - FacebookConnection.test.ts, requests only configured scopes plus required identity and publish scopes; Coberto para Instagram — `InstagramFacebookAuthorization.test.ts`, `uses configured scopes in the authorization request`; `ChannelPermissions.test.ts`, `publishing is always asked for, even when the env list leaves its scope out`. Não se aplica a Telegram — o bot compartilhado não pede escopos. Coberto para Threads — `ThreadsConnection.test.ts`, `connect asks for required scopes even when the env leaves them out`. Coberto para TikTok — `TikTokConnection.test.ts`, `connect asks for required scopes even when the env leaves them out`. Coberto para YouTube — `YouTubeConnection.test.ts`, `connect asks for required scopes even when the env leaves them out`. Coberto para Pinterest — `PinterestConnection.test.ts`, `connect asks for required scopes even when the env leaves them out`. |
| 58 | google business asks for its configured scopes and the identity and publishing permissions | Fora do escopo — rede excluída (Google Business). |

### `tests/Feature/Social/DiscordControllerTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 21 | discord authorize url asks for the bot scope and leaves the server picker open | Fora do escopo — rede explicitamente excluída. |
| 31 | discord connect redirects to the oauth provider | Fora do escopo — rede explicitamente excluída. |
| 48 | discord oauth callback creates the server account | Fora do escopo — rede explicitamente excluída. |
| 76 | discord callback fails gracefully when no server was authorized | Fora do escopo — rede explicitamente excluída. |
| 92 | user can connect multiple discord accounts | Fora do escopo — rede explicitamente excluída. |
| 121 | discord callback reconnects the original card | Fora do escopo — rede explicitamente excluída. |

### `tests/Feature/Social/FacebookControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/FacebookConnection.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 23 | facebook authorize url reopens the page selection | Coberto — `FacebookConnection.test.ts`, `reopens page selection and requests business management by default`. |
| 31 | facebook connect redirects to oauth provider | Coberto — `FacebookConnection.test.ts`, `reopens page selection and requests business management by default`; a API retorna a URL para o navegador. |
| 52 | facebook oauth callback creates account with single page | Coberto — `FacebookConnection.test.ts`, `finds an authorized page after an empty first accounts page`; a referência exige confirmação antes de salvar. |
| 106 | facebook callback redirects to page selection when multiple pages | Coberto — `FacebookConnection.test.ts`, `offers pages from both accounts pages and stores only the selected page token`. |
| 158 | facebook callback fails when no pages found | Coberto — `FacebookConnection.test.ts`, `reports no connectable pages without creating an account`. |
| 187 | facebook callback fails with error connecting when the first accounts request fails | Coberto — `FacebookConnection.test.ts`, `does not connect when first page fails`. |
| 215 | facebook callback follows accounts pagination and shows picker for pages across pages | Coberto — `FacebookConnection.test.ts`, `offers pages from both accounts pages and stores only the selected page token`. |
| 271 | facebook callback connects authorized page when first accounts page is empty | Coberto — `FacebookConnection.test.ts`, `finds an authorized page after an empty first accounts page`, seguida de confirmação. |
| 322 | facebook callback fails without connecting when accounts pagination is incomplete | Coberto — `FacebookConnection.test.ts`, `does not connect when continuation fails`. |
| 367 | facebook callback fails with expired session | Coberto — `FacebookConnection.test.ts`, `does not exchange a code when the connection session is missing`. |
| 377 | user can connect multiple facebook accounts | Coberto — `FacebookConnection.test.ts`, `connects several selected pages and refuses to replay the callback`. |
| 419 | facebook callback handles oauth errors gracefully | Coberto — `FacebookConnection.test.ts`, `reports a provider error as a failed connection without exchanging a token`. |
| 436 | facebook confirmation page without a pending connection says it expired | Coberto — `FacebookConnection.test.ts`, `reports an absent confirmation as expired and creates no account`; API retorna 404. |
| 442 | facebook finish without a pending connection connects nothing | Coberto — `FacebookConnection.test.ts`, `reports an absent confirmation as expired and creates no account`. |
| 450 | facebook finish refuses a page id the login did not offer | Coberto — `FacebookConnection.test.ts`, `offers pages from both accounts pages and stores only the selected page token`. |
| 468 | facebook connect remembers the reconnect account from the query string | Coberto — `retains the original channel only when its page is offered`, usando o corpo da requisição da API. |
| 496 | facebook connect ignores a reconnect id from another workspace | Coberto — `ignores a reconnect account from other workspace`. |
| 521 | facebook connect ignores a reconnect id from another network | Coberto — `ignores a reconnect account from other network`. |
| 547 | facebook reconnect keeps the original card when multiple pages are returned | Coberto — `retains the original channel only when its page is offered`. |
| 606 | facebook reconnect shows page_not_found when the page is missing from graph | Coberto — `retains the original channel only when its page is offered: missing=true`. |
| 649 | facebook finish ignores a stored reconnect id from another network | Coberto — `FacebookConnection.test.ts`, `ignores a stored reconnect id belonging to another network`. |
| 674 | facebook confirmation page refuses a user who can no longer manage accounts | Coberto — `rechecks management rights before get of a confirmation`. |
| 698 | facebook offers a page already connected so it can be refreshed | Coberto — `offers an already connected page as locked without exposing credentials`. |
| 745 | facebook callback connects a page the user only administers through a business portfolio | Coberto — `discovers a portfolio-only page when present: true`. |
| 790 | facebook callback still reports no pages when the portfolio has none either | Coberto — `discovers a portfolio-only page when present: false`. |
| 815 | facebook callback offers every portfolio page when the portfolio holds more than one | Coberto — `merges direct and portfolio pages and preserves their page tokens`. |
| 880 | facebook callback merges a portfolio page with the one me/accounts already returned | Coberto — `merges direct and portfolio pages and preserves their page tokens`. |
| 929 | facebook callback says the permission is missing when meta lists a page without a token | Coberto — `reports no connectable pages without creating an account`, com `page_access`. |
| 961 | facebook drops a scope meta reports as declined | Coberto — `persists requested scopes when Meta permissions are declined`. |
| 1000 | facebook keeps a scope meta never mentions rather than guessing it was refused | Coberto — `persists requested scopes when Meta permissions are unmentioned`. |
| 1036 | facebook falls back to the requested scopes when meta will not list permissions | Coberto — `persists requested scopes when Meta permissions are unavailable`. |
| 1070 | facebook reconnects a card whose page is now only reachable through a portfolio | Coberto — `FacebookConnection.test.ts`, `reconnects the original page when it is only reachable through a portfolio`. |
| 1129 | facebook refuses a login that declined the permission needed to publish | Coberto — `does not connect when publish permission declined`. |
| 1158 | facebook asks rather than auto-connecting a lone page found by an incomplete walk | Coberto — `distinguishes an incomplete portfolio walk with a page: true, connected: false`. |
| 1197 | facebook still connects a lone page when the walk saw everything | Coberto — `FacebookConnection.test.ts`, `stores only explicitly granted legacy permissions across pages`; conexão ocorre após confirmação, como na referência. |
| 1232 | facebook says the walk was cut short rather than claiming there are no pages | Coberto — `distinguishes an incomplete portfolio walk with a page: false, connected: false`. |
| 1264 | facebook still offers the connected page an incomplete walk read, to refresh it | Coberto — `FacebookConnection.test.ts`, `distinguishes an incomplete portfolio walk with a page: true, connected: true`. |

### `tests/Feature/Social/GoogleBusinessControllerTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 56 | connect redirects to the google-business oauth driver | Fora do escopo — rede explicitamente excluída. |
| 75 | google business callback auto-connects when exactly one location exists | Fora do escopo — rede explicitamente excluída. |
| 119 | google business callback shows the location picker when multiple locations exist | Fora do escopo — rede explicitamente excluída. |
| 149 | google business callback reconnects the original location when google returns several | Fora do escopo — rede explicitamente excluída. |
| 185 | google business callback fails when no locations are found | Fora do escopo — rede explicitamente excluída. |
| 214 | google business callback connects a second location on the same network | Fora do escopo — rede explicitamente excluída. |
| 250 | google business callback fails with expired session | Fora do escopo — rede explicitamente excluída. |
| 259 | the confirmation page lists the stored locations without refetching them | Fora do escopo — rede explicitamente excluída. |
| 281 | the confirmation page refuses a user who cannot manage the workspace accounts | Fora do escopo — rede explicitamente excluída. |
| 299 | finish creates the social account for the chosen location | Fora do escopo — rede explicitamente excluída. |
| 324 | finish refuses a location the login did not offer | Fora do escopo — rede explicitamente excluída. |
| 338 | finish without a pending connection connects nothing | Fora do escopo — rede explicitamente excluída. |
| 348 | finish reconnects an existing account when a reconnect id is present | Fora do escopo — rede explicitamente excluída. |
| 377 | finish refuses to repoint a reconnected account at a different location | Fora do escopo — rede explicitamente excluída. |
| 410 | google business callback stores the location profile photo as the avatar | Fora do escopo — rede explicitamente excluída. |
| 455 | google business connect remembers the reconnect account from the query string | Fora do escopo — rede explicitamente excluída. |
| 481 | google business callback reconnects a single matching location | Fora do escopo — rede explicitamente excluída. |
| 518 | google business callback fails reconnect when the original location is missing | Fora do escopo — rede explicitamente excluída. |
| 553 | google business callback stores the maps uri on the account | Fora do escopo — rede explicitamente excluída. |
| 587 | finish forgets oauth tokens when connecting the location throws | Fora do escopo — rede explicitamente excluída. |
| 607 | finish keeps the existing refresh token when google omits a new one | Fora do escopo — rede explicitamente excluída. |

### `tests/Feature/Social/GrantedScopesTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialGrantedScopes.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 85 | a pre-deploy Meta callback stores only explicitly granted scopes when publishing was approved | Coberto para Facebook — `FacebookConnection.test.ts`, `stores only explicitly granted legacy permissions across pages`. Não se aplica a Threads — não há consulta paginada de `me/permissions`; os escopos vêm de `debug_token` (linha 466). |
| 100 | a pre-deploy Meta callback refuses an explicitly declined or expired publishing permission | Coberto para Facebook — `FacebookConnection.test.ts`, `refuses a legacy consent with publishing %s` (declined e expired). Não se aplica a Threads — não há consulta paginada de `me/permissions`; os escopos vêm de `debug_token` (linha 466). |
| 111 | a pre-deploy Meta callback restarts consent when the publishing grant is unknown | Coberto para Facebook — `FacebookConnection.test.ts`, `restarts legacy consent when the publishing grant is %s` cobre resposta parcial, status desconhecido, falha HTTP e falha de conexão. Não se aplica a Threads — não há consulta paginada de `me/permissions`; os escopos vêm de `debug_token` (linha 466). |
| 128 | a pre-deploy Meta callback reads the next page before persisting the history grant | Coberto para Facebook — `FacebookConnection.test.ts`, `stores only explicitly granted legacy permissions across pages`. Não se aplica a Threads — não há consulta paginada de `me/permissions`; os escopos vêm de `debug_token` (linha 466). |
| 145 | a pre-deploy Meta callback honors an explicit refusal on a later permissions page | Coberto para Facebook — `FacebookConnection.test.ts`, `honors a publishing permission refusal on a later permissions page`. Não se aplica a Threads — não há consulta paginada de `me/permissions`; os escopos vêm de `debug_token` (linha 466). |
| 162 | an incomplete legacy Meta permissions walk keeps explicit refusals and never stores a partial grant | Coberto para Facebook — `FacebookConnection.test.ts`, `handles an incomplete legacy permission walk with publishing %s`. Não se aplica a Threads — não há consulta paginada de `me/permissions`; os escopos vêm de `debug_token` (linha 466). |
| 309 | a login that granted the required and optional scopes connects with the granted scopes stored | Coberto para Facebook - FacebookConnection.test.ts, persists requested scopes when Meta permissions are granted; Coberto para Instagram — `InstagramOAuth.test.ts`, `connects: encrypted token, scopes, connectedAt now, subscription flag and fixed redirect`. Não se aplica a Telegram — o chat não guarda escopos. Coberto para Threads — `ThreadsConnection.test.ts`, `a login that granted the required and optional scopes connects with the granted scopes stored`. Coberto para TikTok — `TikTokConnection.test.ts`, `a login that granted the required and optional scopes connects with the granted scopes stored`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a login that granted the required and optional scopes connects with the granted scopes stored`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a login that granted the required and optional scopes connects with the granted scopes stored`. |
| 323 | a login that left out the publish scope is refused and stores nothing | Coberto para Facebook - FacebookConnection.test.ts, does not connect when publish permission declined; Coberto para Instagram — `InstagramOAuth.test.ts`, `refuses when a required permission was not granted`; `InstagramOAuth.test.ts`, `preserves state for configured Meta login and refuses a missing publishing grant`. Não se aplica a Telegram — o chat não guarda escopos. Coberto para Threads — `ThreadsConnection.test.ts`, `a login that left out the publish scope is refused and stores nothing`. Coberto para TikTok — `TikTokConnection.test.ts`, `a login that left out the publish scope is refused and stores nothing`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a login that left out the publish scope is refused and stores nothing`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a login that left out the publish scope is refused and stores nothing`. |
| 340 | a login that left out an optional scope connects and records it as missing | Coberto para Facebook - FacebookConnection.test.ts, persists requested scopes when Meta permissions are declined; Coberto para Instagram — `social-channels-parity.test.ts`, `the list says what a channel cannot do until it is reconnected`; `InstagramOAuth.test.ts`, `connects: encrypted token, scopes, connectedAt now, subscription flag and fixed redirect`. Não se aplica a Telegram — o chat não guarda escopos. Coberto para Threads — `ThreadsConnection.test.ts`, `a login that left out an optional scope connects and records it as missing`. Coberto para TikTok — `TikTokConnection.test.ts`, `a login that left out an optional scope connects and records it as missing`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a login that left out an optional scope connects and records it as missing`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a login that left out an optional scope connects and records it as missing`. |
| 354 | a YouTube grant with an alternative upload scope connects and schedules a short | Coberto — `YouTubeConnection.test.ts`, `a YouTube grant with an alternative upload scope connects: %s` (`youtube.force-ssl`, `youtube` e `youtubepartner`, com `publish: true` no canal listado); o agendamento do Short pertence à etapa 4. |
| 379 | a reconnect that left out the publish scope keeps the account as it was | Coberto para Facebook — `FacebookConnection.test.ts`, `preserves the original account when a reconnect declines publishing`. Coberto para Threads — `ThreadsConnection.test.ts`, `a reconnect that left out the publish scope keeps the account as it was`. Coberto para TikTok — `TikTokConnection.test.ts`, `a reconnect that left out the publish scope keeps the account as it was`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a reconnect that left out the publish scope keeps the account as it was`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a reconnect that left out the publish scope keeps the account as it was`. |
| 401 | a pre-deploy consent session with no reported grant restarts consent and then connects | Coberto para Facebook - FacebookConnection.test.ts, does not carry a reconnect from another workspace into restarted legacy consent; Coberto para Instagram — `InstagramOAuth.test.ts`, `preserves state for configured Meta login and refuses a missing publishing grant`. Não se aplica a Telegram — o bot compartilhado não depende de sessão de consentimento. Coberto para Threads — `ThreadsConnection.test.ts`, `a pre-deploy consent session with no reported grant restarts consent and then connects`. Coberto para TikTok — `TikTokConnection.test.ts`, `a pre-deploy consent session with no reported grant restarts consent and then connects`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a pre-deploy consent session with no reported grant restarts consent and then connects`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a pre-deploy consent session with no reported grant restarts consent and then connects`. |
| 419 | a pre-deploy consent session never restarts a reconnect in a different workspace | Coberto para Facebook - FacebookConnection.test.ts, does not carry a reconnect from another workspace into restarted legacy consent; Coberto para Instagram — `InstagramOAuth.test.ts`, `preserves state for configured Meta login and refuses a missing publishing grant`. Não se aplica a Telegram — o bot compartilhado não depende de sessão de consentimento. Coberto para Threads — `ThreadsConnection.test.ts`, `a pre-deploy consent session never restarts a reconnect in a different workspace`. Coberto para TikTok — `TikTokConnection.test.ts`, `a pre-deploy consent session never restarts a reconnect in a different workspace`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a pre-deploy consent session never restarts a reconnect in a different workspace`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a pre-deploy consent session never restarts a reconnect in a different workspace`. |
| 432 | a pre-deploy consent session honors the grant the provider reports | Coberto para Facebook - FacebookConnection.test.ts, stores only explicitly granted legacy permissions across pages; Coberto para Instagram — `InstagramOAuth.test.ts`, `preserves state for configured Meta login and refuses a missing publishing grant`. Não se aplica a Telegram — o bot compartilhado não depende de sessão de consentimento. Coberto para Threads — `ThreadsConnection.test.ts`, `a pre-deploy consent session honors the grant the provider reports: %s`. Coberto para TikTok — `TikTokConnection.test.ts`, `a pre-deploy consent session honors the grant the provider reports: %s`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a pre-deploy consent session honors the grant the provider reports: %s`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a pre-deploy consent session honors the grant the provider reports: %s`. |
| 452 | a network that reports no scopes keeps the requested ones | Coberto — `FacebookConnection.test.ts`, `persists requested scopes when Meta permissions are %s`. Coberto para Threads — `ThreadsConnection.test.ts`, `a network that reports no scopes keeps the requested ones`. Coberto para TikTok — `TikTokConnection.test.ts`, `a network that reports no scopes keeps the requested ones`. Coberto para YouTube — `YouTubeConnection.test.ts`, `a network that reports no scopes keeps the requested ones`. Coberto para Pinterest — `PinterestConnection.test.ts`, `a network that reports no scopes keeps the requested ones`. |
| 466 | threads reads the granted scopes by inspecting the long-lived user token on the threads graph | Coberto — `ThreadsConnection.test.ts`, `threads reads the granted scopes by inspecting the long-lived user token on the threads graph`. |
| 481 | google business keeps the granted scopes through the confirmation page | Fora do escopo — rede excluída (Google Business). |

### `tests/Feature/Social/InstagramControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/InstagramConnectionParity.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 26 | instagram authorize url forces reauth so a second account is reachable | Existente — `InstagramAdapter.test.ts`, `authorizes direct Instagram Login with all five scopes`. |
| 34 | instagram connect redirects to oauth provider | Existente — `SocialChannels.test.ts`, `returns the consent URL with a state and a browser-bound HttpOnly Lax cookie`. |
| 55 | instagram oauth callback creates account | Existente — `InstagramOAuth.test.ts`, `connects: encrypted token, scopes, connectedAt now, subscription flag and fixed redirect`. |
| 89 | instagram callback fails with expired session | Coberto — `InstagramOAuth.test.ts`, `rejects an expired state`. |
| 97 | user can connect multiple instagram accounts | Coberto — `InstagramOAuth.test.ts`, `connects distinct Instagram identities in the same workspace`. |
| 132 | instagram callback handles oauth errors gracefully | Existente — `InstagramOAuth.test.ts`, `reports provider failures as error with no leak`. |
| 149 | instagram connect redirects to create workspace if none exists | Coberto — `SocialChannels.test.ts`, `connect for a workspace the user does not belong to is not found, and a switch flag must be a boolean`. Desvio: o workspace vem do caminho da rota e a conexão sem acesso responde 404, em vez de redirecionar para criar um workspace. |
| 157 | instagram callback refuses an identity already connected via the facebook variant | Coberto — `InstagramOAuth.test.ts`, `refuses a new direct connection for an identity already connected through Facebook`. |
| 193 | instagram callback refuses an account seated through facebook under its professional account id | Coberto — `InstagramOAuth.test.ts`, `uses the provider professional ID when a Facebook connection exists: true`, integra resposta do provedor e recusa. |
| 223 | instagram callback reconnects the original card | Coberto — `InstagramOAuth.test.ts`, `keeps the local id, re-encrypts and moves connectedAt`. |
| 261 | instagram reconnect that authorizes another account says so instead of connecting | Existente — `InstagramOAuth.test.ts`, `refuses a different Instagram identity and leaves the row untouched`. |
| 296 | a connect racing another on the same network says it is busy without filing an error | Não se aplica — o Plunk não usa trava de conexão por rede: a confirmação é de uso único e concorrência gera uma só conexão (`InstagramOAuth.test.ts`, `accepts a state once: replay and concurrent callbacks yield a single connection`). |
| 336 | instagram callback stores the professional account id | Coberto — `InstagramOAuth.test.ts`, `uses the provider professional ID when a Facebook connection exists: false`; Plunk usa o ID profissional como identidade canônica e guarda o ID do aplicativo em `meta`. |
| 358 | instagram callback moves a card connected through facebook back to instagram login | Coberto para canais — `InstagramOAuth.test.ts`, `reconnects a Facebook-linked card through Instagram only for the same identity: false`; ajustes de posts ficam fora do escopo. |

### `tests/Feature/Social/InstagramFacebookControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/InstagramFacebookConnectionParity.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 23 | instagram-facebook authorize url reopens the page selection | Coberto no serviço — `InstagramFacebookAuthorization.test.ts`, `reopens permissions and requests business management by default`. |
| 31 | instagram-facebook unified login sends the business configuration and preserves OAuth state | Coberto — `InstagramOAuth.test.ts`, `preserves state for configured Meta login and refuses a missing publishing grant`. |
| 44 | instagram-facebook unified login requires an explicitly granted publishing permission | Coberto — `InstagramOAuth.test.ts`, `preserves state for configured Meta login and refuses a missing publishing grant`; `InstagramFacebookManagedPages.test.ts` cobre as demais permissões. |
| 66 | instagram-facebook connect redirects to oauth provider | Coberto — `InstagramOAuth.test.ts`, `offers two linked Instagram accounts, then verifies and stores only the selected Page token` verifica a URL de autorização. |
| 88 | instagram-facebook callback follows accounts pagination and shows picker | Coberto — `InstagramOAuth.test.ts`, `offers identities from paginated Facebook pages` com configuração legada e unificada. |
| 164 | instagram-facebook callback connects page when first accounts response is empty | Coberto em conjunto — `InstagramOAuth.test.ts`, `offers identities from paginated Facebook pages` com primeira página vazia e `offers two linked Instagram accounts, then verifies and stores only the selected Page token` para finalização. |
| 228 | instagram-facebook callback still connects when the instagram profile lookup times out | Coberto — `InstagramOAuth.test.ts`, `offers and connects the linked identity when its Instagram profile lookup times out`; simula rejeição por timeout. |
| 278 | instagram-facebook callback skips pages without instagram across paginated results | Coberto — `InstagramOAuth.test.ts`, `skips unlinked Facebook pages across paginated callback results`; finalização é exercitada em `offers two linked Instagram accounts, then verifies and stores only the selected Page token`. |
| 346 | instagram-facebook callback fails without connecting when accounts pagination is incomplete | Coberto — `InstagramOAuth.test.ts`, `does not offer or connect accounts when Facebook pagination fails partway through`. |
| 396 | instagram-facebook finish forgets the pending connection after a successful pick | Coberto — `InstagramOAuth.test.ts`, `offers two linked Instagram accounts, then verifies and stores only the selected Page token` verifica que uma segunda finalização retorna 404. |
| 421 | instagram-facebook reconnect updates the original card via connectIdentity | Coberto — `InstagramOAuth.test.ts`, `reconnects a Facebook-linked Instagram card in place with a fresh page token`. |
| 451 | instagram-facebook confirmation page without a pending connection says it expired | Coberto — `InstagramOAuth.test.ts`, `reports a missing Facebook selection ticket as expired`, e `SocialChannelsSettings.test.tsx`, `shows an expired connection and lets the user restart`. |
| 457 | instagram-facebook callback hides an instagram already connected standalone | Coberto — `InstagramOAuth.test.ts`, `hides an Instagram identity already connected directly when Facebook discovers it`. |
| 512 | instagram-facebook callback hides a standalone instagram whose login reports another id | Coberto — `InstagramOAuth.test.ts`, `hides an Instagram identity already connected directly when Facebook discovers it`; Plunk armazena ID profissional como canônico e ID de aplicativo em `meta`. |
| 568 | instagram via facebook connects a page reached through a business portfolio | Coberto — `InstagramOAuth.test.ts`, `connects an Instagram identity discovered through a Facebook business portfolio`. |
| 621 | instagram via facebook describes every page in rounds without serialising them | Coberto em conjunto — `InstagramFacebookManagedPages.test.ts`, `describes all 45 eligible pages in bounded concurrent rounds` e `InstagramOAuth.test.ts`, `offers all 45 identities after describing linked pages in batches`. |
| 661 | instagram via facebook says the permission is missing when meta lists a page without a token | Coberto — `InstagramOAuth.test.ts`, `reports missing page access when Facebook lists a linked page without its token` (Plunk usa o código equivalente `page_access`). |
| 695 | instagram via facebook does not describe a page it is about to discard | Coberto — `InstagramOAuth.test.ts`, `does not look up an already connected Instagram identity before offering the available page`. |
| 748 | instagram via facebook falls back to the username when meta returns a null name | Coberto — `InstagramOAuth.test.ts`, `uses the Instagram username when Meta returns a null profile name in the callback`, verifica seleção e persistência; `InstagramFacebookManagedPages.test.ts` também cobre o serviço. |
| 783 | instagram via facebook falls back to the page name when the lookups run out of time | Coberto — `InstagramOAuth.test.ts`, `offers and connects the linked identity when its Instagram profile lookup times out`, confirma nome na seleção e na conta salva. |
| 824 | a reconnect keeps the handle it had when the lookup never ran | Coberto — `InstagramOAuth.test.ts`, `preserves the handle and avatar when reconnect profile lookup times out`; timeout simulado durante a consulta. |
| 872 | reconnecting a standalone instagram card through facebook moves it to instagram via facebook | Coberto — `InstagramOAuth.test.ts`, `reconnects an Instagram card through Facebook only for the same identity: false`. |
| 905 | reconnecting through facebook still refuses another instagram account | Coberto — `InstagramConnectionSelection.test.ts`, `refuses a mismatched identity at confirmation when reconnecting`; Plunk recusa a seleção com HTTP 400 em vez do redirect de sessão do TryPost e não altera a conta. |
| 930 | a facebook callback reconnecting a standalone instagram card that finds another instagram account says the page is missing | Coberto — `InstagramOAuth.test.ts`, `reconnects an Instagram card through Facebook only for the same identity: true`: retorna `page_not_found`. |
| 976 | a facebook callback reconnecting an instagram card connected before its account id was stored asks instagram for it | Coberto — `InstagramOAuth.test.ts`, `looks up the professional identity when reconnecting a legacy Instagram card through Facebook`; o caso de referência não inclui automação. |

### `tests/Feature/Social/LinkedInControllerTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 29 | linkedin authorize url carries the member and organization scopes | Fora do escopo — rede explicitamente excluída. |
| 38 | linkedin connect redirects to oauth provider via the openid driver | Fora do escopo — rede explicitamente excluída. |
| 58 | a community management app connects approved pages using organization scopes | Fora do escopo — rede explicitamente excluída. |
| 128 | linkedin connect requests the union of personal and organization scopes | Fora do escopo — rede explicitamente excluída. |
| 138 | connect requests only personal scopes when company pages are disabled | Fora do escopo — rede explicitamente excluída. |
| 148 | connect requests only organization scopes when the personal profile is disabled | Fora do escopo — rede explicitamente excluída. |
| 158 | connect is forbidden when both linkedin capabilities are disabled | Fora do escopo — rede explicitamente excluída. |
| 167 | connect redirects to workspace creation when there is no current workspace | Fora do escopo — rede explicitamente excluída. |
| 214 | linkedin callback offers the member and the organizations they administer | Fora do escopo — rede explicitamente excluída. |
| 236 | linkedin offers only organizations with an id | Fora do escopo — rede explicitamente excluída. |
| 248 | linkedin callback offers only the member when they administer no organization | Fora do escopo — rede explicitamente excluída. |
| 256 | linkedin callback offers only identities with the granted publish scope | Fora do escopo — rede explicitamente excluída. |
| 272 | linkedin callback refuses a grant without any publish scope | Fora do escopo — rede explicitamente excluída. |
| 286 | linkedin uses the requested scopes when the token response does not report scopes | Fora do escopo — rede explicitamente excluída. |
| 301 | linkedin callback fails with expired session | Fora do escopo — rede explicitamente excluída. |
| 309 | linkedin callback handles oauth errors gracefully | Fora do escopo — rede explicitamente excluída. |
| 323 | linkedin leaves the member out when the personal profile is disabled | Fora do escopo — rede explicitamente excluída. |
| 332 | linkedin does not read organizations when company pages are disabled | Fora do escopo — rede explicitamente excluída. |
| 342 | linkedin says there is nothing to connect when the profile is disabled and no page is administered | Fora do escopo — rede explicitamente excluída. |
| 351 | finish refuses an identity whose linkedin capability was switched off after the consent screen | Fora do escopo — rede explicitamente excluída. |
| 366 | finishing with the member creates a linkedin account | Fora do escopo — rede explicitamente excluída. |
| 383 | finishing with the member downloads and stores the avatar | Fora do escopo — rede explicitamente excluída. |
| 395 | finishing with an organization creates a linkedin-page account acting as the member | Fora do escopo — rede explicitamente excluída. |
| 412 | an organization the member does not administer cannot be finished | Fora do escopo — rede explicitamente excluída. |
| 422 | linkedin splits comma-separated approved scopes before saving | Fora do escopo — rede explicitamente excluída. |
| 437 | the member and several organizations can be connected in one go | Fora do escopo — rede explicitamente excluída. |
| 450 | linkedin reconnect keeps the original profile card | Fora do escopo — rede explicitamente excluída. |
| 473 | linkedin reconnect keeps the original page card | Fora do escopo — rede explicitamente excluída. |
| 495 | linkedin reconnect requires publish permission for the original identity | Fora do escopo — rede explicitamente excluída. |
| 532 | linkedin shows an organization already connected as locked | Fora do escopo — rede explicitamente excluída. |
| 550 | linkedin reports a wrong account when a profile reconnect authorizes another member | Fora do escopo — rede explicitamente excluída. |
| 565 | linkedin reports a missing page when a page reconnect does not find it | Fora do escopo — rede explicitamente excluída. |
| 579 | a profile reconnect cannot finish an organization and never downloads its logo | Fora do escopo — rede explicitamente excluída. |
| 601 | a member already connected with no organization is offered locked and is not connected twice | Fora do escopo — rede explicitamente excluída. |
| 626 | linkedin without a pending connection shows the expired page and finish connects nothing | Fora do escopo — rede explicitamente excluída. |
| 641 | a finished linkedin connection leaves no identities or tokens in the session | Fora do escopo — rede explicitamente excluída. |

### `tests/Feature/Social/MastodonControllerTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 26 | mastodon connect page can be rendered | Fora do escopo — rede explicitamente excluída. |
| 32 | user can initiate mastodon oauth flow | Fora do escopo — rede explicitamente excluída. |
| 57 | mastodon registers and authorizes with the scopes the install configures, plus what connecting and publishing need | Fora do escopo — rede explicitamente excluída. |
| 74 | a stale Inertia form registers the Mastodon app with its scopes and reconnects the original channel | Fora do escopo — rede explicitamente excluída. |
| 115 | mastodon checks permission in the workspace where the instance form opened before registering | Fora do escopo — rede explicitamente excluída. |
| 129 | user cannot connect to invalid mastodon instance | Fora do escopo — rede explicitamente excluída. |
| 142 | mastodon oauth callback creates account | Fora do escopo — rede explicitamente excluída. |
| 189 | mastodon callback fails with invalid state | Fora do escopo — rede explicitamente excluída. |
| 211 | mastodon callback fails with expired session | Fora do escopo — rede explicitamente excluída. |
| 224 | user can connect multiple mastodon accounts | Fora do escopo — rede explicitamente excluída. |
| 263 | mastodon connection validates instance url | Fora do escopo — rede explicitamente excluída. |
| 271 | mastodon works with custom instances | Fora do escopo — rede explicitamente excluída. |
| 292 | mastodon callback reconnects the original card | Fora do escopo — rede explicitamente excluída. |
| 338 | mastodon reconnect that authorizes another account says so instead of connecting | Fora do escopo — rede explicitamente excluída. |
| 380 | mastodon refuses an instance on a private network without calling it | Fora do escopo — rede explicitamente excluída. |
| 396 | mastodon refuses an instance whose host resolves to a private address | Fora do escopo — rede explicitamente excluída. |
| 408 | mastodon connects an internal instance when the install allows private networks | Fora do escopo — rede explicitamente excluída. |
| 424 | mastodon connect errors are shown in the user language | Fora do escopo — rede explicitamente excluída. |
| 440 | a token without reported scopes keeps only the scopes sent to Mastodon at consent | Fora do escopo — rede explicitamente excluída. |

### `tests/Feature/Social/PinterestControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/PinterestConnection.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 21 | pinterest authorize url carries the publishing scopes | Coberto — `PinterestConnection.test.ts`, `pinterest authorize url carries the publishing scopes`. |
| 30 | pinterest connect redirects to oauth provider | Coberto — `PinterestConnection.test.ts`, `pinterest connect redirects to oauth provider and remembers the workspace` (a API devolve a URL ao navegador; `client_id`, `redirect_uri` e `response_type` conferidos, sem o segredo). |
| 50 | pinterest oauth callback creates account | Coberto — `PinterestConnection.test.ts`, `pinterest oauth callback creates account only after the identity is confirmed` e `exchanges the code with the basic credentials and reads the profile with the access token`. |
| 99 | pinterest callback reports the new account id and created true on a first connect | Coberto — `PinterestConnection.test.ts`, `pinterest callback reports the new account id and created true on a first connect` (a confirmação responde `accountId` e `created`). |
| 112 | pinterest callback reports created false on a reconnect | Coberto — `PinterestConnection.test.ts`, `pinterest callback reports created false on a reconnect`. |
| 127 | pinterest callback failure connects nothing and flashes no channel | Coberto — `PinterestConnection.test.ts`, `pinterest callback failure connects nothing and flashes no channel`. |
| 136 | pinterest oauth callback splits space-separated approvedScopes before saving | Coberto — `PinterestConnection.test.ts`, `pinterest oauth callback splits space-separated approvedScopes before saving`. |
| 165 | pinterest callback fails with expired session | Coberto — `PinterestConnection.test.ts`, `pinterest callback fails with expired session: no connect session shows the expired page and exchanges nothing`. |
| 175 | user can connect multiple pinterest accounts | Coberto — `PinterestConnection.test.ts`, `user can connect multiple pinterest accounts`. |
| 208 | pinterest callback reconnects the same identity via updateOrCreate | Coberto — `PinterestConnection.test.ts`, `pinterest callback reconnects the original card` (atualiza o nome de usuário e mantém posição e fuso) e `a reconnect offers only the card being reconnected and updates it`. |
| 243 | pinterest callback handles oauth errors gracefully | Coberto — `PinterestConnection.test.ts`, `pinterest callback handles oauth errors gracefully when the token exchange %s`, `a network failure during the exchange reports a failed connect` e `does not connect when the profile %s`. |

### `tests/Feature/Social/SwitchAccountTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialSwitchAccount.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 47 | switching account asks the network for its login or account chooser | Coberto — `FacebookConnection.test.ts`, `requests reauthentication when switching Facebook accounts`; `InstagramFacebookAuthorization.test.ts`, `asks Meta to reauthenticate when switching accounts`. |
| 56 | a plain connect keeps the parameters it always sends | Coberto — `FacebookConnection.test.ts`, `reopens page selection and requests business management by default`; `InstagramAdapter.test.ts`, `authorizes direct Instagram Login with all five scopes`. |
| 68 | networks without a documented account chooser get no extra parameter | Coberto — `InstagramAdapter.test.ts`, `authorizes direct Instagram Login with all five scopes`. Coberto para Threads — `ThreadsConnection.test.ts`, `networks without a documented account chooser get no extra parameter: switch=%s`. |
| 85 | any value other than the exact flag is ignored | Coberto — `SocialChannels.test.ts`, `connect for a workspace the user does not belong to is not found, and a switch flag must be a boolean`. Desvio: o Plunk recebe a bandeira como booleano JSON e recusa qualquer outro valor com 400, em vez de ignorá-lo. |
| 100 | restarting from switch account discards the identities of the first login | Coberto — `FacebookConnection.test.ts`, `discards an abandoned offer when starting a new Facebook connection`; `FacebookConnection.test.ts`, `forgets the Pages it offered when a later connection is cancelled`. Coberto para Threads — `ThreadsConnection.test.ts`, `starting a new connection drops the identities an abandoned one left: switch=true`. |
| 120 | switching account on a form network returns to its empty form step | Fora do escopo — Bluesky e Mastodon são redes excluídas. |
| 135 | mastodon forces a new login on the instance only when switching account | Fora do escopo — rede excluída (Mastodon). |
| 151 | the confirmation page links switch account to the start route with the same context | Coberto — `SocialChannelsSettings.test.tsx`, `shows account switching instructions and returns to the same selection`; `SocialChannelsSettings.test.tsx`, `lets a Facebook user switch accounts and return to the same selection`. |
| 164 | switch account is offered only while there is an account to confirm | Coberto — `SocialChannelsSettings.test.tsx`, `shows account switching instructions and returns to the same selection`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `a reconnect offers only the card being reconnected, with no switch account`. |
| 172 | google connects ask only for their own scopes, never the ones granted to other features of the same app | Fora do escopo — rede excluída (Google Business); o YouTube pede só os próprios escopos (`YouTubeConnection.test.ts`, `the account chooser is always requested and switching adds nothing else: switch=%s`). |

### `tests/Feature/Social/TelegramConnectionTest.php`

Destino planejado `apps/api/src/controllers/__tests__/TelegramConnection.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 55 | issues a signed connect code carrying the workspace | Coberto — `TelegramConnection.test.ts`, `issues a signed connect code carrying the workspace`. |
| 69 | links the channel when the webhook receives a matching /connect | Coberto — `TelegramConnection.test.ts`, `links the channel when the webhook receives a matching /connect`. |
| 90 | stores the channel photo as the account avatar on connect | Coberto — `TelegramConnection.test.ts`, `stores the channel photo as the account avatar on connect`. |
| 110 | links a private channel that has no username | Coberto — `TelegramConnection.test.ts`, `links a private channel that has no username`. |
| 125 | connects a second telegram channel alongside the first | Coberto — `TelegramConnection.test.ts`, `connects a second telegram channel alongside the first`. |
| 145 | reconnects an existing telegram channel | Coberto — `TelegramConnection.test.ts`, `reconnects an existing telegram channel`. |
| 165 | issues a connect code that carries the reconnect card | Coberto — `TelegramConnection.test.ts`, `issues a connect code that carries the reconnect card`. |
| 178 | keeps the reconnect card on its own chat when a different channel posts the code | Coberto — `TelegramConnection.test.ts`, `keeps the reconnect card on its own chat when a different channel posts the code`. |
| 203 | lets the user retry in the right chat with the same code | Coberto — `TelegramConnection.test.ts`, `lets the user retry in the right chat with the same code`. |
| 226 | reconnects the card when its own chat posts the code | Coberto — `TelegramConnection.test.ts`, `reconnects the card when its own chat posts the code, keeping its position, schedule and goal`. |
| 246 | consumes the code once so it cannot be replayed for another chat | Coberto — `TelegramConnection.test.ts`, `consumes the code once so it cannot be replayed for another chat`. |
| 264 | stores reaction counts on the matching post from a reaction update | Fora do escopo — reações de posts e analytics, etapas 4–6. |
| 290 | does not store reactions on a post from a different channel with the same message id | Fora do escopo — reações de posts e analytics, etapas 4–6. |
| 316 | labels custom emoji reactions with a fallback | Fora do escopo — reações de posts e analytics, etapas 4–6. |
| 339 | connects without an avatar when the channel has no photo | Coberto — `TelegramConnection.test.ts`, `connects without an avatar when the channel has no photo`. |
| 356 | rejects the webhook without the secret token | Coberto — `TelegramConnection.test.ts`, `rejects the webhook without the secret token`. |
| 363 | ignores the webhook for a tampered or expired code | Coberto — `TelegramConnection.test.ts`, `ignores the webhook for a tampered or expired code`. |
| 377 | broadcasts to the workspace with the nonce when a channel connects | Coberto — `TelegramConnection.test.ts`, `reports the account id and created flag for the nonce of a connect`. O Plunk não tem websocket: o diálogo consulta o resultado por nonce, vinculado ao workspace e ao administrador; a ação transmite os mesmos campos (conta e criado). |
| 397 | does not broadcast when the code is tampered or already used | Coberto — `TelegramConnection.test.ts`, `does not report a connection for a tampered or already used code`. |
| 407 | verifies a connected telegram account via getChat | Coberto — `TelegramConnection.test.ts`, `verifies a connected telegram account via getChat`. |
| 419 | throws TokenExpiredException when getChat reports the chat is no longer reachable | Coberto — `TelegramConnection.test.ts`, `throws TokenExpiredException when getChat reports the chat is no longer reachable`. |
| 437 | throws PlatformUnavailableException when getChat fails transiently | Coberto — `TelegramConnection.test.ts`, `throws PlatformUnavailableException when getChat fails transiently`. |
| 450 | throws PlatformUnavailableException, not TokenExpiredException, when the shared bot token is rejected | Coberto — `TelegramConnection.test.ts`, `throws PlatformUnavailableException, not TokenExpiredException, when the shared bot token is rejected`. |
| 466 | registers the webhook via the artisan command | Coberto — `TelegramConnection.test.ts`, `registers the webhook through the setWebhook method`. O comando artisan vira `yarn workspace api telegram:set-webhook`; o teste cobre a chamada com URL e segredo. |
| 480 | reports a busy connect instead of letting the webhook fail | Coberto — `TelegramConnection.test.ts`, `reports a busy connect instead of letting the webhook fail, and accepts the same code afterwards`. Diferente do TryPost, o bloqueio é tomado antes de gastar o código, então a mesma tentativa pode ser repetida. |
| 505 | telegram connection uses source telegram | Fora do escopo — telemetria de produto (PostHog) do TryPost; o Plunk não tem esse rastreamento. |
| 527 | a telegram reconnect does not dispatch connected | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 546 | a telegram connection still succeeds when tracking it fails | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 563 | a telegram connection does not dispatch connected when PostHog is disabled | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |

### `tests/Feature/Social/ThreadsControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/ThreadsConnection.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 24 | threads connect redirects to oauth | Coberto — `ThreadsConnection.test.ts`, `threads connect redirects to oauth`; a API retorna a URL para o navegador. |
| 40 | threads oauth callback creates account | Coberto — `ThreadsConnection.test.ts`, `threads oauth callback creates account only after the identity is confirmed`; a referência exige confirmação antes de salvar. Troca de código, token longo, escopos e perfil conferidos em `exchanges the code and the short-lived token with the configured credentials`. |
| 83 | threads callback fails with invalid state | Coberto — `ThreadsConnection.test.ts`, `threads callback fails with invalid state and never reaches the provider`. |
| 104 | threads callback fails with expired session | Coberto — `ThreadsConnection.test.ts`, `a callback without its connect session shows the expired confirmation page and exchanges nothing`. |
| 117 | user can connect multiple threads accounts | Coberto — `ThreadsConnection.test.ts`, `user can connect multiple threads accounts`. |
| 158 | threads callback handles token exchange failure | Coberto — `ThreadsConnection.test.ts`, `threads callback handles token exchange failure`. |
| 183 | threads callback fails the connect when the long-lived token exchange fails | Coberto — `ThreadsConnection.test.ts`, `threads callback fails the connect when the long-lived token exchange fails`; nada é gravado nem oferecido. |
| 216 | threads callback records a 60-day expiry when the long-lived exchange omits expires_in | Coberto — `ThreadsConnection.test.ts`, `threads callback records a 60-day expiry when the long-lived exchange omits expires_in`. |
| 255 | threads callback reconnects the original card | Coberto — `ThreadsConnection.test.ts`, `threads callback reconnects the original card`; posição e fuso do cartão são preservados. |
| 303 | threads reconnect that authorizes another account says so instead of connecting | Coberto — `ThreadsConnection.test.ts`, `threads reconnect that authorizes another account says so instead of connecting`. |
| 348 | threads connect asks for the scopes the install configures | Coberto parcialmente — `ThreadsConnection.test.ts`, `threads connect asks for the scopes the install configures`. As asserções de `ThreadReplies::supports` e `ChannelPermissions::disabledFeatures` pertencem ao compositor (respostas encadeadas), fora do escopo desta etapa. |

### `tests/Feature/Social/TikTokControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/TikTokConnection.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 26 | tiktok authorize url disables auto auth | Coberto — `TikTokConnection.test.ts`, `tiktok authorize url disables auto auth`. Também confirma que não há outros parâmetros de troca de conta (`the account chooser is always requested and switching adds nothing else`). |
| 34 | tiktok authorize url carries the default scopes | Coberto — `TikTokConnection.test.ts`, `tiktok authorize url carries the default scopes`. A lista padrão vive em `TikTokConfig.test.ts`. |
| 77 | tiktok connect requests scopes from config | Coberto — `TikTokConnection.test.ts`, `tiktok connect requests scopes from config`. |
| 87 | tiktok connect redirects to oauth provider | Coberto — `TikTokConnection.test.ts`, `tiktok connect redirects to oauth provider and remembers the workspace`. A API retorna a URL para o navegador; `client_key`, `redirect_uri` e `response_type` conferidos, sem o segredo. |
| 107 | tiktok oauth callback creates account | Coberto — `TikTokConnection.test.ts`, `tiktok oauth callback creates account only after the identity is confirmed`. Troca de código (corpo do formulário), perfil com Bearer, tokens criptografados e escopos concedidos conferidos em `exchanges the code with the configured credentials and reads the profile with the access token`. O callback aceita só a confirmação posterior, como a referência. |
| 143 | tiktok connects using only the profile fields allowed by the token | Coberto — `TikTokConnection.test.ts`, `tiktok connects using only the profile fields allowed by the token: %s`. Casos: perfil recusado (sem `username` nos campos), perfil concedido e concessão omitida (usa os escopos solicitados). |
| 185 | tiktok callback fails with expired session | Coberto — `TikTokConnection.test.ts`, `tiktok callback fails with expired session: no connect session shows the expired page and exchanges nothing`. |
| 195 | user can connect multiple tiktok accounts | Coberto — `TikTokConnection.test.ts`, `user can connect multiple tiktok accounts`. |
| 230 | tiktok callback handles oauth errors gracefully | Coberto — `TikTokConnection.test.ts`, `tiktok callback handles oauth errors gracefully when the token exchange %s`. Falha do provedor, 503, erro com 200 e corpo ilegível, além de falha de rede. |
| 248 | tiktok connect carries a reconnect id into the session | Coberto — `TikTokConnection.test.ts`, `tiktok connect carries a reconnect id into the session only for this workspace and network`. |
| 271 | tiktok callback reconnects the original card | Coberto — `TikTokConnection.test.ts`, `tiktok callback reconnects the original card`. |
| 311 | tiktok reconnect that authorizes another account says so instead of connecting | Coberto — `TikTokConnection.test.ts`, `tiktok reconnect that authorizes another account says so instead of connecting`. |

### `tests/Feature/Social/XControllerTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 31 | x authorize url uses the current host and pkce | Fora do escopo — rede explicitamente excluída. |
| 40 | x connect redirects to oauth provider | Fora do escopo — rede explicitamente excluída. |
| 60 | x oauth callback creates account | Fora do escopo — rede explicitamente excluída. |
| 98 | x oauth callback stores the subscription tier | Fora do escopo — rede explicitamente excluída. |
| 125 | x callback fails with expired session | Fora do escopo — rede explicitamente excluída. |
| 139 | user can connect multiple x accounts | Fora do escopo — rede explicitamente excluída. |
| 170 | x callback reconnects the original card | Fora do escopo — rede explicitamente excluída. |
| 205 | x callback handles oauth errors gracefully | Fora do escopo — rede explicitamente excluída. |
| 222 | x reconnect that authorizes another account says so | Fora do escopo — rede explicitamente excluída. |

### `tests/Feature/Social/YouTubeControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/YouTubeConnection.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 22 | youtube authorize url offers the account chooser | Coberto — `YouTubeConnection.test.ts`, `youtube authorize url offers the account chooser`. |
| 30 | youtube connect redirects to oauth provider | Coberto — `YouTubeConnection.test.ts`, `youtube connect redirects to oauth provider and remembers the workspace`. |
| 53 | youtube oauth callback creates account with single channel | Coberto — `YouTubeConnection.test.ts`, `youtube oauth callback creates account with single channel`. |
| 105 | youtube offers every channel google returns and connects the one picked | Coberto — `YouTubeConnection.test.ts`, `youtube offers every channel google returns and connects the one picked`. |
| 156 | youtube callback fails when no channels found | Coberto — `YouTubeConnection.test.ts`, `youtube callback fails when no channels found`. |
| 184 | youtube callback fails with expired session | Coberto — `YouTubeConnection.test.ts`, `youtube callback fails with expired session: no connect session shows the expired page and exchanges nothing`. |
| 194 | user can connect multiple youtube accounts | Coberto — `YouTubeConnection.test.ts`, `user can connect multiple youtube accounts`. |
| 239 | youtube callback handles oauth errors gracefully | Coberto — `YouTubeConnection.test.ts`, `youtube callback handles oauth errors gracefully when %s`. |
| 256 | youtube reconnect keeps the original card for a single channel | Coberto — `YouTubeConnection.test.ts`, `youtube reconnect keeps the original card for a single channel`. |
| 303 | youtube reconnect shows channel_not_found when the channel is missing | Coberto — `YouTubeConnection.test.ts`, `youtube reconnect shows channel_not_found when the channel is missing`. |
| 344 | youtube reconnect narrows a multi channel response to its own card | Coberto — `YouTubeConnection.test.ts`, `youtube reconnect narrows a multi channel response to its own card`. |
| 394 | youtube skips an already connected channel and takes the next one | Coberto — `YouTubeConnection.test.ts`, `youtube skips an already connected channel and takes the next one`. |

### `tests/Feature/Channels/ChannelDefaultsTest.php`

Destino planejado `apps/api/src/controllers/__tests__/ChannelSettings.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 12 | the posting schedule casts to and from JSON | Coberto — `ChannelSettings.test.ts`, `the posting schedule casts to and from JSON`. |
| 27 | a channel without a schedule reads null | Coberto — `ChannelSettings.test.ts`, `a channel without a schedule reads null`. |
| 48 | a new channel takes the connecting user time zone, goal 3 and a generated schedule | Coberto — `ChannelSettings.test.ts`, `a new channel takes the default time zone, goal 3 and a generated schedule, appended after the others`. Desvio: o Plunk não guarda fuso por usuário, então o fuso inicial é UTC; o seletor das configurações sugere o fuso do navegador primeiro. |
| 60 | without an authenticated user the workspace owner time zone is used | Não se aplica ao Telegram — o Plunk não guarda fuso por usuário nem gera horários ao conectar nenhuma rede (o canal nasce com o padrão `UTC` do esquema); o fuso inicial é do escopo transversal de horários. A conexão por webhook não depende de sessão e é coberta em `links the channel when the webhook receives a matching /connect`. |
| 66 | a new channel takes the canonical zone of a connecting user stored with a legacy alias | Não se aplica — o Plunk não guarda fuso por usuário; a canonização de alias antigo vale ao salvar o fuso do canal, coberta em `ChannelSettings.test.ts`, `a legacy time zone alias is saved under its canonical name`. |
| 73 | reconnecting keeps a customized schedule, goal and time zone | Coberto — `ChannelSettings.test.ts`, `reconnecting keeps a customised schedule, goal and time zone`; `ChannelReorder.test.ts`, `reconnecting a channel keeps its position`. |
| 89 | the telegram connected broadcast carries the account id and created flag | Coberto — `TelegramConnection.test.ts`, `reports the account id and created flag for the nonce of a connect`. Resultado consultado por nonce no lugar do broadcast. |

### `tests/Feature/Channels/ChannelGridTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 61 | the grid lists published feed posts and reels newest first, without stories | Fora do escopo — grade de posts publicados, etapa 4. |
| 100 | a single feed video is shown as a reel and a post without media has no cover | Fora do escopo — grade de posts publicados, etapa 4. |
| 114 | the grid only shows the requested channel | Fora do escopo — grade de posts publicados, etapa 4. |
| 130 | instagram through facebook has a grid too | Fora do escopo — grade de posts publicados, etapa 4. |
| 142 | channels of other networks have no grid | Fora do escopo — grade de posts publicados, etapa 4. |
| 157 | a channel from another workspace is not found | Fora do escopo — grade de posts publicados, etapa 4. |
| 165 | guests are sent to login | Fora do escopo — grade de posts publicados, etapa 4. |
| 170 | members whose posts need approval can view the grid | Fora do escopo — grade de posts publicados, etapa 4. |
| 176 | the grid page size comes from the pagination config | Fora do escopo — grade de posts publicados, etapa 4. |
| 192 | the grid query count does not grow with the number of posts | Fora do escopo — grade de posts publicados, etapa 4. |

### `tests/Feature/Channels/ChannelPauseRemovedTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialChannels.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 8 | the channel toggle routes no longer exist | Coberto — `SocialChannels.test.ts`, `the channel toggle routes no longer exist`. |
| 13 | the MCP server no longer registers a toggle tool | Coberto — `server.test.ts`, `the MCP server no longer registers a channel toggle tool`. |

### `tests/Feature/Channels/ChannelPostingScheduleTest.php`

Destino planejado `apps/api/src/controllers/__tests__/ChannelSettings.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 32 | the settings page renders the channel, schedule, time zones and other channels | Coberto — `ChannelSettings.test.ts`, `the settings render the channel, its schedule and the other channels that have one`. A lista de fusos vem do navegador (`Intl.supportedValuesOf`), coberta em `ChannelSettings.test.tsx`, `the channel time zone picker suggests the browser time zone first`. |
| 52 | members cannot open channel settings | Coberto — `ChannelSettings.test.ts`, `members cannot open channel settings`. |
| 61 | updating saves time zone, goal and schedule | Coberto — `ChannelSettings.test.ts`, `updating saves time zone, goal and schedule`. |
| 74 | update rejects invalid input and saves nothing | Coberto — `ChannelSettings.test.ts`, `update rejects invalid input and saves nothing`. |
| 91 | generate from a goal saves the goal and a matching schedule | Coberto — `ChannelSettings.test.ts`, `generate from a goal saves the goal and a matching schedule`. |
| 100 | an owner without app access can still generate during onboarding | Não se aplica — o Plunk não tem fase de onboarding que restrinja o acesso ao app; dono e administrador geram horários sempre, coberto em `ChannelSettings.test.ts`, `generate from a goal saves the goal and a matching schedule`. |
| 115 | an owner without app access cannot update or copy a schedule | Não se aplica — o Plunk não tem fase de onboarding que restrinja o acesso ao app; o papel é o único controle, coberto em `ChannelSettings.test.ts`, `members without admin rights cannot change, generate or copy a schedule`. |
| 133 | generate recommended without a goal uses three | Coberto — `ChannelSettings.test.ts`, `generate recommended without a goal uses three`. |
| 143 | copy takes the schedule but not the time zone | Coberto — `ChannelSettings.test.ts`, `copy takes the schedule but not the time zone`. |
| 159 | copying from a channel without a schedule is rejected and keeps the target | Coberto — `ChannelSettings.test.ts`, `copying from a channel without a schedule is rejected and keeps the target`. |
| 171 | another workspace channel is not found as target or copy source | Coberto — `ChannelSettings.test.ts`, `another workspace channel is not found as target or copy source`. |
| 185 | the same time on different days is accepted | Coberto — `ChannelSettings.test.ts`, `the same time on different days is accepted`. |
| 195 | a duplicate time within one day is rejected even when other days share it | Coberto — `ChannelSettings.test.ts`, `a duplicate time within one day is rejected even when other days share it`. |
| 207 | a busy queue fails the schedule update, saves nothing and keeps the queued times | Coberto (etapa 4, B2) — `apps/api/src/services/posts/__tests__/PostQueue.test.ts`, `a busy queue fails the whole settings change and stores nothing`. |
| 231 | a busy queue fails generate and copy without touching the schedule | Coberto (etapa 4, B2) — generate e copy passam pelo mesmo `ChannelSettings.save` sob a trava do canal; teste do salvamento ocupado: `apps/api/src/services/posts/__tests__/PostQueue.test.ts`, `a busy queue fails the whole settings change and stores nothing`. |
| 258 | a time zone change saves the zone and moves queued posts together | Coberto (etapa 4, B2) — `apps/api/src/services/posts/__tests__/PostQueue.test.ts`, `a time zone change keeps the local clock time of every queued post` (e variantes com horários de outro dia e de hora em hora). |
| 280 | members without admin rights cannot change, generate or copy a schedule | Coberto — `ChannelSettings.test.ts`, `members without admin rights cannot change, generate or copy a schedule`. |
| 302 | a time zone change keeps the instant of a post with a custom time | Coberto (etapa 4, B2) — `apps/api/src/services/posts/__tests__/PostQueue.test.ts`, `a time zone change keeps a custom post at its instant`. |

### `tests/Feature/Channels/ChannelRoutesTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialChannels.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 19 | admins see the channel list of the current workspace only | Coberto — `SocialChannels.test.ts`, `admins see the channel list of the current workspace only`. |
| 33 | members cannot open the channel list | Coberto — `SocialChannels.test.ts`, `members can read the channel list but cannot manage the channels`. Desvio: no Plunk os membros leem a lista (saúde dos canais); só administradores e donos a alteram. |
| 43 | channel pages render publish and insights for the current workspace | Fora do escopo — rotas de publicação e analytics, etapas 4–6. |
| 62 | channel pages of another workspace are not found | Fora do escopo — rotas de publicação e analytics, etapas 4–6. Isolamento das configurações é coberto em ChannelPostingScheduleTest. |
| 70 | disconnect refuses another workspace channel | Coberto — `SocialChannels.test.ts`, `disconnect refuses another workspace channel`. |

### `tests/Feature/Channels/DisconnectChannelPostsTest.php`

Destino planejado `apps/api/src/controllers/__tests__/SocialChannels.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 61 | disconnecting deletes every post of the channel, whatever its status or origin, with its media | Coberto (etapa 4, B2) — `apps/api/src/controllers/__tests__/ChannelDisconnectPosts.test.ts`, `deletes every post of the channel whatever its status or origin, with its media, and leaves other channels alone`. |
| 96 | disconnecting deletes a post waiting for a network limit, so no retry runs for it | Coberto (etapa 4, B2) — `apps/api/src/controllers/__tests__/ChannelDisconnectPosts.test.ts` (post com `publishStatus: retrying` e `retryAt`, no mesmo teste). |
| 111 | disconnecting leaves other channels and other workspaces alone | Coberto — `SocialChannels.test.ts`, `disconnecting leaves other channels and other workspaces alone`. |
| 128 | disconnecting prunes the google business image of a post still waiting for review | Fora do escopo — remoção/reimportação de posts ou lock da fila, etapas 4–6. |
| 143 | reconnecting the same identity imports its posts again without duplicates | Fora do escopo — remoção/reimportação de posts ou lock da fila, etapas 4–6. |
| 176 | a disconnect that fails to delete the channel keeps its posts, media and images | Divergência — o Plunk apaga os posts em blocos, cada um em sua transação, antes de marcar o canal como desconectado; uma falha no meio deixa o canal conectado e a repetição conclui (a exclusão é idempotente), em vez de desfazer tudo (o TryPost apaga o canal na mesma transação). |
| 194 | a disconnect waits for the channel queue lock and changes nothing while a save holds it | Coberto (etapa 4, B2) — `apps/api/src/controllers/__tests__/ChannelDisconnectPosts.test.ts`, `a disconnect waits for the channel queue lock and changes nothing while a save holds it`. |
| 213 | disconnecting tracks social_account.disconnected with reason removed | Fora do escopo — remoção/reimportação de posts ou lock da fila, etapas 4–6. |
| 242 | disconnecting tracks nothing when PostHog is disabled | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 253 | disconnecting still succeeds when tracking it fails | Fora do escopo — telemetria de produto específica do TryPost, escopo de analytics. |
| 263 | a disconnect refused by a busy queue tracks nothing and shows the error | Fora do escopo — remoção/reimportação de posts ou lock da fila, etapas 4–6. |

### `tests/Feature/Channels/ReorderChannelsTest.php`

Destino planejado `apps/api/src/controllers/__tests__/ChannelReorder.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 57 | reorder persists the new order and both the sidebar and settings list follow it | Coberto — `ChannelReorder.test.ts`, `reorder persists the new order and the list follows it`; `SidebarChannels.test.tsx`, `the second channel can be dragged to the top twice in a row` (a barra lateral e a lista de configurações usam a mesma chave SWR e a mesma rota). |
| 80 | reorder rejects a stale id list and changes nothing | Coberto — `ChannelReorder.test.ts`, `reorder rejects a stale id list and changes nothing`. |
| 101 | reorder requires a list of ids | Coberto — `ChannelReorder.test.ts`, `reorder requires a list of ids`. |
| 115 | only members who manage channels can reorder them | Coberto — `ChannelReorder.test.ts`, `only members who manage channels can reorder them`. |
| 125 | a new channel is appended after the workspace channels | Coberto — `ChannelReorder.test.ts`, `a new channel is appended after the workspace channels`. |
| 139 | reconnecting a channel keeps its position | Coberto — `ChannelReorder.test.ts`, `reconnecting a channel keeps its position`. |
| 154 | the global scope orders every list by position, then created_at and id | Coberto — `ChannelReorder.test.ts`, `every list orders by position, then created_at and id`. |
| 167 | the global scope does not break aggregates, grouping, distinct or relation sub-queries | Não se aplica — o Prisma não tem escopo global: cada consulta declara a própria ordenação e `aggregate`, `count` e `groupBy` não dependem dela (`a new channel is appended after the workspace channels` usa `aggregate`). |

### `tests/Feature/SocialAccount/NetworkUniquenessTest.php`

Destino planejado `apps/api/src/services/social/__tests__/SocialNetworkUniqueness.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 34 | allows a second account of the same network | Coberto — `SocialNetworkUniqueness.test.ts`, `allows a second account of the same network`. |
| 51 | allows both variants of a network side by side | Coberto — `SocialNetworkUniqueness.test.ts`, `allows both variants of a network side by side`. |
| 68 | allows different networks in the same workspace | Coberto — `SocialNetworkUniqueness.test.ts`, `allows different networks in the same workspace`. |
| 84 | allows the same network in different workspaces | Existente — `social-schema.test.ts`, `allows the same identity in two workspaces`. |
| 102 | reconnecting the same account via updateOrCreate is allowed | Coberto — `SocialNetworkUniqueness.test.ts`, `reconnecting the same account via upsert is allowed and keeps one card`. |
| 119 | the same workspace platform identity cannot be stored twice | Existente — `social-schema.test.ts`, `rejects the same identity twice in one workspace`. |
| 134 | connectIdentity refuses to repoint the reconnect target at another identity | Coberto — `SocialNetworkUniqueness.test.ts`, `an identity cannot be moved onto another card of the same workspace`; `InstagramOAuth.test.ts`, `refuses a different Instagram identity and leaves the row untouched`; `TikTokConnection.test.ts`, `tiktok reconnect that authorizes another account says so instead of connecting`; `ThreadsConnection.test.ts`, `threads reconnect that authorizes another account says so instead of connecting`; `PinterestConnection.test.ts`, `pinterest reconnect that authorizes another account says so instead of connecting`. O Plunk não tem `connectIdentity` central: cada rede recusa a troca de identidade ao reconectar. |
| 156 | connectIdentity keeps posts on the card when a stray identity is authorized | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 182 | connectIdentity still reconnects the same identity across a network variant | Coberto — `InstagramOAuth.test.ts`, `reconnects a Facebook-linked card through Instagram only for the same identity`; `InstagramOAuth.test.ts`, `reconnects an Instagram card through Facebook only for the same identity`. |
| 204 | connectIdentity reconnect throws when the new identity is already taken | Coberto — `SocialNetworkUniqueness.test.ts`, `an identity cannot be moved onto another card of the same workspace`; `InstagramOAuth.test.ts`, `refuses a new direct connection for an identity already connected through Facebook`. |
| 227 | connectIdentity ignores a reconnect target from another network | Coberto — `FacebookConnection.test.ts`, `ignores a stored reconnect id belonging to another network`. |
| 252 | the observer leaves a missing platform to the database instead of a type error | Coberto — `SocialNetworkUniqueness.test.ts`, `a missing platform is left to the database instead of a type error`. |
| 269 | connectIdentity serializes connects on the same network | Não se aplica — o Plunk não usa trava de conexão por rede: cada confirmação é um ticket de uso único e a identidade é única por workspace no banco, e a conexão do Instagram trava por identidade; coberto em `InstagramOAuth.test.ts`, `accepts a state once: replay and concurrent callbacks yield a single connection` e, por rede, `consumes a confirmation only once when finishes race`. |
| 294 | connectIdentity does not serialize connects on different networks | Não se aplica — o Plunk não usa trava de conexão por rede: cada confirmação é um ticket de uso único e a identidade é única por workspace no banco, e a conexão do Instagram trava por identidade; coberto em `InstagramOAuth.test.ts`, `accepts a state once: replay and concurrent callbacks yield a single connection` e, por rede, `consumes a confirmation only once when finishes race`. |
| 313 | connectIdentity releases the lock so the next connect proceeds | Não se aplica — o Plunk não usa trava de conexão por rede: cada confirmação é um ticket de uso único e a identidade é única por workspace no banco, e a conexão do Instagram trava por identidade; coberto em `InstagramOAuth.test.ts`, `accepts a state once: replay and concurrent callbacks yield a single connection` e, por rede, `consumes a confirmation only once when finishes race`. |
| 332 | reconnecting through the other variant moves pending posts onto the new platform | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 363 | a variant move leaves a published post on the platform it really published to | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 386 | a variant move resets a content type the new platform cannot publish | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 411 | reconnecting the same variant leaves pending posts untouched | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 439 | a variant move carries a retrying post, which still has a publish ahead of it | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 467 | a variant move leaves a failed post on the platform it failed against | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 490 | reconnecting across a network variant moves only the posts still waiting to publish | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 516 | an instagram login account without a stored account id is not matched across variants and asks instagram nothing | Não se aplica — o Plunk não casa variantes pelo id da conta guardado nem consulta o Instagram para isso: a reconexão por outra variante só vale para a mesma identidade profissional (`InstagramOAuth.test.ts`, `looks up the professional identity when reconnecting a legacy Instagram card through Facebook`). |
| 525 | reconnecting through facebook carries the card analytics over to the new identity | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |
| 570 | a card moved onto an identity it was connected as before takes that sync history back | Fora do escopo — efeito sobre posts, métricas ou importação, etapas 4–6. A identidade é coberta pelos demais casos. |

### `tests/Unit/Socialite/InstagramProviderTest.php`

Destino planejado `apps/api/src/services/social/__tests__/InstagramAdapter.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 13 | instagram provider has correct scopes | Existente — `InstagramAdapter.test.ts`, `authorizes direct Instagram Login with all five scopes`. |
| 25 | instagram provider has correct token url | Existente — `InstagramAdapter.test.ts`, `exchanges the code and returns the professional identity and granted scopes`. |
| 36 | instagram provider generates correct token fields | Existente — mesmo teste, verifica todos os campos do formulário. |
| 53 | instagram provider maps user to object correctly | Existente — mesmo teste, verifica usuário, nome, avatar e ambos os IDs; o ID profissional é a identidade canônica do Plunk. |
| 74 | instagram provider maps user without name uses username | Traduzido — `InstagramAdapter.test.ts`, `uses the username as the display name when the Instagram profile has no name`. |
| 90 | instagram provider reports the permissions the login granted as its scopes | Existente — `exchanges the code and returns the professional identity and granted scopes`, com os formatos plano e documentado. |
| 107 | instagram provider asks for the professional account id with the profile | Existente — mesmo teste, verifica endpoint, token, campos e os dois IDs. |

### `tests/Unit/Social/Meta/GraphPaginatorTest.php`

Destino planejado `apps/api/src/services/social/__tests__/MetaGraphPaginator.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 12 | graph paginator returns a single page when there is no paging.next | Coberto tambem no Facebook - FacebookConnection.test.ts, stores only explicitly granted legacy permissions across pages — `InstagramFacebookPagination.test.ts`, `returns the only page when there is no continuation`. |
| 36 | graph paginator follows paging.next until exhausted | Coberto tambem no Facebook - FacebookConnection.test.ts, offers pages from both accounts pages and stores only the selected page token — `InstagramFacebookPagination.test.ts`, `follows continuations even when the first page is empty`. |
| 80 | graph paginator collects authorized page when first response is empty | Coberto tambem no Facebook - FacebookConnection.test.ts, finds an authorized page after an empty first accounts page — mesmo teste parametrizado. |
| 108 | graph paginator throws when a later request fails after earlier pages succeeded | Coberto tambem no Facebook - FacebookConnection.test.ts, does not connect when %s — `InstagramFacebookPagination.test.ts`, `rejects an HTTP failure on the first or later page`. |
| 137 | graph paginator throws when the first request fails | Coberto tambem no Facebook - FacebookConnection.test.ts, does not connect when %s — mesmo teste parametrizado. |
| 151 | graph paginator throws when the first request cannot connect | Coberto tambem no Facebook - FacebookConnection.test.ts, does not connect when %s — `InstagramFacebookPagination.test.ts`, `rejects a connection failure on the first or later page`. |
| 164 | graph paginator throws when a later request cannot connect | Coberto tambem no Facebook - FacebookConnection.test.ts, does not connect when %s — mesmo teste parametrizado. |
| 196 | graph paginator keeps the token out of the logged connection error | Coberto no fluxo Instagram — mesmo teste verifica erro público sem token; registro de erro no paginador não se aplica, pois ele não registra a exceção de conexão. Fluxo Facebook pertence à etapa 2. |
| 214 | graph paginator stops when paging.next is not a usable string | Coberto tambem no Facebook - FacebookConnection.test.ts, stops at an unusable Page continuation: %s — `InstagramFacebookPagination.test.ts`, `stops when paging.next is not a usable string`; passou na suíte direcionada. |
| 236 | graph paginator throws when paging.next repeats after pages were fetched | Coberto tambem no Facebook - FacebookConnection.test.ts, rejects a %s Page continuation without creating an account — `InstagramFacebookPagination.test.ts`, `rejects a repeated cursor instead of returning an incomplete list`. |
| 271 | graph paginator throws when paging.next points to another host | Coberto tambem no Facebook - FacebookConnection.test.ts, rejects a %s Page continuation without creating an account — `InstagramFacebookPagination.test.ts`, `rejects an off-host continuation without sending it credentials`. |
| 294 | graph paginator throws when the safety page ceiling is reached | Coberto tambem no Facebook - FacebookConnection.test.ts, rejects the Page walk at the 100-page safety limit — `InstagramFacebookPagination.test.ts`, `rejects a walk that exceeds the continuation limit`. |

### `tests/Unit/Social/Meta/ManagedPagesTest.php`

Destino planejado `apps/api/src/services/social/__tests__/MetaManagedPages.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 34 | business portfolio pages are found when me/accounts is empty | Coberto tambem para Facebook - FacebookManagedPages.test.ts, collects pages across portfolios and paginated edges while skipping invalid portfolio IDs — `InstagramFacebookManagedPages.test.ts`: `finds pages in a business portfolio when me/accounts is empty`. |
| 52 | a page listed in both me/accounts and a portfolio is returned once, keeping its user token | Coberto tambem para Facebook - FacebookManagedPages.test.ts, merges duplicate Pages: direct token wins — `InstagramFacebookManagedPages.test.ts`: `keeps the direct page token when the same page appears in a portfolio`. |
| 70 | a page reached with a token wins over the same page reached without one | Coberto tambem para Facebook - FacebookManagedPages.test.ts, merges duplicate Pages: portfolio token replaces a missing token — `InstagramFacebookManagedPages.test.ts`: `prefers a portfolio token over a direct page without one`. |
| 89 | every page meta lists is returned, token or not | Coberto — `MetaManagedPageList.test.ts`, `returns every listed page, including pages without a token`. |
| 107 | only the pages carrying a token are publishable | Coberto — `MetaManagedPageList.test.ts`, `only offers pages carrying a nonempty token for publishing`; o fluxo Instagram também testa a seleção. |
| 117 | a login meta reports as refusing business_management never touches the portfolio edges | Coberto tambem para Facebook - FacebookManagedPages.test.ts, does not read portfolios after business management is declined — `InstagramFacebookManagedPages.test.ts`: `does not request portfolio edges without business_management`. |
| 133 | a refused portfolio index says nothing about the pages behind it | Coberto tambem para Facebook - FacebookManagedPages.test.ts, reports an incomplete walk when the portfolio index rejects with code 200 — `InstagramFacebookManagedPages.test.ts`, `reports an incomplete walk when the portfolio index rejects with code 200`. |
| 149 | a throttled portfolio index leaves the walk unable to vouch for itself | Coberto tambem para Facebook - FacebookManagedPages.test.ts, reports an incomplete walk when the portfolio index rejects with code 4 — mesmo teste com código 4. |
| 165 | the walk gives up on time rather than outliving the request | Coberto tambem no Facebook - FacebookManagedPages.test.ts, stops at the deadline while retaining a direct Page — `InstagramFacebookManagedPages.test.ts`, `stops the portfolio walk at the deadline while retaining the direct page`. |
| 183 | a refused single edge is an answer about that edge, and leaves the walk complete | Coberto tambem para Facebook - FacebookManagedPages.test.ts, classifies a failed portfolio edge with code 200 — `InstagramFacebookManagedPages.test.ts`, `treats a refused portfolio edge as complete when no matching page remains`. |
| 201 | a continuation cut short keeps the pages it already read | Coberto tambem no Facebook - FacebookManagedPages.test.ts, retains a portfolio Page when its continuation fails e reports an incomplete walk if a failed continuation leaves no publishable Page — `retains pages already read from a portfolio edge when its continuation fails` e `reports an incomplete walk when a continuation fails after a retained page is filtered out`. |
| 225 | the cursor budget counts requests, not edges | Coberto tambem no Facebook - FacebookManagedPages.test.ts, shares the continuation budget across portfolio edges — `InstagramFacebookManagedPages.test.ts`, `shares the 25 continuation request budget across portfolio edges`. |
| 245 | a throttled portfolio edge keeps the pages it has and admits it is incomplete | Coberto tambem para Facebook - FacebookManagedPages.test.ts, classifies a failed portfolio edge with code 32 — `InstagramFacebookManagedPages.test.ts`, `keeps direct pages but marks a throttled portfolio edge incomplete`. |
| 263 | an upstream failure listing portfolios keeps the me/accounts pages | Coberto tambem para Facebook - FacebookManagedPages.test.ts, retains a direct Page when listing portfolios fails — `InstagramFacebookManagedPages.test.ts`, `keeps direct pages but marks an upstream portfolio index failure incomplete`. |
| 277 | a failing me/accounts still aborts instead of reporting no pages | Coberto tambem para Facebook - FacebookConnection.test.ts, does not connect when first page fails — `InstagramFacebookManagedPages.test.ts`: `aborts when the direct page list fails`. |
| 285 | pages spread across several portfolios are all collected | Coberto tambem para Facebook - FacebookManagedPages.test.ts, collects pages across portfolios and paginated edges while skipping invalid portfolio IDs — `InstagramFacebookManagedPages.test.ts`: `collects pages from multiple portfolios and every batch of edges`. |
| 307 | a paginated portfolio edge is followed to the end | Coberto tambem para Facebook - FacebookManagedPages.test.ts, collects pages across portfolios and paginated edges while skipping invalid portfolio IDs — `InstagramFacebookManagedPages.test.ts`, `follows a paginated portfolio edge and keeps every page`. |
| 328 | a cursor that fails after the first page keeps that page and admits it is incomplete | Coberto tambem no Facebook - FacebookManagedPages.test.ts, retains a portfolio Page when its continuation fails e reports an incomplete walk if a failed continuation leaves no publishable Page — teste de retenção e `reports an incomplete walk when a continuation fails after a retained page is filtered out`. |
| 347 | a portfolio entry without an id is skipped | Coberto tambem para Facebook - FacebookManagedPages.test.ts, collects pages across portfolios and paginated edges while skipping invalid portfolio IDs — `InstagramFacebookManagedPages.test.ts`: `skips portfolio entries without a valid id`. |
| 363 | more portfolios than the walk reads is an incomplete walk, not a failed one | Coberto tambem no Facebook - FacebookManagedPages.test.ts, reports an incomplete portfolio index when it has a continuation and no usable Pages — `InstagramFacebookManagedPages.test.ts`, `marks a portfolio index with another page incomplete while retaining pages read`. |
| 381 | the portfolio list is read in one request, never paginated | Coberto tambem para Facebook - FacebookManagedPages.test.ts, reads the portfolio index only once even when it has a continuation — `InstagramFacebookManagedPages.test.ts`, `reads the portfolio index only once even when Meta supplies a continuation`. |
| 398 | portfolio edges are read concurrently rather than one after another | Coberto tambem no Facebook - FacebookManagedPages.test.ts, reads portfolio edges concurrently in rounds of at most twenty — `InstagramFacebookManagedPages.test.ts`, `reads portfolio edges concurrently in rounds of at most twenty`. |
| 411 | pages from every round survive the merge, not just the first | Coberto tambem no Facebook - FacebookManagedPages.test.ts, keeps Pages from every round of portfolio edges — `InstagramFacebookManagedPages.test.ts`: `collects pages from multiple portfolios and every batch of edges`. |
| 434 | a portfolio edge paging off-host never gets the token | Coberto tambem para Facebook - FacebookManagedPages.test.ts, stops an off-host portfolio continuation without sending its token — `InstagramFacebookManagedPages.test.ts`, `stops an off-host portfolio cursor and keeps the page already read`. |
| 450 | an off-host cursor stops the edge instead of re-reading it | Coberto tambem para Facebook - FacebookManagedPages.test.ts, stops an off-host portfolio continuation without sending its token — `InstagramFacebookManagedPages.test.ts`, `marks an off-host portfolio continuation incomplete while keeping earlier pages`. |
| 472 | the cursor budget stops a walk that would never end | Coberto tambem no Facebook - FacebookManagedPages.test.ts, shares the continuation budget across portfolio edges — `InstagramFacebookManagedPages.test.ts`, `shares the 25 continuation request budget across portfolio edges`. |
| 491 | the deadline stops me/accounts from paginating forever | Coberto — `InstagramFacebookPagination.test.ts`, `stops the direct page walk at its deadline before requesting a continuation`. |
| 504 | a pages-api throttle on a user token is a throttle, not an answer | Coberto tambem para Facebook - FacebookManagedPages.test.ts, classifies a failed portfolio edge with code 32 — `InstagramFacebookManagedPages.test.ts`, `keeps direct pages but marks a throttled portfolio edge incomplete` com código 32. |

### `tests/Feature/Parity/ChannelPermissionsParityTest.php`

Destino: `apps/api/src/__tests__/integration/social-channels-parity.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 35 | a channel without the publish scope cannot schedule on the web, api and mcp, and the refusal names the network | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 51 | a channel without the publish scope still saves a draft on the web, api and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 63 | publishing a stored post on a channel without the publish scope is refused before anything goes out | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 73 | scheduling to several channels refuses only the one that lacks the publish scope, naming its destination | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 90 | a channel missing only analytics scopes still schedules on the web, api and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 106 | the web composer refuses only the channel that lacks the publish scope, on its own destination | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 122 | a thread on a channel without the replies scope is refused on its replies on the web, api and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 140 | a member who cannot reconnect the channel is told an admin needs to, on the web and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 158 | publishing now or rescheduling a post on a channel without the publish scope is refused and leaves it as it was | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 175 | a member creating a post on a channel without the publish scope is told an admin needs to reconnect it | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 187 | adding a post on a channel without the publish scope to the queue is refused and leaves it a draft | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 201 | a member whose posts need approval is told an admin needs to reconnect the channel, and no request goes to approval | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 215 | publishing a reel with a cover now on the web, on a channel without the cover scopes, is refused and leaves it a draft | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 225 | reordering a queue holding a reel with a cover, on a channel without the cover scopes, is refused and moves nothing | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 279 | a reel with a cover on a channel without the cover scopes is refused on its media on the web, api and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 292 | a reel with a cover on a channel without the cover scopes still saves a draft | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 309 | publishing a stored reel with a cover on a channel without the cover scopes is refused before anything goes out | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 319 | a member who cannot reconnect the channel is told an admin needs to when publishing a stored reel with a cover | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 329 | approving a reel with a cover on a channel without the cover scopes is refused on its media on the web, api and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 351 | attaching media to a scheduled reel with a cover on a channel without the cover scopes is refused on the api and mcp | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 367 | a scheduled reel with a cover on a channel without the cover scopes cannot change | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 375 | with the reel cover turned off, a reel with a cover schedules on the web, api and mcp and saves without its cover | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 390 | a reel with a cover on a channel granted the cover scopes schedules on the web, api and mcp and keeps its cover | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 405 | rescheduling a reel with a cover on a channel without the cover scopes is refused and leaves it as it was | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 419 | adding a reel with a cover on a channel without the cover scopes to the queue is refused and leaves it a draft | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |
| 433 | an approver who cannot reconnect the channel is told an admin needs to when approving a reel with a cover | Fora do escopo — publicação, fila, aprovação ou composer nas etapas 4–6. A disponibilidade dos escopos entra nas suítes de permissões e lista. |

### `tests/Feature/Parity/ChannelsParityTest.php`

Destino: `apps/api/src/__tests__/integration/social-channels-parity.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 29 | listing channels returns the same accounts on the api and mcp, including timezone and posting_goal | Coberto — `social-channels-parity.test.ts`, `listing channels returns the accounts with their timezone and posting goal`. Api e mcp: Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais (`server.test.ts`, `the MCP server no longer registers a channel toggle tool` confirma que nenhuma ferramenta de canal existe). |
| 47 | the api and mcp list what a channel cannot do until it is reconnected | Coberto — `social-channels-parity.test.ts`, `the list says what a channel cannot do until it is reconnected`. Api e mcp: Não se aplica — o Plunk só expõe canais pela API de sessão do painel. |
| 61 | the api exposes exactly the channel list, boards, instagram audio, discord channels, insights, posting schedule and queue routes | Fora do escopo — rede excluída (Discord). |
| 74 | pinterest boards refuse a non pinterest account differently on the web, api and mcp | Coberto na versão web — `PinterestBoards.test.ts`, `rejects a social account that is not pinterest`. Api e mcp: Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 83 | pinterest boards of another workspace are refused on the api and mcp | Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 91 | discord channels degrade to an empty list on the web but fail on the api and mcp when discord is unavailable | Fora do escopo — rede excluída (Discord). |
| 104 | discord channels return the same list on the web, api and mcp | Fora do escopo — rede excluída (Discord). |
| 116 | discord mentions are a web-only route with no api counterpart | Fora do escopo — rede excluída (Discord). |
| 121 | creating a pinterest board works the same on the web, api and mcp and refreshes the cached boards | Coberto na versão web — `PinterestBoards.test.ts`, `creating a board refreshes the cached boards`. Api e mcp: Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 149 | pinterest board creation failures get the web message on the api and mcp | Coberto na versão web — `PinterestBoards.test.ts`, `reports a pinterest rate limit and other failures: %s`. Api e mcp: Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 166 | pinterest board creation refuses the same names and accounts on the web, api and mcp without calling pinterest | Coberto na versão web — `PinterestBoards.test.ts`, `validates the board name: %s` e `rejects a social account that is not pinterest` (nenhuma chamada ao Pinterest). Api e mcp: Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 190 | instagram audio search and details return the same tracks on the web, api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 209 | instagram audio asks an account connected without facebook to link it on the web, api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 223 | instagram audio says the lookup failed when instagram does not answer on the web, api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 238 | instagram audio says the lookup failed for a removed track on the web, api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 250 | instagram audio refuses an account of another network on the web, api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 267 | instagram audio lookups of another workspace are refused on the api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 278 | instagram audio refuses lookups past the workspace allowance on the api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |
| 298 | instagram audio refuses an id that is not a number and a search that is too long on the web, api and mcp | Fora do escopo — recurso do composer, etapa 4–6. |

### `tests/Browser/ChannelGridTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 54 | an instagram channel offers the grid view and the grid lays posts out in three columns | Fora do escopo — grade de posts publicados, etapa 4. |
| 102 | the grid sits under the shared channel header, which stays put while the grid scrolls | Fora do escopo — grade de posts publicados, etapa 4. |
| 139 | the grid keeps the schedule view switch and the new post button | Fora do escopo — grade de posts publicados, etapa 4. |
| 169 | clicking a carousel tile opens its media in the lightbox | Fora do escopo — grade de posts publicados, etapa 4. |
| 188 | the grid tooltip shows the sent time in the user zone, not the browser zone | Fora do escopo — grade de posts publicados, etapa 4. |
| 205 | the grid links to the channel board | Fora do escopo — grade de posts publicados, etapa 4. |
| 219 | a reel with an uploaded cover shows that cover on the grid, and one with a picked frame shows the frame | Fora do escopo — grade de posts publicados, etapa 4. |

### `tests/Browser/ChannelInsightsTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 96 | a range preset reloads the page with that range and keeps the table state | Fora do escopo — tela de analytics, etapas 4–6. |
| 109 | finishing the import refreshes the available metrics and the publication table | Fora do escopo — tela de analytics, etapas 4–6. |
| 139 | the channel header exports this channel and rows open the post details or the network post | Fora do escopo — tela de analytics, etapas 4–6. |
| 163 | a publication with a TryPost post opens the post details on the insights page | Fora do escopo — tela de analytics, etapas 4–6. |
| 184 | the post details opened from insights copy the link of the sent post | Fora do escopo — tela de analytics, etapas 4–6. |
| 208 | the post details opened from insights share the link of the sent post in a new post | Fora do escopo — tela de analytics, etapas 4–6. |
| 230 | the post details of a sent post without a link offer no share or copy link | Fora do escopo — tela de analytics, etapas 4–6. |
| 251 | on a phone the channel insights range presets collapse into a dropdown | Fora do escopo — tela de analytics, etapas 4–6. |
| 270 | the channel insights header sticks under the channel header with a divider like the workspace insights | Fora do escopo — tela de analytics, etapas 4–6. |
| 285 | the per post table shows ten posts per page with numbered pages kept in the url | Fora do escopo — tela de analytics, etapas 4–6. |
| 325 | reels, stories and videos show the content type badge with its icon, other types show none | Fora do escopo — tela de analytics, etapas 4–6. |
| 350 | the per post table shows the post media from our bucket, a video by its cover frame | Fora do escopo — tela de analytics, etapas 4–6. |
| 369 | a channel without the insights permission is told above its report how to grant it | Fora do escopo — tela de analytics, etapas 4–6. |
| 380 | a channel with every permission shows no permission notice | Fora do escopo — tela de analytics, etapas 4–6. |
| 387 | a member is told an admin needs to grant the insights permission, with no link | Fora do escopo — tela de analytics, etapas 4–6. |
| 399 | a channel missing only the publish scope shows no insights notice | Fora do escopo — tela de analytics, etapas 4–6. |

### `tests/Browser/ChannelInsightsFiltersTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 73 | the post type filter lists this platform types and narrows the URL and the totals | Fora do escopo — filtros de analytics, etapas 4–6. |
| 100 | history navigation re-syncs the label filter with the page | Fora do escopo — filtros de analytics, etapas 4–6. |
| 122 | on a phone both filters show only their icon and chevron | Fora do escopo — filtros de analytics, etapas 4–6. |
| 135 | the post type filter search matches each word typed in any order and ignores case | Fora do escopo — filtros de analytics, etapas 4–6. |
| 148 | a YouTube channel shows no post type filter and no type tag | Fora do escopo — filtros de analytics, etapas 4–6. |
| 163 | a channel without the post type filter keeps the type tag | Fora do escopo — filtros de analytics, etapas 4–6. |
| 181 | a TikTok channel keeps the post type filter but shows no type tag | Fora do escopo — filtros de analytics, etapas 4–6. |
| 193 | the post type filter leaves a gap between the search and the first type | Fora do escopo — filtros de analytics, etapas 4–6. |
| 203 | a type already in the URL keeps the post type filter on a network without it so it can be cleared | Fora do escopo — filtros de analytics, etapas 4–6. |

### `tests/Browser/ChannelMediaIssueTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 16 | an Instagram media warning links to the network limits | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 59 | Instagram feed has no global aspect control and asks to adjust unsupported images | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 78 | Facebook has no aspect ratio selector and accepts an image of any ratio | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 93 | saving an Instagram post stores no global aspect ratio | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 117 | Instagram original preview falls back to square when image dimensions are unavailable | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 128 | supported Instagram original image keeps its own aspect and can publish | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 141 | Instagram image adjustment offers supported crop presets and clears the original warning | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 163 | Instagram image editor saves alt text on the selected slide | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 190 | appearance filter saves a new image without cropping its original dimensions | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 228 | a media ratio warning names the destination with the same message the server returns | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 255 | an Instagram feed post without media shows the inline warning once, under the post type | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 304 | a thread reply says why its media is refused | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 326 | a warning about the post's media as a whole shows once, above the editor | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 344 | every network says why its media is refused inside its card | Fora do escopo — validação de mídia no composer, etapas 4–6. |
| 380 | a post type that takes no media says so once, above the editor | Fora do escopo — validação de mídia no composer, etapas 4–6. |

### `tests/Browser/ChannelMetricsCardTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 93 | the metrics card loads after the page and opens on content impact | Fora do escopo — métricas de canal, etapas 4–6. |
| 134 | the card shows a skeleton while the series reloads for a new range | Fora do escopo — métricas de canal, etapas 4–6. |
| 156 | the metric menu lists the channel metrics and switches the chart to one metric | Fora do escopo — métricas de canal, etapas 4–6. |
| 185 | the follower growth rate preset draws the last twelve months and ignores the filters | Fora do escopo — métricas de canal, etapas 4–6. |
| 207 | presets swap the chart series and the selected preset and period survive a filter change | Fora do escopo — métricas de canal, etapas 4–6. |
| 237 | a one-day range still draws the posts of that day | Fora do escopo — métricas de canal, etapas 4–6. |
| 248 | the mode toggle shows the comparison period and both periods | Fora do escopo — métricas de canal, etapas 4–6. |
| 270 | the insight banner reads the selected chart against the previous period | Fora do escopo — métricas de canal, etapas 4–6. |
| 300 | on a phone the presets wrap and the mode toggle sits under the legend | Fora do escopo — métricas de canal, etapas 4–6. |
| 322 | the column chooser hides and adds columns and remembers the choice | Fora do escopo — métricas de canal, etapas 4–6. |
| 349 | columns kept in a shape the table cannot read fall back to the default ones | Fora do escopo — métricas de canal, etapas 4–6. |
| 362 | a chart whose metrics have nothing in the previous period offers no comparison | Fora do escopo — métricas de canal, etapas 4–6. |
| 386 | the axis prints each tick exactly, with the decimals a half step needs | Fora do escopo — métricas de canal, etapas 4–6. |
| 404 | net new followers change by a count, never a percentage | Fora do escopo — métricas de canal, etapas 4–6. |
| 416 | a metric shows no change when the previous period had none of it | Fora do escopo — métricas de canal, etapas 4–6. |
| 436 | the channel chart shares the period the view shows: the previous one in Comparison, both in Both | Fora do escopo — métricas de canal, etapas 4–6. |
| 455 | a wide legend in the Both view shrinks on the share card to leave the channel’s name its room | Fora do escopo — métricas de canal, etapas 4–6. |

### `tests/Browser/ChannelPostingGoalTest.php`

Destino planejado `apps/web/src/components/__tests__/ChannelPostingGoal.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 155 | a newly created channel opens the goal flow and saves the chosen goal | Coberto — `ChannelPostingGoal.test.tsx`, `a newly created channel opens the goal flow and saves the chosen goal`. |
| 173 | a custom goal uses the stepper | Coberto — `ChannelPostingGoal.test.tsx`, `a custom goal uses the stepper`. |
| 188 | customize goes to the channel settings page | Coberto — `ChannelPostingGoal.test.tsx`, `customize goes to the channel settings page`. |
| 202 | the goal step matches the wide card layout with right-side radios | Fora do escopo — a grade larga com rádios à direita: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 228 | on a phone the goal step shows a full-width Next above the help | Fora do escopo — o botão Avançar em largura total no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 255 | on a phone the recommended step stacks Done, Customize and Change goal in full width | Fora do escopo — os botões empilhados no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 281 | the recommended-time help opens above its trigger and links to the docs | Coberto — `ChannelPostingGoal.test.tsx`, `the recommended-time help opens above its trigger and links to the docs`. |
| 307 | the recommended step bolds the times, orders its footer and shows no success toast | Coberto — `ChannelPostingGoal.test.tsx`, `the recommended step bolds the times, orders its footer and shows no success toast`. |
| 332 | connecting a channel fires a confetti burst that cleans up after itself | Coberto — `ChannelPostingGoal.test.tsx`, `connecting a channel fires a confetti burst that cleans up after itself`. |
| 347 | confetti stays off when the user prefers reduced motion | Coberto — `ChannelPostingGoal.test.tsx`, `confetti stays off when the user prefers reduced motion`. |

### `tests/Browser/ChannelReorderTest.php`

Destino planejado `apps/web/src/components/__tests__/ChannelNavigation.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 49 | the channels settings page lists channels without reordering them | Coberto — `ChannelNavigation.test.tsx`, `lists the channels in their saved order, one per row, with settings and actions`. Desvio: a aba de configurações mantém também os botões de mover (teclado), além do arrastar da barra lateral. |
| 63 | a sidebar channel can be moved with the keyboard | Coberto — `ChannelNavigation.test.tsx`, `a channel can be moved with the keyboard and the order persists`. |
| 79 | a stale reorder is rolled back and reported | Coberto — `ChannelNavigation.test.tsx`, `a stale reorder is rolled back and reported`. |

### `tests/Browser/ChannelSettingsPageTest.php`

Destino planejado `apps/web/src/components/__tests__/ChannelSettings.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 54 | adding a weekday time, removing one and toggling a day persist | Coberto — `ChannelSettings.test.tsx`, `adding a weekday time, removing one and toggling a day persist`. |
| 82 | the time zone and goal save from the page | Coberto — `ChannelSettings.test.tsx`, `the time zone and goal save from the page`. |
| 101 | clear all, generate from goal and copy from another channel | Coberto — `ChannelSettings.test.tsx`, `clear all, generate from goal and copy from another channel`. |
| 136 | the copy from channel search filters the list and a pick asks to confirm | Coberto — `ChannelSettings.test.tsx`, `the copy from channel search filters the list and a pick asks to confirm`. |
| 169 | a fifth time on a day is blocked | Coberto — `ChannelSettings.test.tsx`, `a fifth time on a day is blocked`. |
| 185 | a channel without a schedule shows the empty state | Coberto — `ChannelSettings.test.tsx`, `a channel without a schedule shows the empty state`. |
| 196 | two rapid removes on different days both persist | Coberto — `ChannelSettings.test.tsx`, `two rapid removes on different days both persist`. |
| 214 | meet my posting goal is disabled with a hint once the goal is met | Coberto — `ChannelSettings.test.tsx`, `meet my posting goal is disabled with a hint once the goal is met`. |
| 241 | the schedule grid follows the week start and the 12-hour clock | Coberto — `ChannelSettings.test.tsx`, `the schedule grid follows the week start and the 12-hour clock`. |
| 255 | the channel time zone picker suggests the browser time zone first | Coberto — `ChannelSettings.test.tsx`, `the channel time zone picker suggests the browser time zone first`. |
| 267 | changing the time zone asks first and cancel and escape keep the old zone | Coberto — `ChannelSettings.test.tsx`, `changing the time zone asks first and cancel and escape keep the old zone`. |
| 294 | confirming the time zone saves it and reflows the queue into the new zone slots | Coberto — `ChannelSettings.test.tsx`, `the time zone and goal save from the page`. O reordenamento da fila ao mudar o fuso pertence à etapa 4 (pendente: não há fila de posts).; somente o reflow da fila pertence à etapa 4. |
| 319 | on a phone the schedule stacks one day per row in week-start order without horizontal scroll | Fora do escopo — a grade empilhada no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 343 | on a phone toggling a day, adding and removing a time persist | Fora do escopo — as ações do cronograma no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |

### `tests/Browser/ChannelsSettingsTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialChannelsSettings.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 24 | channels are listed one per row with settings and actions | Coberto — `ChannelNavigation.test.tsx`, `lists the channels in their saved order, one per row, with settings and actions`. |
| 42 | disconnecting a channel asks for the translated disconnect keyword, not the handle | Coberto — `SocialChannelsSettings.test.tsx`, `requires confirmation before deleting the link and refreshes the account state` (botão desabilitado até a palavra exata, com espaços aparados) e `shows the disconnect keyword with a copy button, and the pt-BR keyword is the TryPost one` (`disconnect` / `desconectar`). Desvio: a desconexão do Plunk é local e reversível, mas pede a palavra como no TryPost. |
| 73 | an empty workspace shows only the centered illustration with a connect button | Coberto — `ChannelNavigation.test.tsx`, `an empty workspace shows only the empty state with a connect button`. |
| 99 | a channel with a lost connection shows the disconnected dot in the list and the channel header | Coberto — `ChannelNavigation.test.tsx`, `a channel that lost its connection says so instead of asking for new permissions`; `SocialChannelsSettings.test.tsx`, `shows an expired connection and lets the user restart`. |
| 124 | refresh connection in the disconnect dialog closes it instead of disconnecting | Coberto — `ChannelNavigation.test.tsx`, `refresh connection in the disconnect dialog closes it instead of disconnecting`. |
| 145 | the disconnect dialog shows the keyword with a copy button, like the other confirmations | Coberto — `SocialChannelsSettings.test.tsx`, `shows the disconnect keyword with a copy button, and the pt-BR keyword is the TryPost one` (botão Copiar da `ConfirmDialog`, que passa a oferecê-lo em toda confirmação por palavra). |
| 173 | an instagram login channel offers to link a facebook page, which reconnects that card through facebook | Coberto — `ChannelNavigation.test.tsx`, `an instagram login channel offers to link a facebook page, which reconnects that card through facebook`. |
| 206 | each channel row shows its weekly posting goal without a popover, or a link to set one | Coberto — `ChannelNavigation.test.tsx`, `each channel row shows its weekly posting goal without a popover, or a link to set one`. |
| 228 | each channel row shows its time zone and posting times, and the list is searched and filtered by network | Coberto — `ChannelNavigation.test.tsx`, `each channel row shows its time zone and posting times, and the list is searched and filtered by network`. |
| 280 | the channels list loads its next page without repeating a channel | Coberto — `ChannelNavigation.test.tsx`, `channel list pagination`: 25 por página, próxima página pelo botão Carregar mais ou ao rolar (IntersectionObserver), sem repetir canais, busca sobre toda a lista e reordenação enviando todos os canais. Desvio: a paginação é no cliente porque `GET social-channels` devolve todos os canais. |
| 299 | the settings cog and the actions menu of a channel row show a tooltip, and the menu still opens | Coberto — `ChannelNavigation.test.tsx`, `lists the channels in their saved order, one per row, with settings and actions`. A dica (`title`) do cog de configurações é verificada nesse teste; o Plunk não tem menu de ações por linha, e sim botões. |
| 323 | a channel that lacks a permission a feature needs says so and offers to reconnect | Coberto — `ChannelNavigation.test.tsx`, `a channel that lacks a permission a feature needs says so and offers to reconnect`. |
| 345 | a channel that lost its connection says so instead of asking for new permissions | Coberto — `ChannelNavigation.test.tsx`, `a channel that lost its connection says so instead of asking for new permissions`. |
| 362 | on a phone a channel that needs new permissions offers its reconnect button under the row | Fora do escopo — o botão de reconectar sob a linha no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |

### `tests/Browser/CommandPaletteTest.php`

Destino planejado `apps/web/src/components/__tests__/ChannelNavigation.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 37 | the shortcut opens the palette and escape closes it | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 54 | the palette lists quick actions, navigation and channels | Fora do escopo — a paleta de comandos do Plunk é global e não lista canais; a conexão fica na aba de canais. |
| 92 | typing filters the list and exposes settings and insights pages | Fora do escopo — a paleta de comandos do Plunk é global e não lista canais; a conexão fica na aba de canais. |
| 122 | an unmatched query shows the empty state | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 136 | selecting a channel opens its publish page and it shows up under recent | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 165 | invite and connect open their dialogs for admins | Fora do escopo — a paleta de comandos do Plunk é global e não lista canais; a conexão fica na aba de canais. |
| 187 | members can create but not invite or connect | Fora do escopo — a paleta de comandos do Plunk é global e não lista canais; a conexão fica na aba de canais. |
| 200 | the shortcut does not open the palette over the post composer | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 215 | when the workspace changes while the page stays mounted, a channel picked in the palette is kept under the new workspace | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |

### `tests/Browser/ComposerChannelSettingsTest.php`

Destino realizado `apps/web/src/components/__tests__/SocialChannelsSettings.test.tsx` (bloco `Pinterest boards`).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 79 | every network with settings renders them as label and control rows under the editor | Fora do escopo — composer, etapa 4–6. |
| 136 | the instagram channel card picks its content type from a radio row above the editor | Fora do escopo — composer, etapa 4–6. |
| 166 | a pinterest pin takes its type from the media | Fora do escopo — composer, etapa 4–6. |
| 184 | the pinterest board picker searches, refreshes and creates boards | Coberto — `SocialChannelsSettings.test.tsx`, `the pinterest board picker searches, refreshes and creates boards`; também `reports a failed refresh and a failed creation with the message Pinterest produced`, `lets members open the boards of a connected channel, without connection actions` e `offers no boards for a channel that is not connected or is of another network`. A escolha do quadro para um Pin fica no compositor (etapas 4–6). |
| 233 | the google business card picks its type in the header and lists the fields in the reference order | Fora do escopo — composer, etapa 4–6. |
| 293 | the google business panel shows a server validation error under its field | Fora do escopo — composer, etapa 4–6. |
| 315 | the google business event shows start and end time fields beside the dates when add time is on | Fora do escopo — composer, etapa 4–6. |
| 356 | the youtube card saves its fields in the reference order with the AI label last | Fora do escopo — composer, etapa 4–6. |
| 412 | the tiktok AI label is the last row and saves is_aigc | Fora do escopo — composer, etapa 4–6. |
| 434 | google business seeds event dates in the user time zone and an offer drops the event times | Fora do escopo — composer, etapa 4–6. |
| 472 | the instagram card shows share to feed on reels, the AI label last and on every type | Fora do escopo — composer, etapa 4–6. |
| 518 | the instagram reel card adds collaborators and a checked trial reel, and asks to link Facebook for music | Fora do escopo — composer, etapa 4–6. |
| 564 | save and link keeps a scheduled reel scheduled and opens the Facebook requirements to reconnect the account | Fora do escopo — composer, etapa 4–6. |
| 595 | save and link never publishes a scheduled reel switched to share now | Fora do escopo — composer, etapa 4–6. |
| 619 | save and link explains why a scheduled reel that cannot be saved stays open | Fora do escopo — composer, etapa 4–6. |
| 639 | save and link keeps a pending reel pending for a member who needs approval | Fora do escopo — composer, etapa 4–6. |
| 658 | save and link asks an approver to decide on a pending reel first | Fora do escopo — composer, etapa 4–6. |
| 677 | save and link saves a draft reel as a draft before linking Facebook | Fora do escopo — composer, etapa 4–6. |
| 693 | the collaborators notice shows once in this browser | Fora do escopo — composer, etapa 4–6. |
| 717 | an invalid collaborator in any position shows its error | Fora do escopo — composer, etapa 4–6. |
| 739 | a picked track whose cover link expired gets a fresh cover from instagram | Fora do escopo — composer, etapa 4–6. |
| 764 | a picked track whose cover cannot be refreshed shows the music icon instead | Fora do escopo — composer, etapa 4–6. |
| 783 | the instagram reel card picks music for an account connected through Facebook | Fora do escopo — composer, etapa 4–6. |
| 842 | the instagram card counts hashtags down to five and warns past the limit | Fora do escopo — composer, etapa 4–6. |
| 876 | the mastodon content warning counts against the post | Fora do escopo — composer, etapa 4–6. |
| 895 | the threads card offers a topic and a ghost post drops the topic and the media tray | Fora do escopo — composer, etapa 4–6. |
| 925 | a threads card with a link card can switch to a ghost post, which keeps the link and drops the card | Fora do escopo — composer, etapa 4–6. |
| 951 | a bluesky thread starts from the toolbar and stacks its replies under the post | Fora do escopo — composer, etapa 4–6. |
| 983 | a threads ghost post offers no thread | Fora do escopo — composer, etapa 4–6. |
| 999 | a threads thread switched to a ghost post is held back with a warning until it is a thread again | Fora do escopo — composer, etapa 4–6. |
| 1022 | a threads thread on an account connected before the replies permission asks to reconnect and stays a draft | Fora do escopo — composer, etapa 4–6. |
| 1045 | a member who cannot manage channels is told an admin needs to reconnect, with no button | Fora do escopo — composer, etapa 4–6. |
| 1065 | a thread reply of invisible characters is empty like on the server | Fora do escopo — composer, etapa 4–6. |
| 1080 | a server error on a thread reply shows under that reply | Fora do escopo — composer, etapa 4–6. |
| 1105 | a Mastodon reply keeps its media inside the preview, in line with its text | Fora do escopo — composer, etapa 4–6. |
| 1132 | a thread reply shows its own media under it and keeps it on save | Fora do escopo — composer, etapa 4–6. |
| 1170 | the mastodon preview hides the post behind its content warning on every post of the thread | Fora do escopo — composer, etapa 4–6. |
| 1186 | an x thread starts from the toolbar and counts each reply against the account limit | Fora do escopo — composer, etapa 4–6. |
| 1211 | the x card offers the ai-generated switch with its explanation and saves it | Fora do escopo — composer, etapa 4–6. |
| 1227 | a story with a stored thread can be saved to the schedule after removing its replies | Fora do escopo — composer, etapa 4–6. |
| 1270 | shift enter opens the next post of an x thread and backspace on an empty post folds it back | Fora do escopo — composer, etapa 4–6. |
| 1302 | arrow keys move between the posts of a thread from the end and the start of each one | Fora do escopo — composer, etapa 4–6. |
| 1337 | the preview scrolls to the thread post being edited | Fora do escopo — composer, etapa 4–6. |
| 1357 | editing a scheduled post offers to move it back to drafts | Fora do escopo — composer, etapa 4–6. |
| 1373 | the google business preview shows no verified badge | Fora do escopo — composer, etapa 4–6. |
| 1384 | a youtube video with neither text nor a title warns in its card until a title is set | Fora do escopo — composer, etapa 4–6. |
| 1402 | the tiktok interactions read as full sentences and the compliance text lines up with the fields | Fora do escopo — composer, etapa 4–6. |
| 1427 | tiktok has no post type choice: photos make a photo post and a video a video post | Fora do escopo — composer, etapa 4–6. |
| 1451 | tiktok takes photos or a single video, never both, and says so in its card | Fora do escopo — composer, etapa 4–6. |
| 1469 | every action on a media tile shows its name in a tooltip | Fora do escopo — composer, etapa 4–6. |
| 1497 | the tiktok preview shows a photo on black, with no blurred fill around it | Fora do escopo — composer, etapa 4–6. |
| 1510 | the google business event times follow the user clock and pick from a list | Fora do escopo — composer, etapa 4–6. |
| 1544 | the facebook preview lays several photos out as the feed collage, not stacked | Fora do escopo — composer, etapa 4–6. |
| 1571 | every character counter in the composer shares one design | Fora do escopo — composer, etapa 4–6. |
| 1614 | a failed instagram music search says so and lets the picker close | Fora do escopo — composer, etapa 4–6. |
| 1632 | searching instagram music asks instagram once the typing stops | Fora do escopo — composer, etapa 4–6. |
| 1658 | the picked track plays and pauses from its card and can be removed | Fora do escopo — composer, etapa 4–6. |
| 1689 | a trial reel shows its explanation under the options and its badge on the preview | Fora do escopo — composer, etapa 4–6. |
| 1702 | collaborators added on the instagram card are saved with the post | Fora do escopo — composer, etapa 4–6. |
| 1723 | a collaborator typed without pressing Enter is added when the field loses focus and saved with the post | Fora do escopo — composer, etapa 4–6. |
| 1737 | playing the reel preview video plays the picked track at the chosen music volume and pausing it stops the track | Fora do escopo — composer, etapa 4–6. |
| 1788 | playing the picked track from its card plays the music only and leaves the reel preview video still | Fora do escopo — composer, etapa 4–6. |
| 1822 | a collaborator link shows the link cursor of a link that opens a new tab | Fora do escopo — composer, etapa 4–6. |
| 1835 | shift enter in an earlier post of an x thread opens the new post right below it | Fora do escopo — composer, etapa 4–6. |

### `tests/Browser/ComposerSingleChannelTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 31 | one channel opens its own editor directly and a second channel returns to the shared step | Fora do escopo — composer de canal, etapas 4–6. |
| 80 | saving a single channel draft keeps its network fields on the post | Fora do escopo — composer de canal, etapas 4–6. |
| 103 | the youtube title follows the caption until the title is edited | Fora do escopo — composer de canal, etapas 4–6. |
| 134 | scheduling a single channel saves its post with the chosen format | Fora do escopo — composer de canal, etapas 4–6. |
| 173 | editing a single channel post opens its own editor | Fora do escopo — composer de canal, etapas 4–6. |
| 194 | a channel that needs media keeps the shared step and shows the requirement | Fora do escopo — composer de canal, etapas 4–6. |

### `tests/Browser/ConnectChannelDialogTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialConnectDialog.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 53 | the connect button opens the network grid | Coberto — `ChannelNavigation.test.tsx`, `the connect button opens the network grid, in alphabetical order`. Também Threads: `SocialChannelsSettings.test.tsx`, `offers a Threads profile in the channel grid and starts its connection`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `offers a Threads profile in the channel grid and starts its connection` e `does not offer Threads when the install switched it off`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `offers a TikTok account in the channel grid and starts its connection`, `lists the networks alphabetically with TikTok after Threads` e `does not offer TikTok when the install switched it off`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `the connect button opens the grid with a YouTube channel that starts its connection`, `lists the networks alphabetically with YouTube last`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `offers a Pinterest account in the channel grid and starts its connection`, `lists the networks alphabetically with Pinterest between Instagram and Threads` e `does not offer Pinterest when the install switched it off`. Coberto para Telegram — `SocialChannelsSettings.test.tsx`, `lists Telegram between Pinterest and Threads with its subtitle`; `does not offer Telegram when the install switched it off`. |
| 66 | instagram shows its method step inside the same dialog and can go back | Coberto — `ChannelNavigation.test.tsx`, `instagram shows its method step inside the same dialog and can go back`. |
| 85 | an oauth network leaves for its consent screen in the same tab | Coberto — `ChannelNavigation.test.tsx`, `an oauth network leaves for its consent screen in the same tab`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `offers a Threads profile in the channel grid and starts its connection`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `offers a TikTok account in the channel grid and starts its connection`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `the connect button opens the grid with a YouTube channel that starts its connection`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `offers a Pinterest account in the channel grid and starts its connection`. Não se aplica a Telegram — conecta pelo bot, sem redirecionamento; o cartão abre o passo do bot no mesmo diálogo, coberto no teste da linha 358. |
| 99 | the connect dialog is a fixed 840 by 700 frame with the grid scrolling inside | Fora do escopo — o quadro fixo do diálogo de conexão: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 131 | the info button opens the network details and back returns to the grid | Coberto — `SocialChannelsSettings.test.tsx`, `the info button opens the Threads details and back returns to the grid`; `ChannelNavigation.test.tsx`, `instagram details connect opens the method step in the dialog`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `the info button opens the Threads details and back returns to the grid`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `the info button opens the TikTok details and back returns to the grid`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `the info button opens the YouTube details and back returns to the grid`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `the info button opens the Pinterest details and back returns to the grid`. Coberto para Telegram — `SocialChannelsSettings.test.tsx`, `the info button opens the Telegram details, without a works-well-with list, and back returns to the grid`. |
| 155 | connecting from the details view starts the same flow as the card | Coberto — `SocialChannelsSettings.test.tsx`, `connecting from the Threads details starts the same flow as the card and links its help`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `connecting from the Threads details starts the same flow as the card and links its help`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `connecting from the TikTok details starts the same flow as the card and links its help`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `connecting from the YouTube details starts the same flow as the card and links its help`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `connecting from the Pinterest details starts the same flow as the card and links its help`. Coberto para Telegram — `SocialChannelsSettings.test.tsx`, `connecting from the Telegram details starts the same flow as the card and links its help`. |
| 172 | instagram details connect opens the method step in the dialog | Coberto — `ChannelNavigation.test.tsx`, `instagram details connect opens the method step in the dialog`. |
| 202 | the instagram step offers the instagram login and facebook cards side by side, links its help and asks before closing | Coberto — `ChannelNavigation.test.tsx`, `the instagram step offers the instagram login and facebook cards side by side, links its help and asks before closing`. |
| 289 | on a phone the instagram step stacks the facebook card under the instagram login card | Fora do escopo — o cartão do Facebook empilhado no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 312 | connect to instagram leaves for the instagram login | Existente — `SocialChannelsSettings.test.tsx`, `shows loading before the empty state and starts consent for an owner`. |
| 323 | connect through facebook on the instagram step leaves for the facebook login | Coberto — `ChannelNavigation.test.tsx`, `connect through facebook on the instagram step leaves for the facebook login`. |
| 358 | the telegram step shows its instructions, copies and regenerates the command, links the help and asks before closing | Coberto — `SocialChannelsSettings.test.tsx`, `the telegram step shows its instructions, copies and regenerates the command, links the help and asks before closing`; também `keeps the same command when the code comes from the wrong chat, and finishes when the right one posts it`, `says the command expired, disables copying and generates a new one` e `stops asking once the dialog is closed`. |
| 451 | closing the network list does not ask for confirmation | Coberto — `ChannelNavigation.test.tsx`, `closing the network list does not ask for confirmation`; `SocialChannelsSettings.test.tsx`, `closing the network list from the Threads details does not ask for confirmation`. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `closing the network list from the Threads details does not ask for confirmation`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `closing the network list from the TikTok details does not ask for confirmation`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `closing the network list from the YouTube details does not ask for confirmation`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `closing the network list from the Pinterest details does not ask for confirmation`. Coberto para Telegram — `SocialChannelsSettings.test.tsx`, `closing the network list from the Telegram details does not ask for confirmation`. |

### `tests/Browser/ConnectConfirmationTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialConnectConfirmation.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 109 | several pages: pick some, select all, and finish on the first connected channel | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `lets the user pick some Pages, select all eligible ones, and finish with the picked ids`; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `lets the user pick some Pages, select all eligible ones, and finish with the picked ids`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Threads: um único perfil; `SocialChannelsSettings.test.tsx`, `pre-checks the single profile and finishes with its id`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `pre-checks the single account and finishes with its id`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `pre-checks the single account and finishes with its id`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `pre-checks the single account and finishes with its id`. |
| 146 | pages already connected stay in place, locked, uncounted and skipped by select all | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `keeps already connected Pages locked, uncounted and skipped by select all`; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `keeps already connected Pages locked, uncounted and skipped by select all`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `locks an already connected profile and says so`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `locks an already connected account and says so`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `locks an already connected account and says so`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `locks an already connected account and says so`. |
| 193 | when every page is already connected the list is locked and says so | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `locks the list and says so when every Page is already connected`; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `locks the list and says so when every Page is already connected`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `locks an already connected profile and says so`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `locks an already connected account and says so`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `locks an already connected account and says so`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `locks an already connected account and says so`. |
| 227 | a cancelled consent shows the cancelled state with try again and back | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `explains Facebook %s and allows retry: %s` (cancelled, com Tentar novamente e Voltar); Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `explains Facebook %s and allows retry: %s`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `explains Threads %s (%s) with a way back and a retry`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `explains TikTok %s (%s) with a way back and a retry`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `explains YouTube %s (%s) with a way back and a retry`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `explains Pinterest %s (%s) with a way back and a retry`. |
| 250 | the close button leaves without connecting, back to where the connection started | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed`; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. |
| 265 | need help opens the connection guide, the docs and what to do when an account is missing | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `offers help with the guide, the docs and what to do when a Page is missing`; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `offers help with the guide, the docs and what to do when a Page is missing`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `offers help with the Threads guide, the docs and what to do when the account is missing`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `offers help with the TikTok guide, the docs and what to do when the account is missing`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `offers help with the YouTube guide, the docs and what to do when the account is missing`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `offers help with the Pinterest guide, the docs and what to do when the account is missing`. |
| 290 | on a phone the cards fill the width and the footer stays in view | Fora do escopo para Facebook — layout em celular depende de renderização real; o diálogo usa largura total (`w-[calc(100%-1.5rem)]`) e não há teste de navegador no Plunk; Fora do escopo — layout em celular depende de renderização real; vale também para o Instagram via Facebook. Fora do escopo para Threads — mesma razão que Facebook (layout em celular). Fora do escopo para TikTok — mesma razão que Facebook (layout em celular). |
| 320 | the bluesky and mastodon steps use the same page with the TryPost mark next to the network logo | Fora do escopo — caso exclusivo de Bluesky ou Mastodon. |
| 347 | bluesky shows the email confirmation requirement instead of allowing connection | Fora do escopo — caso exclusivo de Bluesky ou Mastodon. |
| 375 | a bluesky connection started without a return page finishes on its channel page | Fora do escopo — caso exclusivo de Bluesky ou Mastodon. |
| 407 | the fragment a network appends to its redirect is cleared from the address bar | Não se aplica a Facebook — o Plunk recebe o resultado por parâmetros de consulta e não por fragmento de URL; Não se aplica — o Plunk recebe o resultado por parâmetros de consulta e não por fragmento de URL, também no Instagram. Não se aplica a Threads — resultado por parâmetros de consulta. Não se aplica a TikTok — resultado por parâmetros de consulta. |
| 417 | the bluesky and mastodon forms use the standard field layout with hints under the inputs | Fora do escopo — caso exclusivo de Bluesky ou Mastodon. |
| 436 | the fragment a network appends to the callback is gone once the confirmation page shows | Não se aplica a Facebook — o Plunk recebe o resultado por parâmetros de consulta e não por fragmento de URL; Não se aplica — o Plunk recebe o resultado por parâmetros de consulta e não por fragmento de URL, também no Instagram. Não se aplica a Threads — resultado por parâmetros de consulta. Não se aplica a TikTok — resultado por parâmetros de consulta. |
| 448 | finish shows its loading state and stays disabled while the connection is saved | Coberto para Facebook — `SocialChannelsSettings.test.tsx`, `keeps finishing disabled and the dialog open while the connection is saved`; Coberto para Instagram — `SocialChannelsSettings.test.tsx`, `keeps finishing disabled and the dialog open while the connection is saved`. o mesmo componente `InstagramConnectionFinish` atende o Instagram via Facebook (`method="UNIFIED"`) e seus testes o exercitam assim. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `leaves without connecting when the dialog is closed, and stays open while saving`. |

### `tests/Browser/ConnectSwitchAccountTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialConnectConfirmation.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 87 | switch account shows how to use another account and back returns to the selection | Coberto para Facebook - SocialChannelsSettings.test.tsx, lets a Facebook user switch accounts and return to the same selection; demais redes pendentes — `SocialChannelsSettings.test.tsx`, `shows account switching instructions and returns to the same selection`; falta fluxo Facebook próprio. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `lets a Threads user switch accounts and return to the same selection`. Coberto para TikTok — `SocialChannelsSettings.test.tsx`, `lets a TikTok user switch accounts and return to the same selection`. Coberto para YouTube — `SocialChannelsSettings.test.tsx`, `lets a YouTube user switch accounts and return to the same selection`. Coberto para Pinterest — `SocialChannelsSettings.test.tsx`, `lets a Pinterest user switch accounts and return to the same selection`. |
| 119 | connect restarts the login with the switch flag, the account chooser and the same return page | Coberto para Facebook - FacebookConnection.test.ts, requests reauthentication when switching Facebook accounts e SocialChannelsSettings.test.tsx, lets a Facebook user switch accounts and return to the same selection; Plunk retorna a configuracoes de canais — `SocialChannelsSettings.test.tsx`, `shows account switching instructions and returns to the same selection`, e `InstagramFacebookAuthorization.test.ts`, `asks Meta to reauthenticate when switching accounts`; falta verificar contexto de retorno e fluxo Facebook. Coberto para Threads — `SocialChannelsSettings.test.tsx`, `lets a Threads user switch accounts and return to the same selection`. A API não acrescenta parâmetro de seletor de conta para Threads (`ThreadsConnection.test.ts`). Coberto para TikTok — `TikTokConnection.test.ts`, `Pinterest has no account chooser, so switching adds nothing to the consent url: switch=%s` (o consentimento não tem parâmetro de troca de conta); `SocialChannelsSettings.test.tsx`, `lets a TikTok user switch accounts and return to the same selection`. Coberto para YouTube — `YouTubeConnection.test.ts`, `the account chooser is always requested and switching adds nothing else: switch=%s` (o consentimento Google sempre usa `prompt=select_account consent`); `SocialChannelsSettings.test.tsx`, `lets a YouTube user switch accounts and return to the same selection`. Coberto para Pinterest — `PinterestConnection.test.ts`, `Pinterest has no account chooser, so switching adds nothing to the consent url: switch=%s` (o consentimento não tem parâmetro de troca de conta); `SocialChannelsSettings.test.tsx`, `lets a Pinterest user switch accounts and return to the same selection`. |
| 146 | switch account on bluesky returns to its form with empty fields | Fora do escopo — rede excluída (Bluesky). |
| 185 | on a phone switch account shows a short label next to the logos | Fora do escopo — o rótulo curto de trocar de conta no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. Fora do escopo para Threads — layout em celular. Fora do escopo para TikTok — layout em celular. Fora do escopo para YouTube — layout em celular. Fora do escopo para Pinterest — layout em celular. |

### `tests/Browser/DarkModeSurfacesTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialConnectDialog.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 19 | in dark mode a dialog is a raised surface, lighter than the page behind it | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 46 | in dark mode the new menu icons stand out from their tiles | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 77 | in dark mode the new button hovers one step lighter, not to the palest violet | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 112 | in dark mode the idea board columns and cards step up from the page | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 145 | in dark mode each insights section is one card outlined against the page panel | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 196 | in dark mode the connect channel dialog keeps its 8px frame around the inner panel, like light | Fora do escopo — a moldura do diálogo no modo escuro: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |

### `tests/Browser/DialogFullScreenMobileTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialConnectDialog.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 56 | on a phone a dialog fills the screen with the close button and the footer in view | Fora do escopo — o diálogo em tela cheia no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 106 | on a phone an alert dialog fills the screen with its footer in view | Fora do escopo — o diálogo em tela cheia no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |
| 129 | on a phone a delete confirmation stays a centered card instead of filling the screen | Fora do escopo — o diálogo em tela cheia no celular: layout e responsividade não são verificáveis em jsdom; o comportamento equivalente é coberto pelos testes de componente. |

### `tests/Browser/InsightsChannelFilterTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 71 | the channel filter scopes the dashboard and keeps the channel in the url | Fora do escopo — filtros de analytics, etapas 4–6. |
| 96 | the follower bar tooltip shows the verified mark of an X channel | Fora do escopo — filtros de analytics, etapas 4–6. |
| 111 | the followers chart prints each channel’s number next to its bar or at the end of its line | Fora do escopo — filtros de analytics, etapas 4–6. |
| 144 | the follower bar tooltip lists where the channel started and the toolbar fits a 390px viewport | Fora do escopo — filtros de analytics, etapas 4–6. |
| 175 | a channel without data shows the filtered empty state and history navigation re-syncs the selection | Fora do escopo — filtros de analytics, etapas 4–6. |
| 210 | a channel that lost followers reads as a loss in the tooltip, the Growth view and the headline | Fora do escopo — filtros de analytics, etapas 4–6. |
| 233 | the posts card heads with every channel’s posts and lists the channels only when stacked | Fora do escopo — filtros de analytics, etapas 4–6. |
| 252 | on a phone the channel, label and post type filters open as sheets | Fora do escopo — filtros de analytics, etapas 4–6. |
| 281 | the followers line axis never prints two ticks alike when the counts are close | Fora do escopo — filtros de analytics, etapas 4–6. |
| 301 | a channel without a follower reading in the period gets no label at the end of the lines | Fora do escopo — filtros de analytics, etapas 4–6. |
| 315 | on a touch screen a tap on a line’s label, which never leaves it, fades no other line | Fora do escopo — filtros de analytics, etapas 4–6. |
| 343 | a follower change of a thousand or more reads short and signed, the same in every language | Fora do escopo — filtros de analytics, etapas 4–6. |
| 359 | picking a label narrows the post metrics and keeps the label in the url | Fora do escopo — filtros de analytics, etapas 4–6. |
| 379 | picking untagged counts only the posts without a label and clearing the filter brings every post back | Fora do escopo — filtros de analytics, etapas 4–6. |
| 425 | a picked label stays through a range change and goes into the export links | Fora do escopo — filtros de analytics, etapas 4–6. |
| 445 | history back re-syncs the label filter of the workspace insights with the page | Fora do escopo — filtros de analytics, etapas 4–6. |
| 466 | a deleted label in the url keeps the workspace insights open and matches no post | Fora do escopo — filtros de analytics, etapas 4–6. |

### `tests/Browser/PublishHeaderSettingsTest.php`

Destino planejado `apps/web/src/components/__tests__/ChannelSettings.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 27 | the all channels header links to the channels settings with a tooltip | Fora do escopo — cabeçalho da publicação, etapa 4. |
| 46 | the channel header settings cog shows a tooltip | Fora do escopo — cabeçalho da publicação, etapa 4. |
| 62 | members do not see the channels settings cog in the header | Fora do escopo — cabeçalho da publicação, etapa 4. |

### `tests/Browser/RepurposeAccountHealthTest.php`

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 14 | a repurpose whose source was deleted explains itself instead of rendering a hole | Fora do escopo — fluxos de republicação, etapas 4–6. |

### `tests/Browser/SettingsSidebarTest.php`

Destino planejado `apps/web/src/components/__tests__/ChannelNavigation.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 65 | settings pages swap the app sidebar for the settings sidebar | Não se aplica — as configurações do Plunk são uma página com abas (`/settings?tab=social`), sem troca de barra lateral. |
| 99 | members only see the settings they may use | Coberto — `SocialChannelsSettings.test.tsx`, `lets members inspect connection health without management actions`; `ChannelSettings.test.tsx`, `members cannot open the channel settings`. |
| 116 | the back link returns to the app | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |
| 127 | with the sidebar collapsed the settings nav stays as icons and the footer toggle expands it | Fora do escopo — estrutura global do TryPost, fora da área de conexão. |

### `tests/Browser/SidebarChannelReorderTest.php`

Destino `apps/web/src/components/__tests__/SidebarChannels.test.tsx` (`SidebarChannels.tsx`, `lib/channelOrder.ts`, `lib/dragPlaceholder.ts`).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 121 | the second channel can be dragged to the top twice in a row | Coberto — `SidebarChannels.test.tsx`, `the second channel can be dragged to the top twice in a row`, com a geometria da referência simulada (linhas de 36px). Manual (roteiro): o arrastar com o ponteiro real sobre a barra lateral e a rolagem em janela de 700px de altura, que o jsdom não mede. |
| 145 | a placeholder opens where the channel would land and the drop uses it | Coberto — `SidebarChannels.test.tsx`, `a placeholder opens where the channel would land, as tall as the row, and the drop uses it` e `leaving the list puts the placeholder back where the channel was, and dropping outside changes nothing`, com a geometria da referência simulada (linhas de 36px). Manual (roteiro): o arrastar com o ponteiro real sobre a barra lateral e a rolagem em janela de 700px de altura, que o jsdom não mede. |
| 193 | escape cancels a drag and restores the order | Coberto — `SidebarChannels.test.tsx`, `escape cancels a drag and restores the order`, com a geometria da referência simulada (linhas de 36px). Manual (roteiro): o arrastar com o ponteiro real sobre a barra lateral e a rolagem em janela de 700px de altura, que o jsdom não mede. |
| 221 | an expanded channel submenu does not shift the drop position | Coberto — `SidebarChannels.test.tsx`, `an expanded channel submenu does not shift the drop position`, com a geometria da referência simulada (linhas de 36px). Manual (roteiro): o arrastar com o ponteiro real sobre a barra lateral e a rolagem em janela de 700px de altura, que o jsdom não mede. |
| 257 | the list scrolls while a channel is dragged near its bottom edge | Coberto — `SidebarChannels.test.tsx`, `the list scrolls while a channel is dragged near its bottom edge` e `drag placeholder helpers`, com a geometria da referência simulada (linhas de 36px). Manual (roteiro): o arrastar com o ponteiro real sobre a barra lateral e a rolagem em janela de 700px de altura, que o jsdom não mede. |

### `tests/Browser/SidebarChannelsTest.php`

Destino `apps/web/src/components/__tests__/SidebarChannels.test.tsx` (`SidebarChannels.tsx`, `lib/channelOrder.ts`, `lib/dragPlaceholder.ts`).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 31 | admins see channels with settings and connect controls | Coberto — `SidebarChannels.test.tsx`, `admins see the channels with avatars, a count, the settings link and the connect control` (conectar abre a aba de canais com `connect=1`, coberto em `SocialChannelsSettings.test.tsx`). |
| 47 | a channel publish link leads to that channel publish page | Coberto — `SidebarChannels.test.tsx`, `a channel link leads to that channel publish page, in the view used last`. |
| 63 | members see channels without admin controls | Coberto — `SidebarChannels.test.tsx`, `members see the channels without admin controls`. |
| 77 | a lost connection is flagged on the channel | Coberto — `SidebarChannels.test.tsx`, `a lost connection is flagged with a reconnect dot for admins and a plain dot for members`. |
| 90 | a lost connection shows one dot on the avatar for members who cannot reconnect | Coberto — `SidebarChannels.test.tsx`, `a lost connection is flagged with a reconnect dot for admins and a plain dot for members` (membros veem o ponto sem ação). |
| 103 | an empty workspace offers to connect a channel | Coberto — `SidebarChannels.test.tsx`, `an empty workspace offers admins to connect a channel and tells members there is none`. |
| 141 | the channel new-post shortcut opens the composer with that channel selected | Coberto — `SidebarChannels.test.tsx`, `the channel new-post shortcut opens the composer with that channel selected`. |
| 157 | the chevron expands and collapses a channel submenu with an animated grid row | Coberto — `SidebarChannels.test.tsx`, `the chevron expands and collapses a channel submenu with Publish and settings, settings for admins only`. Desvio: sem animação de linha em grade (o submenu abre e fecha direto); o submenu traz Publicar e as configurações do canal (o Plunk não tem página de insights por canal). |
| 187 | the sidebar cannot be collapsed | Fora do escopo — navegação de publicação/composer, republicação ou controle global da sidebar. |
| 208 | an expanded channel shows its scheduled count on the Publish item | Não se aplica — a API de canais do Plunk não expõe a contagem de posts agendados por canal; a barra lateral não mostra contagem. |
| 236 | keyboard focus reveals the channels header actions | Desvio — as ações do cabeçalho (configurações e conectar) ficam sempre visíveis e focáveis; as ações de cada canal aparecem ao passar o mouse ou focar (`lg`). |
| 254 | hovering anywhere on the sidebar reveals the channels header actions | Desvio — ver linha 236. |
| 277 | the repurposes item has no beta badge | Fora do escopo — navegação de publicação/composer, republicação ou controle global da sidebar. |
| 288 | the channels search button shows its shortcut and opens the command palette | Não se aplica — o Plunk tem a paleta de comandos ⌘K global no cabeçalho da barra lateral; não há botão de busca só de canais. |
| 317 | the channels settings and connect actions show a tooltip above them | Coberto — as ações do cabeçalho têm `title` e `aria-label` (`Gerenciar canais`, `Conectar canal`), verificados em `SidebarChannels.test.tsx`, `admins see the channels with avatars, a count, the settings link and the connect control`. Desvio: dica nativa em vez do tooltip estilizado. |
| 341 | only the channel list scrolls while the main nav and the footer stay fixed | Coberto — `SidebarChannels.test.tsx`, `a long channel name is truncated and the list is the only part of the section that scrolls` (só a lista de canais rola; o menu principal e o rodapé ficam fixos). |
| 380 | the collapsed sidebar shows every channel network badge without clipping it | Não se aplica — a barra lateral do Plunk não recolhe em trilho de ícones; o selo da rede aparece sempre no avatar. |
| 419 | a long channel name stops before its post count and ends in an ellipsis | Coberto — `SidebarChannels.test.tsx`, `a long channel name is truncated and the list is the only part of the section that scrolls` (o nome termina em reticências; sem contagem de posts). |

### `tests/Feature/Services/Social/ConnectionVerifierTest.php`

Destino planejado `apps/api/src/services/social/__tests__/SocialConnectionHealth.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 23 | verifies account without refresh when token is not expired | Coberto — `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `does not refresh proactively when the token still has time and verifies without one`. |
| 41 | refreshes linkedin token before verifying when expired | Fora do escopo — rede excluída. |
| 65 | refreshing one linkedin row leaves a sibling linkedin-page row untouched | Fora do escopo — rede excluída. |
| 83 | refreshes x token before verifying when expired | Fora do escopo — rede excluída. |
| 107 | refreshes bluesky token before verifying when expired | Fora do escopo — rede excluída. |
| 133 | bluesky refresh and reauthentication accept typed sessions without requiring a confirmed email | Fora do escopo — rede excluída. |
| 164 | bluesky preserves stored tokens when a renewed session is malformed or belongs to another account | Fora do escopo — rede excluída. |
| 200 | refreshes youtube token before verifying when expired | Coberto — `SocialAccountMaintenance.test.ts`, `refreshes youtube token before verifying when expired`; renovação também de um token prestes a terminar, sem refresh token, 400/401 (concessão morta), 429/5xx e falha de rede transitórios. |
| 222 | refreshes tiktok token before verifying when expired | Coberto — `SocialAccountMaintenance.test.ts`, `refreshes tiktok token before verifying when expired`. |
| 245 | a tiktok refresh answered with a dead refresh token error expires the account, whatever the status | Coberto — `SocialAccountMaintenance.test.ts`, `a tiktok refresh answered with a dead refresh token error expires the account, whatever the status: %i`. |
| 269 | a tiktok refresh answered with a json scalar stays transient | Coberto — `SocialAccountMaintenance.test.ts`, `a tiktok refresh answered with a json scalar stays transient: %i`. |
| 286 | a tiktok refresh answered with any error but invalid_grant stays transient, whatever the status | Coberto — `SocialAccountMaintenance.test.ts`, `a tiktok refresh answered with any error but invalid_grant stays transient, whatever the status: %i`. |
| 307 | a tiktok refresh error body with non-string fields never breaks the classification | Coberto — `SocialAccountMaintenance.test.ts`, `a tiktok refresh error body with non-string fields never breaks the classification: %s`. |
| 326 | tiktok refresh answered with 200 and neither a token nor an error stays transient | Coberto — `SocialAccountMaintenance.test.ts`, `tiktok refresh answered with 200 and neither a token nor an error stays transient`. |
| 343 | refreshes pinterest token before verifying when expired | Coberto — `SocialAccountMaintenance.test.ts`, `refreshes pinterest token before verifying when expired`. |
| 366 | refreshes threads token before verifying when expired | Coberto com adaptação — `SocialAccountMaintenance.test.ts`, `refreshes threads token before verifying when expired`: token prestes a vencer é renovado e depois verificado. Um token já vencido não é renovado (a Threads não renova tokens vencidos) e o canal vai para reconexão, em `marks a hard-expired threads token for reconnection without calling Threads`. |
| 387 | throws exception when linkedin refresh fails | Fora do escopo — rede excluída. |
| 403 | throws exception when x refresh fails | Fora do escopo — rede excluída. |
| 419 | a refresh failure without a usable error_description falls back to the next message | Não se aplica — o Plunk não repassa `error_description` das redes: as falhas são códigos tipados (`InstagramAdapterError`), sem mensagem a escolher. |
| 438 | does not refresh facebook token as it uses long-lived tokens | Coberto para Facebook — `SocialAccountMaintenance.test.ts`, `does not refresh a Facebook Page token, which does not expire, even when its stored expiry is due`. Threads: renova o token longo (`SocialAccountMaintenance.test.ts`); só o token de Página do Facebook não é renovado. |
| 457 | refreshes instagram token when expired | Coberto — `SocialAccountMaintenance.test.ts`, `honors both refresh boundaries and persists only an encrypted replacement`. |
| 484 | threads refresh records a 60-day expiry when the response omits expires_in | Coberto — `SocialAccountMaintenance.test.ts`, `threads refresh records a 60-day expiry when the response omits expires_in`. |
| 502 | instagram refresh records a 60-day expiry when the response omits expires_in | Coberto — `InstagramAdapter.test.ts`, `renews using the long-lived token and defaults to 60 days without expires_in`. |
| 520 | does NOT refresh proactively when token still works (lazy refresh) | Coberto — `SocialAccountMaintenance.test.ts`, `honors both refresh boundaries and persists only an encrypted replacement`; `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `does not refresh proactively when the token still has time and verifies without one`. |
| 540 | refreshes lazily on 401 then retries verify | Coberto — `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. Desvio: o Plunk renova o Instagram por janela de tempo e marca o cartão expirado na recusa confirmada, sem renovação preguiçosa depois de um 401. |
| 565 | throws when verify returns 401 AND refresh also fails | Coberto — `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. Desvio: o Plunk renova o Instagram por janela de tempo e marca o cartão expirado na recusa confirmada, sem renovação preguiçosa depois de um 401. |
| 581 | forces refresh when token is hard-expired | Coberto — `SocialAccountMaintenance.test.ts`, `expires a token at its exact deadline without attempting a refresh or changing disconnected accounts`. Desvio: o token do Instagram já vencido não pode ser renovado, então o cartão expira sem tentar renovar. Threads: ver linha 366 — token já vencido não é renovado; `SocialAccountMaintenance.test.ts`, `marks a hard-expired threads token for reconnection without calling Threads`. |
| 603 | throws when refresh fails AND token is hard-expired | Coberto — `SocialAccountMaintenance.test.ts`, `expires a token at its exact deadline without attempting a refresh or changing disconnected accounts`. Desvio: o token do Instagram já vencido não pode ser renovado, então o cartão expira sem tentar renovar. Threads: ver linha 366 — `SocialAccountMaintenance.test.ts`, `marks a hard-expired threads token for reconnection without calling Threads`. |
| 618 | 5xx during refresh raises PlatformUnavailableException, not TokenExpiredException | Coberto — `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `threads refresh treats %s as transient, not a dead token`. Coberto para YouTube — `SocialAccountMaintenance.test.ts`, `a youtube refresh answered with %i stays transient and backs off` (429, 500 e 503). Coberto para Pinterest — `SocialAccountMaintenance.test.ts`, `a pinterest refresh answered with %i stays transient and backs off` (500 e 503). |
| 636 | connection failure during refresh raises PlatformUnavailableException | Coberto — `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. |
| 651 | does not disconnect when a concurrent refresh already rotated the token (lost-rotation race) | Coberto — `SocialAccountMaintenance.test.ts`, `excludes a second job while the first has a refresh in flight`; `SocialAccountMaintenance.test.ts`, `discards refresh results after %s`. |
| 681 | does not disconnect when the verify after a refresh 401s once but a fresh token is available | Coberto — `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. Desvio: o Plunk renova o Instagram por janela de tempo e marca o cartão expirado na recusa confirmada, sem renovação preguiçosa depois de um 401. |
| 708 | 4xx during refresh keeps raising TokenExpiredException | Coberto — `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `threads refresh treats a dead token reported under %s as genuinely expired`. |
| 723 | 429 during refresh raises PlatformUnavailableException (rate limit is transient) | Coberto — `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `threads refresh treats %s as transient, not a dead token`. Coberto para YouTube — `SocialAccountMaintenance.test.ts`, `a youtube refresh answered with %i stays transient and backs off` (429, 500 e 503). Coberto para Pinterest — `SocialAccountMaintenance.test.ts`, `a pinterest refresh answered with %i stays transient and backs off` (429). |
| 738 | bluesky 5xx during refresh raises PlatformUnavailable even when password fallback is stored | Fora do escopo — rede excluída. |
| 761 | verifies discord by checking the bot is still in the guild | Fora do escopo — rede excluída. |
| 775 | throws TokenExpiredException when the discord bot was removed from the guild | Fora do escopo — rede excluída. |
| 795 | throws TokenExpiredException when the discord bot is no longer in the guild (403) | Fora do escopo — rede excluída. |
| 812 | throws PlatformUnavailableException, not TokenExpiredException, when the shared discord bot token is rejected | Fora do escopo — rede excluída. |
| 830 | instagram refresh treats a Meta rate-limit (400 OAuthException code 4) as transient, not a dead token | Coberto — `MetaGraphError.test.ts`, `treats Graph code %s as transient`; `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. |
| 845 | threads refresh treats a Meta rate-limit (400 OAuthException code 17) as transient, not a dead token | Coberto — `SocialAccountMaintenance.test.ts`, `threads refresh treats %s as transient, not a dead token` (código 17, 5xx, 429 e corpo não JSON). |
| 860 | instagram refresh treats code 190 as a genuinely expired token | Coberto — `MetaGraphError.test.ts`, `treats Graph code %s as a confirmed rejection`; `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. |
| 875 | instagram verify treats a Meta rate-limit (OAuthException code 4) as transient, not a disconnect | Coberto — `MetaGraphError.test.ts`, `treats Graph code %s as transient`; `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. |
| 894 | threads verify treats a dead token reported under a non-190 code as genuinely expired | Coberto — `SocialAccountMaintenance.test.ts`, `threads verify answered with %s leaves the account %s` (código 100 não 190). |
| 916 | threads verify treats a 5xx as platform unavailable, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, `threads verify answered with %s leaves the account %s` (5xx). |
| 929 | facebook verify treats a dead token reported under a non-190 code as genuinely expired | Coberto — `SocialAccountMaintenance.test.ts`, código 10. |
| 948 | facebook verify treats a Meta rate-limit as transient, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, código 32. |
| 963 | facebook verify treats a Business Use Case rate-limit (Page token, code 80001) as transient, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, código 80001. |
| 981 | instagram verify treats a Business Use Case rate-limit (code 80002) as transient, not a disconnect | Coberto — `MetaGraphError.test.ts`, `treats Graph code %s as transient`. |
| 996 | facebook verify treats a 5xx as platform unavailable, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, resposta 500. |
| 1009 | facebook verify treats a non-JSON failure body as platform unavailable, not a confirmed dead token | Coberto — `keeps the connection when Meta returns an unreadable error`. |
| 1022 | instagram verify treats a dead token reported under a non-190 code as genuinely expired | Coberto — `MetaGraphError.test.ts`, `treats Graph code %s as a confirmed rejection`; `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. |
| 1040 | instagram verify treats a 5xx as platform unavailable, not a disconnect | Coberto — `MetaGraphError.test.ts`, `treats HTTP %s as transient regardless of the body`; `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. |
| 1053 | threads refresh treats a dead token reported under a non-190 code as genuinely expired | Coberto — `SocialAccountMaintenance.test.ts`, `threads refresh treats a dead token reported under %s as genuinely expired` (códigos 190 e 100). |
| 1068 | threads verify treats a non-JSON failure body as platform unavailable, not a confirmed dead token | Coberto — `SocialAccountMaintenance.test.ts`, `threads verify answered with %s leaves the account %s` (corpo não JSON). |
| 1084 | threads verify treats a failed response with a valid but unrecognized JSON shape as a confirmed rejection | Coberto — `SocialAccountMaintenance.test.ts`, `threads verify answered with %s leaves the account %s` (formato JSON não reconhecido expira o canal). |
| 1105 | threads refresh treats a non-JSON failure body as platform unavailable, not a confirmed dead token | Coberto — `SocialAccountMaintenance.test.ts`, `threads refresh treats %s as transient, not a dead token` (corpo não JSON). |
| 1118 | instagram refresh treats a non-JSON failure body as platform unavailable, not a confirmed dead token | Parcial — `InstagramAdapter.test.ts`, `treats an unparseable refresh failure as unavailable instead of a dead token`; falta testar o verificador de saúde. |
| 1131 | throws PlatformUnavailableException when the discord guild lookup fails transiently | Fora do escopo — rede excluída. |
| 1146 | linkedin verify treats a 5xx as platform unavailable, not a disconnect | Fora do escopo — rede excluída. |
| 1157 | linkedin verify throws TokenExpiredException on a bare 401 | Fora do escopo — rede excluída. |
| 1169 | linkedin page verify treats a 5xx as platform unavailable, not a disconnect | Fora do escopo — rede excluída. |
| 1180 | linkedin page verify throws TokenExpiredException on a bare 401 | Fora do escopo — rede excluída. |
| 1192 | x verify treats a 5xx as platform unavailable, not a disconnect | Fora do escopo — rede excluída. |
| 1203 | x verify throws TokenExpiredException on a bare 401 | Fora do escopo — rede excluída. |
| 1215 | x verify throws TokenExpiredException on an unsupported-authentication error type | Fora do escopo — rede excluída. |
| 1230 | youtube verify treats a 5xx as platform unavailable, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, `youtube verify treats a 5xx as platform unavailable, not a disconnect`; um 403 também mantém a conexão. |
| 1241 | youtube verify throws TokenExpiredException on a bare 401 | Coberto — `SocialAccountMaintenance.test.ts`, `youtube verify throws TokenExpiredException on a bare 401` (a conta é expirada quando a renovação também é recusada) e `a rejected token that a renewal revives connects again`. |
| 1253 | pinterest verify treats a 5xx as platform unavailable, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, `pinterest verify treats a 5xx as platform unavailable, not a disconnect`. |
| 1264 | pinterest verify throws TokenExpiredException on a bare 401 | Coberto — `SocialAccountMaintenance.test.ts`, `pinterest verify throws TokenExpiredException on a bare 401` e `a rejected token that a renewal revives connects again`. |
| 1276 | tiktok verify treats a 5xx as platform unavailable, not a disconnect | Coberto — `SocialAccountMaintenance.test.ts`, `tiktok verify treats a 5xx as platform unavailable, not a disconnect`. |
| 1287 | tiktok verify throws TokenExpiredException on a bare 401 from user/info | Coberto — `SocialAccountMaintenance.test.ts`, `tiktok verify throws TokenExpiredException on a bare 401 from user/info (%s)`. |
| 1308 | tiktok verify throws TokenExpiredException on a bare 401 with no recognized error code | Coberto — `SocialAccountMaintenance.test.ts`, `tiktok verify throws TokenExpiredException on a bare 401 from user/info (%s)` (mesmo teste, com `access_token_revoked`). |
| 1336 | bluesky verify treats a 5xx as platform unavailable, not a disconnect | Fora do escopo — rede excluída. |
| 1347 | bluesky verify throws TokenExpiredException when getProfile reports ExpiredToken | Fora do escopo — rede excluída. |
| 1362 | mastodon verify treats a 5xx as platform unavailable, not a disconnect | Fora do escopo — rede excluída. |
| 1374 | mastodon verify throws TokenExpiredException on a bare 401, with no refresh attempt (mastodon tokens do not expire) | Fora do escopo — rede excluída. |
| 1390 | mastodon verify throws TokenExpiredException on a bare 403 from verify_credentials | Fora do escopo — rede excluída. |
| 1410 | verify calls the business information api with the short location name | Fora do escopo — rede excluída (Google Business). |
| 1424 | verify throws an actionable exception when the google business location name is missing | Fora do escopo — rede excluída. |
| 1438 | verify throws platform unavailable for a google business 5xx | Fora do escopo — rede excluída. |
| 1449 | verify throws token expired for a dead google business token | Fora do escopo — rede excluída. |
| 1460 | refreshToken exchanges the refresh token for a new access token | Fora do escopo — rede excluída (Google Business); o YouTube renova com o mesmo contrato (`SocialAccountMaintenance.test.ts`, `refreshes youtube token before verifying when expired`). |
| 1478 | refreshToken keeps a usable expiry when google omits expires_in | Fora do escopo — rede excluída (Google Business); o YouTube mantém a validade quando a resposta não traz token novo (`SocialAccountMaintenance.test.ts`, `youtube refresh answered with 200 and no token stays transient`). |
| 1497 | refreshToken persists a rotated google business refresh token | Fora do escopo — rede excluída. |
| 1515 | a refresh that loses the race reuses the token the winner stored instead of replaying a used refresh token | Fora do escopo — rede excluída (Google Business); a corrida entre renovações é coberta em `SocialAccountMaintenance.test.ts`, `discards refresh results after %s`. |
| 1537 | instagram login verify remembers the professional account id of an account connected before it was stored | Não se aplica — o Plunk guarda o id profissional como `platformUserId` na conexão (`InstagramAdapter.test.ts`, `requires a professional user ID and keeps unreported permissions empty`); a verificação não precisa lembrar o id depois e não grava `meta`. |
| 1552 | instagram via facebook verify asks for no user_id, which a page token does not have | Não se aplica — o Plunk guarda o id profissional como `platformUserId` na conexão (`InstagramAdapter.test.ts`, `requires a professional user ID and keeps unreported permissions empty`); a verificação não precisa lembrar o id depois e não grava `meta`. |
| 1568 | remembering the instagram account id keeps meta saved meanwhile by a reconnect | Não se aplica — o Plunk guarda o id profissional como `platformUserId` na conexão (`InstagramAdapter.test.ts`, `requires a professional user ID and keeps unreported permissions empty`); a verificação não precisa lembrar o id depois e não grava `meta`. |
| 1583 | remembering the instagram account id works on an account with empty meta | Não se aplica — o Plunk guarda o id profissional como `platformUserId` na conexão (`InstagramAdapter.test.ts`, `requires a professional user ID and keeps unreported permissions empty`); a verificação não precisa lembrar o id depois e não grava `meta`. |
| 1596 | instagram login verify leaves meta alone when the profile has no professional account id | Não se aplica — o Plunk guarda o id profissional como `platformUserId` na conexão (`InstagramAdapter.test.ts`, `requires a professional user ID and keeps unreported permissions empty`); a verificação não precisa lembrar o id depois e não grava `meta`. |
| 1609 | instagram login verify writes nothing when the professional account id is already stored | Não se aplica — o Plunk guarda o id profissional como `platformUserId` na conexão (`InstagramAdapter.test.ts`, `requires a professional user ID and keeps unreported permissions empty`); a verificação não precisa lembrar o id depois e não grava `meta`. |

### `tests/Feature/Services/Social/ConnectionVerifierEndpointsTest.php`

Destino planejado `apps/api/src/services/social/__tests__/SocialConnectionHealth.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 55 | the daily check calls the documented endpoint of each network and nothing else | Coberto — `SocialAccountMaintenance.test.ts`, `verifies a Facebook Page token without trying Instagram token renewal`; `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `refreshes threads token before verifying when expired`. Verifica `/refresh_access_token` e `/v1.0/me` em graph.threads.net e nada mais. |

### `tests/Feature/VerifyWorkspaceConnectionsTest.php`

Destino planejado `apps/api/src/jobs/__tests__/SocialConnectionHealth.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 23 | job does nothing when workspace has no connected accounts | Não se aplica — o Plunk verifica os cartões em um job global (`social-account-maintenance`), sem job por workspace nem e-mail resumido de falhas; o resultado é o estado do cartão na lista. |
| 33 | job does not send email when all connections are valid | Não se aplica — o Plunk verifica os cartões em um job global (`social-account-maintenance`), sem job por workspace nem e-mail resumido de falhas; o resultado é o estado do cartão na lista. |
| 50 | job marks account as token expired on first failure and disconnected on second | Coberto — `SocialAccountMaintenance.test.ts`, `marks confirmed revocation during either refresh or verification as expired`. Desvio: o Plunk tem um único estado de perda de conexão (`TOKEN_EXPIRED`), sem a etapa intermediária antes de `DISCONNECTED`. |
| 79 | job sends single email with all failed accounts | Não se aplica — o Plunk verifica os cartões em um job global (`social-account-maintenance`), sem job por workspace nem e-mail resumido de falhas; o resultado é o estado do cartão na lista. |
| 105 | job only includes failed accounts in email | Não se aplica — o Plunk verifica os cartões em um job global (`social-account-maintenance`), sem job por workspace nem e-mail resumido de falhas; o resultado é o estado do cartão na lista. |
| 133 | job does NOT disconnect or email when platform is unavailable | Coberto — `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. |
| 152 | job skips already disconnected accounts | Coberto — `SocialAccountMaintenance.test.ts`, `expires a token at its exact deadline without attempting a refresh or changing disconnected accounts`. |
| 168 | daily sweep skips verifying a connected account a recent refresh already proved valid | Coberto — `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`. |
| 189 | daily sweep still verifies a connected account whose last_verified_at is stale | Coberto — `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`. |
| 207 | daily sweep still verifies a TokenExpired account despite a fresh last_verified_at | Coberto — `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`; `SocialAccountMaintenance.test.ts`, `never promotes a lost or disconnected connection back to connected, and does not call Threads for it`. |
| 227 | daily sweep records its own successful verification | Coberto — `SocialAccountMaintenance.test.ts`, `verifies unverified and day-old accounts through /me and leaves recent checks alone`. |
| 247 | an unreachable platform does not revive an account nobody verified | Coberto — `SocialAccountMaintenance.test.ts`, `preserves the state and backs off after %s`. Coberto para Threads — `SocialAccountMaintenance.test.ts`, `a network failure during verification keeps the connection`. |

### `tests/Feature/Pinterest/PinterestBoardControllerTest.php`

Destino planejado `apps/api/src/controllers/__tests__/PinterestBoards.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 27 | creates a board through the pinterest api and returns it | Coberto — `PinterestBoards.test.ts`, `creates a board through the pinterest api and returns it`. |
| 52 | validates the board name | Coberto — `PinterestBoards.test.ts`, `validates the board name: %s` (ausente, em branco, mais de 50 caracteres, não texto) e `accepts a name of exactly fifty characters`. |
| 68 | asks to reconnect when pinterest refuses the board write | Coberto — `PinterestBoards.test.ts`, `asks to reconnect when pinterest refuses the board write`. |
| 79 | asks to reconnect when the pinterest token is dead | Coberto — `PinterestBoards.test.ts`, `asks to reconnect when the pinterest token is dead`. |
| 90 | reports a pinterest rate limit and other failures | Coberto — `PinterestBoards.test.ts`, `reports a pinterest rate limit and other failures: %s` e `reports a network failure as a failed request`. |
| 105 | hides an account from another workspace | Coberto — `PinterestBoards.test.ts`, `hides an account from another workspace`. |
| 120 | rejects a social account that is not pinterest | Coberto — `PinterestBoards.test.ts`, `rejects a social account that is not pinterest`. |
| 131 | forbids a user outside the workspace from managing boards | Coberto — `PinterestBoards.test.ts`, `refuses a user outside the workspace and a guest, without calling pinterest` (404 em vez de 403, convenção do Plunk para quem não é membro). |
| 146 | a member can create boards | Coberto — `PinterestBoards.test.ts`, `a member can create and list boards`. |
| 159 | refreshes the board list with covers | Coberto — `PinterestBoards.test.ts`, `refreshes the board list with covers`; também `follows the bookmark pages with a hundred boards per page and stringifies ids`, `stops and reports truncation when pinterest repeats a bookmark` e `keeps the list five minutes and reads it again on refresh`. |
| 181 | reports a failed refresh on the boards field | Coberto — `PinterestBoards.test.ts`, `reports a failed refresh on the boards field`. |

### `tests/Feature/Api/PinterestBoardsApiTest.php`

Destino planejado `apps/api/src/controllers/__tests__/PinterestBoards.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 17 | lists pinterest boards for a connected account | Não se aplica — rota por chave de API inexistente no Plunk (canais só pela sessão do painel). Listagem coberta na versão web: `PinterestBoards.test.ts`, `refreshes the board list with covers`. |
| 46 | returns an empty boards list when pinterest has none | Coberto na versão web — `PinterestBoards.test.ts`, `returns an empty boards list when pinterest has none`. A rota por chave de API não existe no Plunk. |
| 65 | returns unauthorized when the pinterest token is expired | Coberto na versão web — `PinterestBoards.test.ts`, `maps a pinterest %s on listing to the same message as on creation` (token expirado pede reconexão) e `renews an ended token before reading, and asks to reconnect when it cannot`. A rota por chave de API não existe no Plunk. |
| 84 | returns bad gateway when pinterest is unavailable | Coberto na versão web — `PinterestBoards.test.ts`, `maps a pinterest %s on listing to the same message as on creation` (indisponível, 422 no campo `boards`). A rota por chave de API não existe no Plunk. |
| 103 | rejects boards listing for non-pinterest accounts | Coberto na versão web — `PinterestBoards.test.ts`, `rejects a social account that is not pinterest`. A rota por chave de API não existe no Plunk. |
| 117 | cannot list boards for an account from another workspace | Coberto na versão web — `PinterestBoards.test.ts`, `hides an account from another workspace`. A rota por chave de API não existe no Plunk. |
| 130 | requires authentication to list boards | Coberto na versão web — `PinterestBoards.test.ts`, `refuses a user outside the workspace and a guest, without calling pinterest` (401 sem sessão). A rota por chave de API não existe no Plunk. |

### `tests/Feature/Mcp/ListPinterestBoardsToolTest.php`

Destino planejado `apps/mcp/src/__tests__/PinterestBoards.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 21 | lists pinterest boards as id and name | Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 50 | returns an actionable error when pinterest token is expired | Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 68 | rejects non-pinterest accounts | Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 80 | cannot list boards for another workspace account | Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |
| 92 | validates account_id is required | Não se aplica — o Plunk só expõe canais pela API de sessão do painel; não há rota por chave de API nem ferramenta MCP para canais, então esta superfície não existe (a versão web está coberta em `PinterestBoards.test.ts`). |

### `tests/Unit/Services/Social/TelegramApiTest.php`

Destino planejado `apps/api/src/services/social/__tests__/TelegramApi.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 14 | builds a method endpoint from the token and host | Coberto — `TelegramApi.test.ts`, `builds a method endpoint from the token and host`. |
| 19 | builds a file download url | Coberto — `TelegramApi.test.ts`, `builds a file download url`. |
| 24 | builds the endpoint from a host configured with a trailing slash | Coberto — `TelegramApi.test.ts`, `builds the endpoint from a host configured with a trailing slash`. |
| 31 | links to the bot from the deep link host and the bot username | Coberto — `TelegramApi.test.ts`, `links to the bot from the deep link host and the bot username`. |
| 37 | has no bot link while no bot username is configured | Coberto — `TelegramApi.test.ts`, `has no bot link while no bot username is configured`. |

### `tests/Unit/Services/Social/Meta/GraphErrorTest.php`

Destino planejado `apps/api/src/services/social/__tests__/MetaGraphError.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 10 | rate-limit and transient codes are transient | Coberto  `MetaGraphError.test.ts`, classifica��o compartilhada usada pelo fluxo Instagram via Facebook. |
| 18 | Business Use Case (BUC) rate-limit codes are transient | Coberto  `MetaGraphError.test.ts`, classifica��o compartilhada usada pelo fluxo Instagram via Facebook. |
| 32 | code 190 and other confirmed rejections are not transient | Coberto  `MetaGraphError.test.ts`, classifica��o compartilhada usada pelo fluxo Instagram via Facebook. |
| 42 | a body with no error is not transient, but a null (unparseable) body is | Coberto  `MetaGraphError.test.ts`, classifica��o compartilhada usada pelo fluxo Instagram via Facebook. |
| 56 | isTransientFailure treats 5xx and 429 as transient regardless of body | Coberto  `MetaGraphError.test.ts`, classifica��o compartilhada usada pelo fluxo Instagram via Facebook. |
| 64 | isTransientFailure classifies a confirmed 4xx rejection as not transient | Coberto  `MetaGraphError.test.ts`, classifica��o compartilhada usada pelo fluxo Instagram via Facebook. |
| 69 | classifyVerifyFailure returns PlatformUnavailableException for a transient failure | Coberto no fluxo Instagram — `InstagramAdapter.test.ts`, `keeps a page token valid on transient Graph code %s`, retorna erro transitório equivalente. |
| 76 | classifyVerifyFailure returns TokenExpiredException for a confirmed rejection | Coberto para Instagram via Facebook — `InstagramAdapter.test.ts`, `treats a confirmed page verification rejection as an expired token`; Facebook: SocialAccountMaintenance.test.ts, classifies Page verification para codigos 190 e 10. |

### `tests/Unit/Actions/GeneratePostingScheduleTest.php`

Destino: `packages/shared/src/__tests__/posting-schedule.test.ts` (o cronograma fica no pacote compartilhado, usado pela API e pelo painel).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 19 | the goal decides how many times are generated | Coberto — `posting-schedule.test.ts`, `the goal decides how many times are generated`. |
| 25 | up to seven posts land on distinct days | Coberto — `posting-schedule.test.ts`, `up to seven posts land on distinct days`. |
| 31 | times follow the best windows with the random minute | Coberto — `posting-schedule.test.ts`, `times follow the best windows with the random minute`. |
| 40 | goals outside 1..28 are clamped | Coberto — `posting-schedule.test.ts`, `goals outside 1..28 are clamped`. |

### `tests/Unit/Support/PostingScheduleTest.php`

Destino: `packages/shared/src/__tests__/posting-schedule.test.ts` (o cronograma fica no pacote compartilhado, usado pela API e pelo painel).

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 7 | empty has seven enabled days without times | Coberto — `posting-schedule.test.ts`, `empty has seven enabled days without times`. |
| 16 | fromArray sorts and dedupes times and orders days | Coberto — `posting-schedule.test.ts`, `fromArray sorts and dedupes times and orders days`. |
| 26 | fromArray rejects malformed input | Coberto — `posting-schedule.test.ts`, `fromArray rejects malformed input`. |
| 35 | withTime adds sorted, ignores duplicates and enforces the daily limit | Coberto — `posting-schedule.test.ts`, `withTime adds sorted, ignores duplicates and enforces the daily limit`. |
| 48 | withoutTime, withDayEnabled, cleared and slotCount | Coberto — `posting-schedule.test.ts`, `withoutTime, withDayEnabled, cleared and slotCount`. |
| 62 | operations never mutate the original | Coberto — `posting-schedule.test.ts`, `operations never mutate the original`. |

### `tests/Unit/ChannelPermissionsTest.php`

Destino planejado `apps/api/src/services/social/__tests__/ChannelPermissions.test.ts`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 29 | a channel without the scope a feature needs is held back from it and told so | Coberto — `ChannelPermissions.test.ts`, `a channel without the scope a feature needs is held back from it and told so`. |
| 43 | a post that does not use the feature is never held back by its scope | Coberto — `ChannelPermissions.test.ts`, `a feature the operation does not use never holds it back`. |
| 50 | a channel lacking the publish scope is refused on the channel, with the network named | Coberto — `ChannelPermissions.test.ts`, `a channel lacking the publish scope is refused on the channel, with the network named`. |
| 60 | without its own copy a thread refusal names the network, and publishing comes before replies | Coberto — `ChannelPermissions.test.ts`, `publishing comes before replies, and the copy names the network`. |
| 72 | a member who cannot reconnect the channel is told who can | Coberto — `ChannelPermissions.test.ts`, `a member who cannot reconnect the channel is told who can`. |
| 77 | a requirement of several scopes is lacking when any one is, and an alternative satisfies its requirement | Coberto — `ChannelPermissions.test.ts`, `a requirement of several scopes is lacking when any one is, and an alternative satisfies its requirement`. Coberto para YouTube — `YouTubeConfig.test.ts`, `an alternative scope satisfies a feature the same as the default one`; `YouTubeConnection.test.ts`, `a YouTube grant with an alternative upload scope connects: %s`. Coberto para Pinterest — `PinterestConfig.test.ts`, `a requirement of several scopes is lacking when any one is` (insights e histórico exigem `pins:read` e `boards:read`); não há escopos alternativos no Pinterest. |
| 84 | every analytics feature a channel lacks is listed with the insights copy | Coberto — `ChannelPermissions.test.ts`, `every analytics feature a channel lacks is listed with the insights copy`. |
| 92 | unknown scopes, an unknown channel and a network that gates nothing hold nothing back | Coberto — `ChannelPermissions.test.ts`, `unknown scopes, an unknown channel and a network that gates nothing hold nothing back`. Telegram — o canal não guarda escopos (o bot administrador é a única permissão), então nada é retido; a lista de canais confere `capabilities` fixas em `lists a Telegram channel and disconnects it, then reconnects the same card`. |
| 102 | a login reporting no scopes lacks every publish scope, while a stored grant that is unknown lacks none | Coberto — `ChannelPermissions.test.ts`, `a login reporting no scopes lacks every publish scope, while a stored grant that is unknown lacks none`. |
| 110 | a channel is never told to reconnect for an optional read or a scope TryPost no longer asks for | Coberto — `ChannelPermissions.test.ts`, `a channel is never told to reconnect for an optional read or a scope Plunk no longer asks for`. Coberto para TikTok — `TikTokConfig.test.ts`, `a channel is never told to reconnect for an optional read or a scope the install no longer asks for`. Coberto para YouTube — `YouTubeConfig.test.ts`, `a channel is never told to reconnect for an optional read or a scope the install no longer asks for`. Coberto para Pinterest — `PinterestConfig.test.ts`, `a channel is never told to reconnect for a scope the install no longer asks for`. |
| 124 | a channel missing only analytics scopes is never held back from a post | Coberto — `ChannelPermissions.test.ts`, `a channel missing only analytics scopes is never held back from publishing`. |
| 128 | a publisher refuses a feature its channel lacks as a permission, before anything goes out | Fora do escopo — publicação, etapa 4 (pendente: o publicador ainda não existe; `ChannelPermissions.blockingFeature` é o ponto que ele consultará). |
| 143 | a publisher applies the standalone rule to a legacy post with no stored content type | Fora do escopo — publicação, etapa 4 (pendente: não há posts nem tipos de conteúdo). |
| 158 | every locale names the network wherever english does | Coberto — `ChannelNavigation.test.tsx`, `every locale names the network wherever english does`. |
| 172 | a post type that stands alone lists no thread replies | Fora do escopo — tipos de post e respostas encadeadas, etapa 4 (pendente). |
| 179 | publishing is always asked for, even when the env list leaves its scope out | Coberto — `ChannelPermissions.test.ts`, `publishing is always asked for, even when the env list leaves its scope out`. Coberto para TikTok — `TikTokConfig.test.ts`, `publishing stays required when the install list leaves its scope out`. Também em `TikTokConnection.test.ts`, `publishing is always asked for, even when the env list leaves its scope out`. Coberto para YouTube — `YouTubeConfig.test.ts`, `publishing stays required when the install list leaves its scope out`; `YouTubeConnection.test.ts`, `connect asks for required scopes even when the env leaves them out`. Coberto para Pinterest — `PinterestConfig.test.ts`, `publishing stays required when the install list leaves its scope out`. Também em `PinterestConnection.test.ts`, `publishing is always asked for, even when the env list leaves its scope out`. |
| 188 | a publish requirement met by any of its alternatives adds nothing to the request | Coberto — `ChannelPermissions.test.ts`, `a publish requirement met by any of its alternatives adds nothing to the request`. Coberto para YouTube — `YouTubeConfig.test.ts`, `a requirement any configured alternative meets adds nothing`. Não se aplica a Pinterest — não há escopos alternativos; a exigência de publicação é um escopo único, coberta em `PinterestConfig.test.ts`, `publishing stays required when the install list leaves its scope out`. |
| 194 | a feature whose scopes the connect does not ask for is off: no warning and nothing to reconnect for | Coberto — `ChannelPermissions.test.ts`, `a feature whose scopes the connect does not ask for is off: no warning and nothing to reconnect for`. Coberto para YouTube — `YouTubeConfig.test.ts`, `a channel is never told to reconnect for a scope the install no longer asks for`. Coberto para Pinterest — `PinterestConfig.test.ts`, `a channel is never told to reconnect for a scope the install no longer asks for`. |
| 204 | replies are off on a network whose connect does not ask for their scope | Coberto — `ChannelPermissions.test.ts`, `replies are off on a network whose connect does not ask for their scope`. |
| 217 | the facebook reel cover is on by default | Coberto — `ChannelPermissions.test.ts`, `the facebook reel cover is on by default and off when the connect does not ask for its scopes`; `FacebookConnection.test.ts`, `requests read_insights and the reel cover scopes by default, as TryPost does`. O consentimento padrão do Facebook pede `read_insights`, `pages_read_user_content` e `pages_manage_engagement` (`FACEBOOK_SCOPES` os restringe). |
| 222 | the facebook reel cover is off when the connect does not ask for its scopes | Coberto — `ChannelPermissions.test.ts`, `the facebook reel cover is off by default and on when the connect asks for its scopes`. |
| 232 | a facebook reel with a cover needs the reel cover scopes, and nothing else does | Coberto — `ChannelPermissions.test.ts`, `a facebook reel with a cover needs the reel cover scopes when they are asked for, and nothing else does`. |

### `tests/Unit/ConnectUrlTest.php`

Destino planejado `apps/web/src/components/__tests__/SocialConnectDialog.test.tsx`.

| Linha | Caso TryPost | Teste Plunk ou motivo |
| --- | --- | --- |
| 9 | the composer reconnects every network through its connect route, a linkedin page through linkedin | Coberto — `SocialChannelsSettings.test.tsx`, `passes the local ID when an admin reconnects an expired account`; `SocialChannelsSettings.test.tsx`, `retries a failed Facebook reconnect for the original channel`; `ChannelNavigation.test.tsx`, `a channel that lacks a permission a feature needs says so and offers to reconnect`. Telegram — não tem URL de conexão no TryPost; no Plunk a reconexão pelo cartão abre o passo do bot, coberta em `SocialChannelsSettings.test.tsx`, `lists a Telegram channel with its health, profile link and a reconnect that keeps the card`. |
