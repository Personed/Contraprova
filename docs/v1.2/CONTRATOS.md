# Contratos de medição · v2

A [#40](https://github.com/Personed/Counter/issues/40) introduz o formato opcional `counter/2`. A escolha é por regra. O mesmo projeto pode manter medições antigas e novas.

## Criar a regra

Para partir de um teste existente, use [Regras → Analisar testes](DESCOBERTA.md). Confira a origem e ajuste a proposta ao seu adaptador antes de submetê-la à aprovação do titular.

Em **Regras → Nova regra**, escolha o formato, informe a entrada, o valor esperado e a unidade. Revise os caminhos antes de aprovar. Na API, envie os mesmos dados em `POST /api/rule` com o identificador do projeto. Exemplo sintético de comparação parcial em milissegundos.

```json
{
  "project": "ID_DO_PROJETO",
  "name": "Agrupamento",
  "unit": "ms",
  "input": { "duracoes": [4, 6] },
  "expected": { "total": 10, "valido": true },
  "contract": {
    "version": 2,
    "type": "json",
    "paths": [
      { "path": "/total", "tolerance": 0.1 },
      { "path": "/valido" }
    ]
  }
}
```

| Formato | Referência e resultado | Comparação |
| --- | --- | --- |
| Sem `contract` | Inteiro original | Igualdade exata. O adaptador recebe o objeto original e imprime o inteiro |
| `integer` | Inteiro seguro em JavaScript | Igualdade exata |
| `boolean` | `true` ou `false` | Igualdade exata. Zero e texto são inválidos |
| `json` | Objeto ou lista | Igualdade estrutural completa por padrão. Com `paths`, todos os caminhos declarados devem passar |
| [`events`](EVENTOS.md) | Política de etapas e captura completa | Eventos, transições, ordem, ocorrências e prazos em milissegundos |
| [`performance`](DESEMPENHO-E-VISUAL.md) | Orçamento por ambiente e séries em ms | Percentis, aquecimento, amostragem e dispersão |
| [`visual`](DESEMPENHO-E-VISUAL.md) | Referência RGB444 e região observada | Máscaras, tolerância por canal e capturas estáveis |

No perfil `json`, os caminhos começam com `/` e usam índices decimais a partir de zero. Use `~1` para uma barra e `~0` para um til. A leitura aceita somente propriedades próprias. Um valor ausente ou nulo na raiz ou no caminho escolhido deixa a medição inconclusiva. No modo completo, valores nulos dentro de um objeto são dados comparáveis.

A tolerância é absoluta, inclusiva, não negativa e exclusiva de caminhos numéricos. No exemplo, 10,1 passa e 10,11 diverge. O cálculo alinha as casas decimais da representação de cada número após a leitura em JavaScript. Precisão além de `Number` pode se perder na leitura. Use inteiros em escala fixa quando essa precisão for necessária.

Os limites são de 140 caracteres no nome, 24 na unidade, 5.000 bytes no objeto de entrada, 4.096 bytes no contrato, até 16 caminhos distintos de 128 bytes cada e 1.024 bytes por valor JSON canônico. A profundidade máxima é 16 com a raiz em zero. O módulo aceita números finitos de módulo até 9.007.199.254.740.991. Os tamanhos usam UTF-8. Cada relatório aceito pela API ocupa até 50.000 bytes e contém as 2 a 32 linhas da matriz.

## Identidade e executor

O servidor atribui `ruleRevision` ao criar a regra v2. Calcula SHA-256 sobre o JSON canônico de `["counter/2", name, input, unit, expected, contract]`. A serialização ordena recursivamente as chaves por unidades UTF-16, preserva a ordem das listas e usa `JSON.stringify` para primitivos e nomes. A descrição e a aprovação ficam fora da revisão. O identificador da regra ainda é exigido. Qualquer mudança de parâmetros requer uma nova versão.

A reserva usa `{"protocol":1,"contracts":[2]}`. O executor anuncia em `profiles` os perfis que suporta. O lote exige suporte a cada perfil de eventos, desempenho ou comparação visual que utiliza. Um executor antigo que encontre um lote v2 recebe `incompatible` sem consumir uma tentativa. Atualize o executor antes de ativar regras novas para manter a fila em movimento.

O executor confere a revisão e entrega ao adaptador somente `version`, `ruleRevision` e `input`. A saída deve ser um objeto JSON de até 4.096 bytes com a mesma versão e revisão e exatamente um entre `value` e `error`. Exemplo mínimo para a entrada acima.

```js
import { readFileSync } from 'node:fs'
const { version, ruleRevision, input } = JSON.parse(readFileSync(0, 'utf8'))
const total = input.duracoes.reduce((a, b) => a + b, 0)
const value = { total, valido: input.duracoes.every(Number.isFinite) }
console.log(JSON.stringify({ version, ruleRevision, value }))
```

Para sinalizar erro de domínio, imprima por exemplo `{version, ruleRevision, error: 'missing_value'}` serializado e encerre com sucesso. Evite incluir segredos, dados pessoais ou logs. O adaptador pode devolver `probe`, `timeout`, `missing_value`, `invalid_output` ou `output_limit`. Falha do processo resulta em `probe` ou erro específico do sistema. Saída truncada que impede ler o JSON resulta em `invalid_output`.

O executor também reconhece `unsupported_version`, `contract_mismatch`, `merge` e `unstable`. Cada erro produz uma linha com `value: null` e o código em `error`. No perfil `json`, as repetições exigem igualdade do resultado completo após canonicalização, inclusive em campos ignorados ou sob tolerância. A tolerância vale apenas na comparação com a referência.

## Revisão, API e MCP

O relatório v2 preserva `contract`, `ruleRevision`, `expected`, `unit`, `rule`, `branches` e `rows`, além de commits e repetições quando disponíveis. Cada linha contém a máscara e o valor medido ou o erro. A revisão mostra os parâmetros que valeram na execução. O laboratório pode analisar uma cópia local, sem autoridade para resolver um caso.

Na importação, associe o `ruleId` aprovado. A API recusa relatório malformado com HTTP 422 e vínculo ausente ou incompatível com HTTP 409. Ela recalcula o veredito e confere a revisão tanto na reserva quanto na regra salva. Uma prova incompleta, incompatível ou sem regra elegível mantém o caso aberto. As restrições de origem, anterioridade e cobertura continuam valendo.

`consultar_projeto` e `get_project_context` retornam a mesma revisão. Ao vincular uma prova pelo Brain, confira também o projeto, o ID da regra e a revisão da execução. O cálculo numérico global, a CLI escalar e a geração de regras por IA continuam no formato original. Para evitar exportação acidental de objetos, `resumo.mjs` recusa relatórios v2.

## Validação e reversão

Com Node 24 e Git, use os testes sintéticos. A CI repete a suíte com PostgreSQL 17 e pgvector e roda o lote misto em Docker.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-name-pattern='#40' test/contracts.test.mjs test/platform.test.mjs
npm test
```

A leitura de `contraprova/1` e `counter/1` conserva os valores e o cálculo histórico da identidade, inclusive a ordem original das chaves. Não há migração de tabelas. Para reverter a adoção, pause novas execuções, termine ou cancele os trabalhos v2, arquive as regras v2 e aprove versões escalares revisadas quando aplicável. Mantenha o leitor v2 para consultar o histórico. Antes de voltar a binários antigos, ensaie a restauração de uma cópia anterior em ambiente isolado e preserve as provas posteriores em separado. Binários antigos não interpretam o histórico v2.
