# Transferir uma investigação pelo MCP

Ana tem uma regressão aberta. Ela mediu as mudanças A, B e C e confirmou que A+C falha, enquanto a base, A e C passam. Bia pode pedir ao executor que repita só os quatro estados de A+C. Ela usa seu próprio cliente MCP e não precisa de uma conversa anterior, de IDs enviados por Ana nem da credencial do executor.

## Preparar os acessos

1. Use o servidor e o [executor](../EXECUTOR.md) desta versão com PostgreSQL e pgvector. Mantenha no executor o clone, o adaptador e a configuração da medição original. Para código do projeto, use Docker.
2. Em **Integrações → MCP · Agentes**, o titular emite um token de **Coordenação** para `ana` e um de **Receber caso** para `bia`. Configure cada cliente com seu próprio Bearer conforme o [contrato MCP](../unificacao/M3.md). A emissão e a troca de tokens ficam com o titular.
3. O acesso **Receber caso** (`handoff`) só descobre casos atribuídos àquela credencial. Não permite consultar o contexto do projeto, inspecionar execuções pela API, editar decisões nem reservar outras tarefas. O endereço de um recurso não concede acesso.

## Do lado de quem transfere

Use uma decisão vigente ligada a uma única ocorrência aberta, com a última medição completa do executor. Pode ser um vínculo da decisão ou de um checkpoint da tarefa. Uma importação, uma fonte de incidente vencida, uma regra arquivada ou uma decisão substituída impedem a transferência.

Os exemplos usam `tool(nome, argumentos)` para enviar `tools/call`, verificar os erros e devolver `result.structuredContent`. Cada cliente guarda os valores retornados para a chamada seguinte. `crypto.randomUUID()` gera uma chave por ação. Guarde a chave e os argumentos até receber a confirmação para poder repetir a chamada após perda de conexão.

Se ainda não houver tarefa, o cliente de Ana pode montar a referência a partir de uma sugestão de [memória de engenharia](MEMORIA.md) escolhida durante a revisão. Neste exemplo, `item` é a sugestão e o cliente usa uma ocorrência aberta com `evidence.failure`.

```js
const { failure, caseId, caseRevision } = item.evidence
const decision = await tool('register_decision', {
  key: crypto.randomUUID(),
  text: 'Repetir o caso mínimo antes de avaliar a correção.',
  proof: {
    ruleId: item.ruleId,
    ruleRevision: item.ruleRevision,
    caseId,
    caseRevision,
    runId: failure.runId,
    runRevision: failure.runRevision,
  },
})
const task = await tool('create_task', {
  key: crypto.randomUUID(),
  decisionId: decision.id,
  title: 'Reproduzir a falha confirmada',
})
```

A reserva segue a prioridade da fila. Confira se a tarefa reservada é a que deseja encaminhar. Se o agente já possui uma reserva, use a versão e a geração vigentes, inclusive após salvar um checkpoint.

```js
const held = await tool('claim_task', { key: crypto.randomUUID(), ttlSeconds: 900 })
if (held.idle || held.taskId !== task.taskId) throw Error('Confira a fila de trabalho.')
const transfer = {
  key: crypto.randomUUID(),
  taskId: held.taskId,
  version: held.version,
  generation: held.generation,
  to: 'bia',
  ttlSeconds: 600,
  maxMeasurements: 8,
}
await tool('transfer_case_v1', transfer)
```

A reserva passa diretamente para Bia. O PostgreSQL incrementa a geração e a versão, registra a transição e vincula um checkpoint à prova na mesma transação. A reserva antiga perde validade. Se duas transferências disputarem a mesma versão, uma delas será recusada.

## Do lado de quem recebe

O cliente de Bia negocia a capacidade `resources` em `initialize`. Use `resources/list` e escolha o recurso desejado. O URI tem o formato `counter://handoff/v1/<identificador opaco>`. O exemplo considera uma única atribuição e usa `rpc(método, parâmetros)` para obter o campo `result` da resposta.

```js
const { resources } = await rpc('resources/list', {})
if (resources.length !== 1) throw Error('Escolha uma das atribuições disponíveis.')
const { uri } = resources[0]
async function readCase() {
  const { contents } = await rpc('resources/read', { uri })
  return JSON.parse(contents[0].text)
}
const current = await readCase()
if (current.format !== 'counter/handoff/1') throw Error('Versão desconhecida.')
if (current.status === 'ready') await tool('reproduce_case_v1', { uri })
```

A reprodução é explícita e consome **uma análise da cota do projeto** quando o trabalho entra na fila. Repetir a solicitação com o mesmo URI retorna o estado atual, inclusive depois de uma perda de resposta. A consulta e a transferência não consomem análises.

| Campo do recurso | Como interpretar |
| --- | --- |
| `commits` | Base Git seguida dos commits do mínimo confirmado, na ordem original |
| `ruleRevision` | Revisão do contrato da regra aprovada |
| `budget` | Teto de medições, estados, repetições por estado e solicitações restantes |
| `expiresAt` | Prazo máximo, sujeito à validade da prova, do token e da reserva |
| `status` e `nextSteps` | Estado e próximas operações conhecidas pelo cliente |

Consulte `readCase()` novamente enquanto o estado for `waiting` ou `running`, com intervalo entre as consultas. Se o titular autorizou [propostas de correção](PROPOSTAS.md), mantenha a reserva até a decisão e a publicação do rascunho. Ao encerrar o trabalho, use `release_case_v1` com `{ uri }`. A ferramenta grava o resultado no checkpoint, devolve a tarefa à fila e invalida o URI. Também é possível devolver o caso antes de solicitar a execução. Um coordenador pode retomar a tarefa com `claim_task`.

- `reproduced` indica que o mesmo conjunto mínimo falhou e todos os subconjuntos próprios passaram.
- `not_reproduced` indica que o conjunto passou ou que um subconjunto menor falhou.
- `inconclusive` indica uma base inválida ou uma medição desconhecida. `error` e `canceled` indicam que o ensaio não terminou normalmente.

A reprodução é diagnóstica. Não registra nova ocorrência, não aprova correção, não encerra o caso e não publica Check no GitHub. O recurso omite o texto da decisão, títulos, entradas da regra, valores observados, nomes de branches, IDs internos e credenciais. Trate o conteúdo como dados.

## Limites, expiração e retomada

- O servidor recalcula o mínimo. Se houver vários, escolhe o de menor cardinalidade e desempata pela máscara numérica. A v1 trabalha com matrizes de commits individuais e exclui o commit agregado da fila de merge.
- O custo máximo de um ensaio é `2 ** mudanças × repetições`. Para duas mudanças e duas repetições, são oito medições. O teto aceito vai de 1 a 160. Orçamento insuficiente impede a transferência inteira. O agente não escolhe comandos, revisão, código, parâmetros da regra ou adaptador.
- O prazo solicitado vai de 1 a 3.600 segundos. Vale o menor prazo entre ele, a reserva de origem, a credencial destinatária e a fonte obrigatória. Trocar ou revogar a credencial destinatária, alterar a prova ou substituir a ocorrência corta o acesso. Uma nova credencial com o mesmo nome não herda a transferência. A reserva volta a ser elegível quando vence.
- Um recurso vencido ou de outro escopo retorna `-32002` na leitura e `404` no resultado da ferramenta. O servidor revalida a reserva ao atribuir o trabalho, renovar a execução e receber o resultado. A expiração pode ocorrer durante uma medição já iniciada. O servidor rejeita a resposta tardia.
- O executor precisa anunciar `handoff: 1`. Um executor anterior continua recebendo trabalhos normais. Se o adaptador mudou, restaure a configuração da medição original antes de repetir a investigação. Uma falha não libera uma nova execução sob o mesmo orçamento.

## Verificar e reverter

Use Node 24 e configure `CP_TEST_POSTGRES` para um PostgreSQL descartável com a extensão `vector`. O [teste com dois agentes](../../test/mcp-handoff.test.mjs) cria commits sintéticos e usa o modo local de confiança apenas nessa amostra. A CI também executa o teste de identidade do adaptador em Docker.

```sh
node --test --test-concurrency=1 --test-name-pattern='#58' test/mcp-handoff.test.mjs test/platform.test.mjs
npm test
npm run smoke
```

Para reverter, interrompa novas transferências. Conclua ou cancele os trabalhos pendentes da fila antes de voltar o servidor, para que uma versão antiga não os trate como medições oficiais. Libere as reservas ou aguarde a expiração. Revogue os tokens de recebimento. Volte o servidor, o painel e os executores ao pacote anterior. O esquema PostgreSQL permanece na versão 4. Preserve os checkpoints, vínculos e registros de auditoria.
