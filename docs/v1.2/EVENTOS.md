# Comparar eventos e estados

A [#41](https://github.com/Personed/Counter/issues/41) adiciona o perfil `events` ao [contrato de medição v2](CONTRATOS.md). Cada linha da matriz descreve uma captura observada pelo adaptador naquela combinação de branches. As ordens de ativação continuam sendo simulações da matriz.

## Exemplo reproduzível

Em **Regras → Nova regra**, selecione **Eventos e transições · v2**. Use dados sintéticos. O campo de referência recebe o objeto `expected` abaixo. Pela API, acrescente o identificador do projeto ao corpo de `POST /api/rule`.

```json
{
  "name": "Confirmar pedido",
  "unit": "ms",
  "input": { "delay": 51 },
  "contract": { "version": 2, "type": "events" },
  "expected": {
    "clock": "relative-ms",
    "ids": "alias",
    "order": "partial",
    "steps": [
      { "name": "start", "id": "order", "from": "idle", "to": "open" },
      { "name": "audit" },
      { "name": "retry", "id": "order", "min": 0, "max": 1, "after": [{ "event": "start" }] },
      { "name": "done", "id": "order", "from": "open", "to": "closed", "after": [{ "event": "start", "withinMs": 50 }] },
      { "name": "cancel", "max": 0 }
    ]
  }
}
```

O titular revisa a política antes de aprovar. Uma mudança na ordem, no prazo, nos vínculos ou nas transições altera `ruleRevision`. Os dois modos de consulta do MCP do projeto expõem a política aprovada e sua revisão.

O adaptador lê a entrada v2 habitual. O exemplo abaixo produz um relógio sintético, sem espera nem chamadas externas. Para uma medição de projeto, capture os eventos emitidos pelo código sob teste e defina `complete` somente quando a janela de observação terminar.

```js
import { readFileSync } from 'node:fs'

const { version, ruleRevision, input } = JSON.parse(readFileSync(0, 'utf8'))
const id = 'pedido-sintetico'
const events = [
  { name: 'start', id, at: 1000, from: 'idle', to: 'open' },
  { name: 'audit', at: 1000 },
  { name: 'retry', id, at: 1020 },
  { name: 'done', id, at: 1000 + input.delay, from: 'open', to: 'closed' },
]
console.log(JSON.stringify({ version, ruleRevision, value: { complete: true, events } }))
```

Com a entrada acima, a revisão mostra **51 ms para um limite de 50 ms**. A sequência mínima contém as posições 1 e 4, com `start` em +0 ms e `done` em +51 ms. O identificador aparece como `#1`. Uma retentativa aos 20 ms não renova o prazo. Se todas as branches executarem este adaptador sintético, a própria base falhará. Uma regressão requer base válida.

## Política aprovada

| Campo | Comportamento |
| --- | --- |
| `clock` | `relative-ms` exige `at` inteiro seguro, não negativo e não decrescente. O primeiro instante vira zero. A posição na captura desempata instantes iguais. |
| `ids` | `alias` conserva relações de igualdade. O mesmo símbolo `id` exige o mesmo identificador observado. Símbolos distintos exigem identificadores distintos. Etapas sem símbolo ignoram IDs. |
| `order` | `strict` exige a ordem da lista, agrupando repetições. Em `partial` só as dependências declaradas impõem precedência. |
| `name` | Nome exclusivo de uma etapa. Um evento desconhecido diverge e aparece como `?`. |
| `min` e `max` | Por padrão, a etapa ocorre uma vez. Use `min: 0` para torná-la opcional, `max: 0` para proibir e um limite maior para aceitar repetições. |
| `after` | Cada elemento aponta para uma etapa obrigatória anterior. Todas as ocorrências dessa etapa devem preceder a dependente. Uma referência futura, ambígua ou cíclica invalida a política. |
| `withinMs` | Prazo inclusivo, inteiro seguro e não negativo, contado da primeira ocorrência do predecessor até cada ocorrência dependente. Zero exige o mesmo instante e preserva a ordem. |
| `from` e `to` | A transição exige ambos os estados e um símbolo `id`. Ela ocorre uma vez. Transições do mesmo símbolo devem estar ordenadas e encadear o estado de chegada com o de partida. Modele retentativas sem mudança de estado em uma etapa separada. |

A ordem da lista deve respeitar as dependências. A captura é uma lista observada em um único relógio. O comparador não reordena eventos para fazê-los passar. Em repetições válidas de ordem parcial, admite intercalar etapas independentes conservando a sequência de instantes, os vínculos e os instantes dos eventos sujeitos a prazo. Divergências só são reproduzíveis com a mesma sequência normalizada. Uma diferença entre repetições resulta em `unstable`.

## Revisão e dados

- A captura completa sem evento obrigatório diverge. `complete` ausente ou diferente de `true`, falta de relógio, identificador exigido ou estado obrigatório tornam a medição inconclusiva. Nenhuma dessas situações aprova a prova. A API rejeita a importação de um valor incompleto. Um executor registra uma linha nula com erro tipado.
- A revisão mostra o primeiro desvio de cada combinação, o esperado, o observado e as posições originais a partir de 1. Uma transição incorreta precisa de um evento. Ordem, identidade e prazo usam um par. Excesso de ocorrências usa o limite mais uma. A ausência é indicada pela contagem ao fechar a captura.
- O executor remove campos livres antes de transmitir o relatório. A API repete a projeção antes de gravá-lo. O painel e o laboratório também removem campos extras da captura importada. Apenas nomes e estados do vocabulário aprovado, apelidos locais e tempo relativo entram na sequência. Use rótulos e entradas sintéticas, pois a regra e sua descrição são visíveis no projeto.
- Os nomes de eventos, símbolos e estados têm até 32 caracteres ASCII, começam por letra e aceitam letras, dígitos, ponto, hífen e sublinhado. O ID observado é um inteiro seguro ou texto não vazio de até 128 caracteres. A numeração de apelidos segue a ordem das etapas declaradas e a primeira ocorrência em cada uma.
- Há até 16 etapas, ao menos uma obrigatória, 24 eventos por captura, 2.048 bytes por política e 1.024 bytes por captura normalizada. A saída completa do adaptador continua limitada a 4.096 bytes. Exceder o limite produz erro e impede a aprovação. O perfil não estima desvio entre relógios de máquinas diferentes nem infere eventos perdidos.

## Verificação e reversão

Com Node 24 e Git, reproduza os testes da issue. A CI também executa o adaptador isolado em Docker.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-name-pattern='#41' test/events.test.mjs test/platform.test.mjs
npm test
```

Atualize primeiro o executor e o adaptador. A reserva anuncia `contracts: [2]` e `profiles: ["events"]`. Um executor v2 sem esse perfil mantém o trabalho na fila sem consumir uma tentativa.

Para interromper o uso, pause novos agendamentos, conclua ou cancele os trabalhos afetados e arquive as regras de eventos. Se necessário, aprove novas regras com um formato anterior após revisão. Preserve o leitor compatível para consultar o histórico. Não há migração de banco. Antes de restaurar uma versão sem suporte, ensaie a restauração em ambiente isolado e preserve as evidências posteriores.
