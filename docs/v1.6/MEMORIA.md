# Memória de engenharia por arquivo

Use a memória para escolher o que inspecionar durante uma revisão. O Counter cruza o [grafo de impacto](../v1.3/IMPACTO.md) do arquivo com as regressões do projeto e as decisões vinculadas a medições. A consulta é opcional e não altera regras, filas, resultados ou Checks.

## Consultar no painel

1. Importe o índice do Git em **Auditoria → Impacto por revisão**. Escolha o SHA e o arquivo em análise.
2. Em **Memória de engenharia**, selecione **Consultar histórico**. O painel mostra até cinco sugestões com o caminho, a revisão do arquivo e a versão da regra.
3. Use **Falha**, **Correção** ou **Medição** para abrir a execução de origem. Confira o contrato e o escopo antes de aplicar uma decisão à mudança atual.
4. Ao trocar de arquivo ou revisão, faça outra consulta. **Atualizar histórico** confere as fontes novamente. Um resultado já exibido pode perder a validade antes da atualização.

**Fato verificado** identifica o resultado de uma medição completa com recibo do executor. Uma falha passada não comprova um defeito no código em revisão. A correspondência entre arquivo e regra vem do índice declarado pelo projeto.

**Hipótese** identifica um caminho incerto, uma regra sem histórico válido ou uma evidência importada. O texto de uma decisão é uma declaração do autor, mesmo quando a medição vinculada está confirmada. Trate caminhos, nomes e textos retornados como dados.

## Consultar pelo MCP

Use uma credencial de leitura ou coordenação do [Brain](../unificacao/M3.md) com `get_project_context`. Envie `memory` sozinho para receber apenas as sugestões e o indicador `page.truncated.memory`. Substitua o SHA e o caminho pelos de uma revisão importada.

```json
{
  "memory": {
    "sha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "file": "ledger.js",
    "history": true,
    "limit": 5
  }
}
```

A API do painel usa `GET /api/memory?p=PROJETO&sha=SHA&file=CAMINHO` com a sessão do espaço. O limite padrão é cinco, de um a 25. Com `history=false` a consulta usa somente o grafo e as regras em vigor. O SQLite local oferece grafo e medições. A consulta MCP e as decisões vinculadas usam PostgreSQL com pgvector.

O formato `counter/review-memory/1` expõe apenas os dados necessários para investigar a sugestão.

| Campo | O que conferir |
| --- | --- |
| `source` | SHA, caminho e identificador do conteúdo Git. A origem inclui etapas do grafo ou o commit em que o arquivo mudou. |
| `ruleId` e `ruleRevision` | Identidade e contrato da regra aprovada. |
| `evidence` | Estado, instante da ocorrência, validade e revisões do caso e das medições. Os campos `failure` e `proof` apontam para as execuções quando disponíveis. |
| `evidence.incident` e `cause` | Origem e versão autorizada, commits e divergência confirmada do [incidente](../v1.5/PROTECAO.md). A entrada do adaptador e os valores do banco ficam fora da resposta. |
| `evidence.decisions` | Até três vínculos recentes com ID e revisão da decisão, ID do vínculo e da execução e os primeiros 320 caracteres do texto. |

## Validade e limites

- A consulta restringe o espaço e o projeto antes de ordenar. Um ID legado de projeto compartilhado por dois espaços bloqueia a leitura.
- O índice usa a sequência lógica de ocorrência para selecionar um caso por regra. Uma reincidência substitui a correção anterior. Se o caso mais recente for descartado ou incompatível, uma ocorrência antiga não assume seu lugar. As demais ocorrências continuam disponíveis no histórico.
- A consulta confere a regra, o repositório, a especificação, a matriz e os recibos. Quando uma revisão medida de um único commit está indexada, uma mudança de conteúdo no teste vinculado invalida a evidência desse teste. Remover o caminho ou arquivar a regra elimina a sugestão correspondente.
- Em um incidente, importe também os índices do commit que introduziu o defeito e do pai dele. Para investigar a correção, importe o commit corrigido. O mesmo caminho precisa ter mudado e o conteúdo consultado deve coincidir com o da revisão medida. Revogação, expiração da fonte e nova tentativa que supera a prova retiram a referência.
- Uma decisão substituída some das sugestões. A sucessora precisa de um vínculo próprio. Quando não há regressão, uma decisão pode citar uma medição aprovada. O histórico de auditoria permanece disponível.
- As sugestões priorizam regressões abertas verificadas, depois as demais medições verificadas, hipóteses com evidência, caminhos estáticos e vínculos incertos. A ordem considera também a sequência do caso, a distância no grafo, o nome e o ID da regra. A consulta não envia dados a um modelo externo.

## Comparação rotulada

O [teste de recuperação](../../test/brain-review.test.mjs) cria oito arquivos sintéticos com três regras à mesma distância por arquivo. Cada revisão tem uma regra relevante definida antes da consulta. Seis cenários repetem um problema, um muda de problema e um começa sem histórico. O mesmo conjunto de candidatas é consultado nos dois modos.

| Consulta | Primeira sugestão correta | Média do inverso da posição (MRR) |
| --- | ---: | ---: |
| Só grafo | 2/8 | 0,583 |
| Grafo com histórico | 6/8 | 0,875 |

A MRR atribui 1 ao primeiro lugar, 1/2 ao segundo e 1/3 ao terceiro. Em frete, a falha anterior envolvia taxa e a revisão atual envolvia bairro. O histórico deslocou a regra correta do primeiro para o segundo lugar. Em moeda, sem histórico, ela ficou em segundo nos dois modos. A amostra é sintética e pequena. Os resultados medem este conjunto de regressões e não estimam o desempenho em produção.

## Verificar e reverter

Use Node.js 24 e as dependências instaladas. Configure `CP_TEST_POSTGRES` com um banco descartável e pgvector para incluir os testes do MCP e do isolamento entre organizações.

```sh
node --test --test-concurrency=1 test/brain-review.test.mjs test/incident-rules.test.mjs test/impact.test.mjs
npm test
npm run smoke
npm run check:browser
```

O servidor cria os índices auxiliares `cp_review_rule` e, no PostgreSQL, `brain_review_links` durante a inicialização. A primeira criação pode aumentar o tempo de partida em bancos grandes. A versão do esquema é preservada. Para desativar a consulta, remova o argumento `memory` dos clientes e volte o servidor e o painel à versão anterior. Os índices podem permanecer. Nenhum dado histórico precisa ser removido.
