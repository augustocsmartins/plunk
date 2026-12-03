# Orquestração

Início: 28/11/2026 23:25

## Regras do usuário
- O agente principal só orquestra. Subagentes Sonnet ou Haiku; nunca Opus nem Fable.
- 30 min de trabalho, 30 min de pausa. Sessão reinicia dom. 03:40; semana, qua. 18:00. Não esgotar a sessão.
- Primeiro documentar; depois começar o trabalho.
- Sem commit nem push (não foram pedidos). Nada instalado no macOS sem perguntar. Sem processar mídia no servidor.

## Economia
- 1 subagente por vez (2 em paralelo estouraram a cota em 28/11). Nenhum novo nos últimos 8 min do ciclo.
- Subagentes devolvem resumo curto; o detalhe vai para arquivo.
- Se aparecer aviso de limite, parar e registrar aqui.

## Fila
1. [x] Inventário: publicadores das 7 redes -> specs/inventario/publicadores.md
2. [x] Inventário: conexões OAuth e canais -> specs/inventario/conexoes.md
3. [x] Inventário: métricas -> specs/inventario/metricas.md
4. [x] Inventário: editor e telas -> specs/inventario/editor-e-telas.md
5. [x] Inventário: API, MCP, webhooks, notificações -> specs/inventario/api-mcp.md
6. [x] Plano da etapa 1 (renomear para Workspace; convite por link) -> plans/2026-11-28-etapa-1.md
7. [x] Branch local etapa-1 e implementação, com testes em Docker (sem Node no host; o Docker já estourou memória no yarn: limitar concorrência)

## Diário
- 23:30 conexões concluído (conexoes.md). Métricas lançado.
- 23:32 publicadores concluído (publicadores.md; algumas citações de config são aproximadas). Editor e telas lançado.
- 23:40 métricas concluído (metricas.md). API/MCP lançado.
- 23:40-23:55 a cota de 5h estourou (API/MCP parou por limite; editor e telas parou porque o computador dormiu). Erro de ritmo: 5 pesquisas grandes em 15 min.
- 29/11 05:27 retomado. Nova regra: 1 subagente por vez, escopo limitado.
- 29/11 06:24 o Mac voltou a dormir apesar do caffeinate -i; editor e telas falhou de novo sem gravar arquivo. Pausado até o usuário garantir o Mac acordado. Para retomar: item 4 (agente ab04b8bbe22dc039d, ou um novo com escopo menor que grave o arquivo aos poucos), depois 5 (agente a61e092819cd61d9d), 6 e 7.
- 29/11 09:39 usuário pediu para continuar. Editor e telas: agente novo, escopo menor, gravando aos poucos.
- 09:43 editor e telas concluído, versão resumida (faltam: salvar/conectar no compositor, usePostComposition.ts, seletor de templates). API/MCP relançado.
- 09:47 API/MCP concluído (api-mcp.md). Plano da etapa 1 lançado.
- 09:52 plano da etapa 1 pronto; branch etapa-1 criada. Lançado: ambiente de teste e linha de base.
- 10:01 linha de base: 95 arquivos, 1864 testes passando, tsc sem erros (shared, api, mcp, web).
- 10:39 ciclo 4: lançada a renomeação (A.1 a A.3).
- 10:45 A.1 a A.3 feitos (1863/1864; a falha corrigida, suíte ainda não repetida). Lançado A.4/A.5.
- 10:52 Parte A concluída: 95 arquivos / 1864 testes, tsc 0 erros, migrate diff sem diferença; lint não rodado. Lançado: convite por link, backend (B.1 a B.4).
- 11:01 backend do convite pronto: 99 arquivos / 1909 testes, tsc e migrate diff limpos.
- 29/11 11:41 usuário: Codex é agente normal. Lançada revisão de segurança do convite pelo Codex (cópia sem .env).
- 29/11 11:43 ciclo 5. Revisão do Codex bloqueada pelo filtro de cibersegurança da OpenAI. Agora: Sonnet revisa a segurança; Codex implementa B.5/B.6 em cópia.
- 11:55 Codex entregou B.5/B.6 (patch aplicado). Revisão de segurança: 1 alta, 2 médias, 3 baixas (etapa-1-revisao-convite.md). Lançada correção e verificação.
- 29/11 12:13 etapa 1 completa: 104 arquivos / 1941 testes (conferido pelo orquestrador). Pendente: teste no navegador, lint, commit (pedir ao usuário). Próximo: etapa 2.
- 29/11 12:34 usuário: testar em https://forge-2.versaware.com.br (porta 3001) e continuar com Codex. Sem commit (não pedido); retrato em .git/retratos/etapa-1.patch. Ciclo 6: Sonnet sobe a etapa 1; Codex planeja a etapa 2.
- 29/11 12:44 etapa 1 publicada em forge-2 (porta 3001). Plano da etapa 2 pelo Codex. Rodada 1: Codex faz tarefas 1, 3 e 4; Sonnet faz a 2 e corrige o domínio do cookie.
- 12:50 Rodada 1 Sonnet ok: tarefa 2 e cookie; 105 arquivos / 1954 testes. Falta o Codex (1, 3, 4).
- 12:55 Codex: tarefas 1, 3, 4 aplicadas; Sonnet verificando.
- 13:05 Rodada 1 completa e verificada: 109 arquivos / 1980 testes. Próximo: tarefas 5, 6, 7, 9 e 8.
- 13:05 pausa. Na pausa, Codex faz as tarefas 6 e 9 (cópia codex-r2).
- 13:10 usuário suspendeu os intervalos. Mantido: 1 subagente Claude por vez + Codex. Lançada tarefa 7 (webhooks).
- 13:17 tarefa 7 ok: 111 arquivos / 2007 testes (tsc a reconfirmar). Lançada tarefa 5 (OAuth); Codex ainda em 6 e 9.
- 13:34 tarefa 5 ok (1 falha de desempenho; uma execução teve ~16 falhas não identificadas). Codex 6 e 9 aplicadas. Lançada tarefa 8 + verificação.
- 15:47 tarefa 8 ok: 117 arquivos / 2069 testes x3; perf instável com 4 workers. Retrato etapa-1-e-2.patch. Lançada publicação da etapa 2.
- 15:58 etapa 2 publicada em forge-2 (Instagram desligado até as credenciais).
- 15:58 Codex: plano da etapa 3.
- 16:03 plano da etapa 3 (Codex) salvo; versões só para workflows Instagram. Rodada A: Codex 1 e 3, Sonnet 2.
- 16:27 etapa 3 tarefa 2 ok (118/2079); Codex 1 e 3 aplicadas. Rodada B: Sonnet verifica A e faz 5; Codex faz 4 e 10.
- 16:44 tarefa 5 ok (120/2140; testes escritos depois do código). Codex 4 e 10 aplicadas, exceto SocialAccountService.ts (conflito; trecho em scratchpad/codex-r3b-SocialAccountService.patch).
- 16:44 Rodada C: Codex 6 e 12; Sonnet junta conflito, verifica B e faz 7.
- 17:03 tarefa 7 ok (124/2216); Codex 6 e 12 aplicadas. Rodada D: Sonnet verifica C e faz 8; Codex faz 9 e 11.
- 29/11 17:22 usuário: 75% da cota semanal do Claude. Prioridade: Codex faz implementação, testes e correções (pode usar Docker via /private/tmp/claude-501/codex-run.sh, ambiente codexc-*). Claude só orquestra e confere no fim.
- 17:24 tarefa 8 ok (129/2317). Codex (codex-main): aplicar rodada D, tarefas 13-15, testes no Docker.
- 17:25 usuário: não criar Docker à toa. codex-run.sh agora usa etapa1-pg/etapa1-redis/volumes etapa1_*; codexc-* removidos.
- 29/11 18:13 Codex tinha recriado codexc-* com script próprio; parado, limpo e relançado com proibição de criar Docker (continua da cópia codex-main, 40 arquivos já alterados).
- 29/11 18:31 cota do Codex esgotada até 21:03. Retomada agendada para 21:05 (cópia codex-main, trabalho parcial).
- 29/11 21:06 Codex relançado após a cota.
- 29/11 22:36 etapa 3 aplicada e conferida: 2341/2342 (perf passa sozinho), tsc 0 nos 4. Backup antes-etapa3, imagem plunk-rollback-etapa2. Publicando.
- 29/11 22:44 etapa 3 publicada em forge-2: site 200, health ok, 4 migrações novas aplicadas, 1 usuário.
- 29/11 22:54 usuário: paridade máxima com o TryPost. Codex: tela de canais + diálogo de conexão com Instagram Login e via Facebook (InstagramFacebook).
- 29/11 próxima tarefa do Codex (após a paridade do Instagram): portar do TryPost a área de canais completa das 7 redes (grade, configurações, conectar/reconectar/desconectar, saúde, fluxos por rede), sem publicação. Testes do TryPost como roteiro: tests/Feature/Social, Feature/Channels, Feature/SocialAccount, Unit/Socialite, Unit/Social/Meta, Browser (canais), Feature/Parity (canais). Cada caso do TryPost mapeado a um teste do Plunk ou justificado. Sem chaves: respostas simuladas.
- 29/11 23:02 usuário: voltam os ciclos 30 min de trabalho / 30 min de pausa; Codex faz a maior parte, Claude revisa.
- 29/11 23:22 paridade Instagram (Codex) revisada: 134/2345, tsc 0; commit 5d559d1. Publicando.
- 29/11 23:30 paridade publicada em forge-2 (site 200, 6 processos sem reinício). Pausa até ~00:02; próximo ciclo: Codex porta a área de canais das 7 redes.
- 30/11 00:02 ciclo: Codex inicia área de canais das 7 redes (cópia codex-canais), limitado a 25 min por ciclo; retoma nos ciclos seguintes.
- 30/11 00:07 Codex escreveu o plano dos canais (1482 linhas, ~1100 casos de teste do TryPost mapeados) e bateu a cota até 02:06. Retomada agendada para 02:10.
- 30/11 00:14 usuário: ao retomar, se o Codex continuar esgotando, usar um modelo menor que o gpt-6.2-sol, bom e confiável (escolher na retomada, não agora).
- 30/11 02:10 retomada do Codex com -m gpt-6.1-terra (esforço high), conforme instrução de usar modelo menor que o Sol. Sessão de até 25 min.
- 30/11 02:38 4 rodadas Terra: ainda no Instagram (testes traduzidos; falhas de paridade achadas: paginação Meta, retenção de páginas, renovação de token). Nenhuma rede nova. Próximo ciclo: tarefa por rede, mais estreita. Pausa até ~03:08.
- 30/11 03:08 ciclo: Codex (Terra, rodadas por 25 min) só nas 3 falhas do caminho via Facebook e na rede Facebook.
- 30/11 03:32 ciclo improdutivo: Codex procurava ../trypost dentro do container e eu passei caminhos errados. Corrigidos a tarefa (caminhos reais, ler a referência pelo host) e o laço (para após 3 rodadas curtas). Pausa até ~04:03.
- 30/11 04:02 ciclo: Codex (Terra) retoma caminho via Facebook + rede Facebook, 25 min.
- 30/11 04:27 7 rodadas: via Facebook corrigiu ciclo de paginação e deduplicação de páginas; token de página não renova (ok). Faltam permissões/completude; Facebook não começou. Pausa até ~04:58.
- 30/11 04:57 ciclo: Codex (Terra) continua via Facebook + rede Facebook, 25 min.
- 30/11 05:18 5 rodadas: via Facebook corrigiu paginação sem data e IDs opacos. Cota do Codex esgotou de novo (volta 07:08). Retomada agendada para 07:10.
- 30/11 07:10 ciclo: Codex (Terra) retoma via Facebook + rede Facebook, 25 min.
- 30/11 07:33 6 rodadas: via Facebook corrigiu índice de portfólios e páginas que compartilham Instagram (135 testes). Facebook ainda não começou: adicionado critério de término do passo 1. Pausa até ~08:03.
- 30/11 08:03 ciclo: Codex (Terra) com critério de término do passo 1, depois Facebook, 25 min.
- 30/11 08:28 7 rodadas: via Facebook traduziu completude da busca (66 testes) e achou falha na reconexão de conta legada (callback filtra pelo ID antigo). Facebook não começou. Pausa até ~08:58.
- 30/11 08:52 usuário: perfil social independente; associação opcional ao contato quando a pessoa mandar e-mail por DM. Nenhuma chave será criada agora: seguir sem chaves. Codex segue com Terra (ou Luna).
- 30/11 08:58 commit fbd4cd3: unwrapContext no WorkflowExecutionService (pedido do usuário). Ciclo: Codex (Terra) via Facebook + rede Facebook, 25 min.
- 30/11 09:24 via Facebook concluído (228 testes). Facebook: testes de autorização/guardas/callback traduzidos e falhando (rotas ainda não existem, TDD). Pausa até ~09:54.
- 30/11 09:54 ciclo: Codex (Terra) implementa a rede Facebook, 25 min.
- 30/11 10:19 Facebook: mais testes traduzidos (29 falhando, sem rotas). Instrução nova: implementar agora. Pausa até ~10:49.
- 30/11 10:49 ciclo: Codex (Terra) implementa Facebook, 25 min.
- 30/11 11:01 Facebook implementado (autorização, seleção, reconexão, listagem, desconexão, saúde, UI; 52+21+15 testes). Falta: casos restantes e conexão automática de uma única página. Cota Codex até 12:09; retomada 12:10.
- 30/11 12:27 ciclo: Codex (Terra) fecha Facebook, 25 min.
- 30/11 13:07 Facebook: 50 testes; faltam casos restantes. Retrato durável do trabalho do Codex em .git/retratos/codex-canais-*.patch. Pausa até ~13:37.
- 30/11 13:38 SES: chaves copiadas para .env.local; usuário IAM precisa da política (usuário vai aplicar). Ciclo: Codex (Terra) fecha Facebook, 25 min.
- 30/11 14:03 PR #2 aberto. Facebook: 62 testes de conexão + 16 de UI; faltam casos restantes. Retrato salvo. Pausa até ~14:33.
- 30/11 14:33 ciclo: Codex fecha Facebook com critério de término e suíte completa, 25 min.
- 30/11 15:03 1 rodada longa (cortada no limite); Facebook ainda não fechado (41 arquivos, retrato salvo). Pausa até ~15:28.
- 30/11 15:50 ciclo: Codex continua fechando Facebook, 25 min.
- 30/11 15:50 Codex atingiu o limite semanal: só volta em 02/12 21:16. Claude (semana) volta em 02/12 18:00. Trabalho parado. Retrato final do Codex, tarefas e scripts copiados para .git/retratos/ (o scratchpad pode ser apagado). Retomar: recriar cópia a partir de etapa-1 + aplicar o último codex-canais-*.patch.
- 30/11 18:57 usuário liberou o limite do Claude. Retrato do Codex aplicado no repositório (sem commit). Ciclo: Sonnet fecha o Facebook.
- 30/11 19:08 Facebook fechado (144 arquivos / 2648 testes, tsc 0, migrate 0). Commit cbad413 enviado ao PR #2. Lançado Threads (Sonnet).
- 30/11 19:38 Threads fechado (146/2787, tsc 0). Commit enviado ao PR #2.
- 30/11 19:57 ciclo: Sonnet porta TikTok.
- 30/11 20:18 TikTok fechado (148/2949, tsc 0). Pendente transversal: aviso de permissões faltantes por canal. Commit enviado ao PR #2.
- 30/11 20:57 ciclo: Sonnet porta YouTube.
- 30/11 21:19 YouTube fechado (150/3094, tsc 0). Desvios: credenciais próprias YOUTUBE_* (TryPost usa o app Google), sem google_user_id. Commit enviado ao PR #2.
- 30/11 21:57 ciclo: Sonnet porta Pinterest.
- 30/11 22:18 Pinterest fechado (153/3287, tsc 0). Pendente etapa 6: quadros via API/MCP. Commit enviado ao PR #2.
- 30/11 22:58 ciclo: Sonnet porta Telegram.
- 30/11 23:20 Telegram fechado (155 arquivos, 0 falhas; tsc 0). As 7 redes conectam. Falta a linha Transversal. Commit enviado ao PR #2.
- 30/11 23:58 ciclo: Sonnet faz a linha Transversal da área de canais.
- 01/12 00:40 Transversal fechado (165/3526, tsc 0). Área de canais completa (232 linhas resolvidas). Desvios a avisar: sem barra lateral de canais/arrastar, desconexão sem digitar palavra, lista sem paginação, Facebook sem read_insights/escopos de capa por padrão, fuso inicial UTC.
- 01/12 00:45 área de canais publicada em forge-2.
- 01/12 00:58 sem resposta sobre as 4 diferenças; ciclo: Sonnet escreve o plano da etapa 4 (paridade com TryPost, testes do TryPost como roteiro).
- 01/12 09:00 decisão: R2 no lugar do S3; processamento de mídia via Cloudflare Images/Media Transformations (+ Worker para fundo do Story). Registrado no plano da etapa 4 (§11).
- 01/12 09:09 decisões da etapa 4 fechadas (D1 agora; D7 WaveSpeed; resto como recomendado). Registradas no plano §11.
- 01/12 09:35 bloco A da etapa 4 (A1-A3) feito: 175/3705, tsc 0, migrate 0. Falta A4 (biblioteca de mídia), limite de taxa no upload, guarda de URL pública no agendamento. Desvio a revisar: Media com cascade (TryPost usa restrict).
- 01/12 10:10 ciclo: Sonnet termina o bloco A (A4, limite de taxa, guarda de URL, Media restrict).
- 01/12 10:32 bloco A fechado (180/3765, tsc 0, migrate 0). Próximo: bloco B (posts, fila, Instagram).
- 01/12 11:10 ciclo: Sonnet inicia bloco B (posts, fila, reflow de fuso, desconexão, Instagram).
- 01/12 11:54 B1-B2 feitos (190/3947, tsc 0). Falta B3, B4, B5. Commit enviado ao PR #2.
- 01/12 12:18 ciclo: Sonnet faz B4 (publicação no Instagram).
- 01/12 13:13 B4 feito (198/4204, tsc 0). Pendências: Worker do Story, B4b (próximo Reel), e-mails de resultado e nova tentativa manual. Conferir: recuperação de travados em 30 min (inventário dizia >1 h).
- 01/12 13:31 TryPost: travado = 1 h (RecoverStuckPosts.php:36); Plunk usa 30 min, corrigir. Ciclo: Sonnet faz B3, B5 e o ajuste.
- 01/12 14:09 B3/B5 feitos (203/4327, tsc 0). Travado já era 1 h (30 min é o intervalo da varredura). Bloco B concluído exceto B4b e redirecionamentos de navegação.
- 01/12 14:31 ciclo: Sonnet faz o bloco C (IA com WaveSpeed).
- 01/12 14:54 bloco C feito (206/4432, tsc 0). C4 adiado (D9: IA em e-mail/automações/caixa depois). Validar formato de visão e modelos com chave real.
- 01/12 15:31 ciclo: Sonnet faz D1 (navegação Publicar) e E1 (etiquetas e assinaturas).
- 01/12 16:13 D1/E1 feitos (213/4532). Teste do convite saiu de pages/ (quebrava o build). Publicando etapa 4 (parcial) no forge-2.
- 01/12 16:41 ciclo: Sonnet faz D2 (mídia no navegador/Cloudflare) e começa D3 (editor).
- 01/12 17:26 D2/D3 feitos (224/4711, tsc 0, build web ok). Pendente: API aceitar image/heic (Cloudflare converte). D3 com 54 linhas adiadas para D4-D8.
- 01/12 17:42 ciclo: Sonnet faz HEIC na API, D4 (opções e prévia do Instagram) e D5 (bandeja e editor de mídia).
- 01/12 18:32 HEIC, D4, D5 feitos (239/4904, tsc 0, build web ok). Pendente: arrastar recorte (roteiro manual), rotas de prévia de link, bloco F, parâmetro 'vincular Facebook' nas configurações.
- 01/12 18:42 ciclo: Sonnet faz D6 (painéis do editor) e D7 (calendário).
- 01/12 19:51 D6/D7 feitos (249/5099, tsc 0, build web ok). Falta D8, D9, D10, bloco F, G.
- 01/12 19:51 ciclo: Sonnet faz D8 (página Publicar e quadro de posts).
- 01/12 20:30 usuário não via nada: menu Criar/Publicar/Novo post estava escondido sem chaves do Instagram (falha de paridade) e o forge-2 estava na versão 16:20. Menu liberado em DashboardLayout; publicar após o D8.
- 01/12 20:46 publicado no forge-2 a partir de cópia limpa (~/.plunk-forge/build-tree, up-tree.sh) com HEAD 6272fb6 + menu liberado. Rollback: plunk-rollback-1620.
- 01/12 20:51 D8 feito (263/5276, tsc 0, build web ok). Falta D9, D10, F, G. Publicar D8 no forge-2.
- 01/12 20:53 D8 publicado no forge-2 (10046ce). Rollback: plunk-rollback-2046.
- 01/12 21:24 PR #3 aberto (etapa-1). Trabalho segue na branch etapa-4-ideias. Ciclo: Sonnet faz D9 e D10.
- 01/12 23:07 usuário: fazer paginação + janela de conexão em 2 colunas, permissões de métricas do Facebook, palavra 'desconectar' (TryPost lang/pt-BR/channels.php:171) e barra lateral de canais com arrastar (AppSidebar.vue). Fila: depois do D9/D10.
- 01/12 23:11 paralelismo: cópia /Users/augustoc/Desenvolvimento/versaware/plunk-canais (branch etapa-4-canais), testes via /private/tmp/claude-501/run2.sh (banco plunk_etapa1b, volume etapa1b_nm_root, Redis deslocado 8; test/setup.ts aceita TEST_REDIS_DB_OFFSET). Lançado agente de paridade dos canais.
- 01/12 23:36 D9/D10 feitos em etapa-4-ideias (270/5482, tsc 0, build web ok, migrate 0).
- 02/12 23:47 paridade dos canais feita em etapa-4-canais (5307/5308, perf passa sozinho; tsc 0; build ok). Desvios: sem contagem de agendados por canal, sem busca só de canais, paginação no cliente. Juntar com etapa-4-ideias quando o bloco F terminar.
- 02/12 00:32 B4b, e-mails de resultado e nova tentativa feitos em etapa-4-canais (273/5444). Desvios: e-mails em inglês e sem novas tentativas; 3 de 5 preferências visíveis.
- 02/12 01:47 merge canais+ideias, correção do composer (7a2a4a9), suíte 5852 verde; publicado no forge-2. Rollback: plunk-rollback-d8.
- 02/12 02:17 ciclo: Sonnet escreve o plano da etapa 5 (publicação nas outras 6 redes).
- 02/12 06:45 usuário aceitou as recomendações da etapa 5 (D5 endurecida). Lançados: agente 1 (base A1-A5, plunk) e agente 2 (Worker do Story, plunk-canais branch etapa-5-story).
- 02/12 09:20 base da etapa 5 + Worker do Story juntos (6017/6018; perf passa sozinho; tsc 0; build web ok). Lançados: Facebook (plunk) e Threads (plunk-canais, etapa-5-threads).
- 02/12 09:47 etapa1-pg caiu por memória (duas suítes completas ao mesmo tempo; Docker 7,7 GB) e ficou em recuperação. clever_wing (suíte do Threads) segue rodando; encerramento negado ao subagente, aguardando autorização do usuário. Lição: nunca duas suítes completas em paralelo; paralelismo só em código, suíte uma por vez.
- 02/12 11:12 Facebook+Threads juntos (6388+teste corrigido). Trava de suíte: /private/tmp/claude-501/suite.sh. Lançados: TikTok (plunk) e YouTube (plunk-canais, etapa-5-youtube).
- 02/12 12:56 YouTube feito em etapa-5-youtube (336/6602, tsc 0, build ok). Juntar quando o TikTok terminar.
- 02/12 13:25 TikTok commitado (341/6642). Suíte do Pinterest pega a trava agora.
- 02/12 14:37 etapa 5: as 6 redes juntas (b39b1dc), 355/6989, tsc 0, build ok. Publicando.
- 02/12 14:42 etapa 5 publicada no forge-2. Rollback: plunk-rollback-etapa4.
- 02/12 16:47 CI verde (14da5a7); PR #3 mergeado.
- 02/12 19:18 PR #4 mergeado pelo usuário. D9: nada a migrar. Branch etapa-6 criada da next. Lançado bloco A da etapa 6.
- 02/12 19:23 D10 revisada pelo usuário: manter 'Análises' e acrescentar aba 'Redes sociais'. Agente avisado.
- 02/12 23:48 respostas do usuário registradas (§12). Bloco D: 2 falhas em 7467; agente corrige e aplica o fuso da instalação.
- 03/12 11:09 bloco D commitado (perf falha sob carga, passa sozinho); publicando etapa 6 (A-D).
- 03/12 11:16 etapa 6 (A-D) publicada no forge-2. Rollback: plunk-rollback-etapa5.
- 03/12 12:24 decisões: importação sem baixar mídia; manter sk_/pk_ e ak_. Agente do bloco G avisado.
