# Etapa 3 — integração das tarefas 4 e 10

## Publicação de workflows Instagram

Importe `createInstagramTrackedLinks` de `apps/api/src/services/social/InstagramTrackedLinkService.ts` na tarefa 5.

```ts
createInstagramTrackedLinks(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    workflowId: string;
    workflowVersionId: string;
    socialAccountId: string;
    links: readonly InstagramWorkflowLink[];
  },
): Promise<TrackedLink[]>
```

Chame uma vez no fluxo de publicação de um workflow `INSTAGRAM`, na mesma transação e após criar a nova versão. Passe `links` no formato `{url, label}`, na ordem em que devem aparecer no snapshot. O retorno mantém a ordem de entrada e traz o `id`, o `slug` e a `position` de cada link. Associe os links a cada passo pelos resultados das posições correspondentes. Uma URL inválida aborta a publicação quando o erro se propaga pela transação.

Para retomar a versão da execução, `listInstagramTrackedLinks(db, {workspaceId, workflowId, workflowVersionId, socialAccountId})` retorna os links por posição e ID. `buildInstagramTrackedUrl(slug, recipientId?)` gera a URL pública a partir de `API_URI`, incluindo, se houver destinatário, um token assinado vinculado ao slug. `renderInstagramMessageWithTracking({message, username, primaryLink, recipientId})` personaliza o texto e substitui o marcador `{link}` ou a URL do link primário.

## Titularidade

```ts
getInstagramAutomationOwner(
  tx: Prisma.TransactionClient,
  scope: {
    platformUserId: string;
    workspaceId: string;
    socialAccountId: string;
    ownerEpoch?: number;
    occurredAt?: Date;
  },
  purpose: 'match' | 'resume' | 'inbox' | 'send',
): Promise<{channel: InstagramAutomationChannel; account: SocialAccount} | null>
```

Use uma transação com isolamento Read Committed. O guard mantém um lock pela identidade profissional até o commit. Entregas e polling usam `match` com o horário de origem e gravam a época retornada. Em `SHADOW`, registre as correspondências sem iniciar a execução. Retomadas e reservas passam a época capturada na própria transação que grava a decisão. A caixa usa `inbox` antes da consulta à Meta. O retorno exige vínculo, token utilizável e modo compatível.

Para envio, grave `RESERVED` e `reservedAt` dentro da transação protegida por `send`. O worker deve respeitar o prazo absoluto `reservedAt + INSTAGRAM_REQUEST_TIMEOUT_MS`, inclusive o tempo transcorrido antes da chamada. Use apenas o tempo restante como timeout do adaptador. Ao concluir, persista o resultado com uma atualização condicional a `RESERVED`, sem exigir titularidade, para permitir a conclusão durante a drenagem. Uma reserva em aberto após o prazo se torna `UNCERTAIN`. Uma ativação posterior consegue concluir uma drenagem que foi interrompida.

## Rotas

- `PUT /workspaces/:workspaceId/social-channels/:accountId/automation` em `SocialChannels` recebe `{mode: 'OFF' | 'SHADOW' | 'ACTIVE'}` e retorna o DTO da conta. O DTO da listagem também inclui `automation`. `available` indica se o modo selecionado está operacional e `draining` sinaliza a desativação em curso.
- `GET /r/:slug` em `TrackedLinks` é público. Deve ser incluído no registro de controllers na tarefa 15. Retorna 302 para o destino persistido ou 404 para slug desconhecido.
