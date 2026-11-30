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
