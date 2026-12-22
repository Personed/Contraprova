# Cobertura de estados

Uma amostra pode revelar uma regressão. Para comprovar a correção, o Counter exige um novo ensaio com toda a matriz aprovada e a [mesma identidade do caso](../EXECUTOR.md#provar-a-correção-do-mesmo-caso).

## Escolher o plano

Em **Executor → Agendar ensaio**, informe os commits e confira o custo antes de colocar o trabalho na fila. Em **Integrações → IA e políticas → Cobertura de estados**, o titular define o padrão do projeto para agendamentos e Checks. A escolha manual só vale para o ensaio atual.

O [grupo de PRs](SELECAO.md) define quais mudanças participam. Cada subconjunto desse grupo é um estado, inclusive a base vazia. **Exaustiva** é a opção padrão. Com uma, duas ou três mudanças, o executor sempre mede os 2, 4 ou 8 estados, mesmo que o titular tenha escolhido uma amostra.

| Estratégia | Primeira rodada com cinco mudanças e teto de 32 | Limitação |
| --- | --- | --- |
| Exaustiva | Todos os 32 estados | Maior custo inicial |
| Pares | Base, cinco isoladas, grupo completo e dez pares, total de 17 | Uma divergência exclusiva de A+B+C pode passar despercebida |
| Trios | Base, cinco isoladas, grupo completo, dez trios e dez pares, total de 27 | Uma falha exclusiva de quatro mudanças pode passar despercebida |

Em **Pares** e **Trios**, escolha um teto de 8 a 32 estados por regra e uma semente inteira de 0 a 4294967295. Os padrões são 32 e 0. A seleção para ao alcançar o teto. Com quatro mudanças, **Trios** cobre os 16 estados quando o teto permite. O resultado depende dos estados medidos com confiança.

O GitHub App prioriza, em cada tamanho de grupo, combinações com o alvo A. Entre elas, compara a quantidade de PRs fixados e depois as somas de contratos, recursos, interações anteriores e arquivos compartilhados com A, nessa ordem. A semente desempata as máscaras, seguida pelo valor numérico. Nos agendamentos manuais não há sinais de PR. Para reproduzir o plano, preserve a ordem dos commits, o modo, o teto, os sinais e a semente.

Cada regra que divergir na primeira rodada ganha uma rodada adicional dentro do teto. O executor tenta estados inéditos que adicionam ou removem uma mudança de um estado divergente. A base isolada, erros e medições inconclusivas não geram expansão. Uma divergência só é mínima se todos os subconjuntos próprios passaram. Se falta medir um subconjunto e nenhum menor divergiu, o mínimo permanece pendente.

### Quando os vizinhos disputam a última vaga

O executor prioriza os grupos menores. Se o teto permite expandir, mas impede medir todo o universo, o GitHub App ordena os vizinhos de mesmo tamanho pelos mesmos sinais de risco da primeira rodada. A semente desempata. Só a ordem das máscaras vai para o executor. O servidor guarda essa ordem na reserva e a usa para validar o retorno, mesmo se o histórico mudar ou se os estados chegarem em outra ordem. Nos trabalhos manuais e nas reservas anteriores, vale o desempate por semente entre grupos de mesmo tamanho.

Por exemplo, com cinco mudanças, **Pares**, teto 18 e semente 17, a primeira rodada usa 17 estados. Se A+B divergir, concorrem A+B+C, A+B+D e A+B+E. Se C compartilhar um arquivo com A e os demais sinais empatarem, A+B+C ocupa a vaga. Somente pela semente seria escolhido A+B+D. Restam 14 estados sem medição. A amostra exige nova prova mesmo quando o trio passa.

## Estimar o custo

O titular pode chamar `POST /api/job-preview` com o mesmo projeto, base, lista `heads` e `ruleId` opcional de `POST /api/job`. A prévia não reserva trabalho nem consome cota. Os dois endpoints e `POST /api/settings` aceitam o campo opcional `coverage`.

```json
{
  "coverage": { "mode": "pairs", "limit": 18, "seed": 19 }
}
```

A resposta inclui `coverage` e `estimateId`. Envie o identificador com os mesmos dados em `POST /api/job`. Se o plano, os commits ou as regras mudarem, o servidor responde HTTP 409 antes da cobrança. O painel atualiza a estimativa e aguarda nova confirmação. Clientes sem identificador continuam podendo agendar. O servidor calcula o plano antes de cobrar uma análise.

Para cinco mudanças, duas regras e o exemplo acima, `estimate.initial` vale 34 avaliações. O teto `maximum` vale 36, frente a 64 no plano `exhaustive`. Com `CP_REPEAT=2`, são até 72 chamadas ao adaptador. `maxProbes` usa o máximo suportado de cinco repetições, ou 180 chamadas. Esses números não estimam duração. Conflitos Git e erros podem reduzir o número de chamadas. O [reuso de árvores](../v1.1/VALIDACAO.md) preserva o plano de cada regra.

## Conferir as lacunas

O executor anuncia `coverage: 1` ao pedir trabalho no protocolo 1. Na execução serial, atualize o executor antes do servidor para que anuncie também `riskExpansion: 1`. Se o plano incluir `expansionOrder`, uma versão sem esse recurso recebe `incompatible` antes de consumir uma tentativa. Em [execução distribuída](EXECUCAO-DISTRIBUIDA.md), o servidor escolhe cada estado e os executores por estado continuam compatíveis. Um executor sem suporte a amostras ainda pode receber matrizes exaustivas. O serviço confere cada resposta contra os estados iniciais e a expansão recalculada. Uma omissão, uma inclusão indevida ou uma expansão incompatível recebe HTTP 422.

O resultado por regra armazena máscaras numéricas, com base 0, A = 1, B = 2, C = 4, D = 8 e E = 16.

| Campo | Interpretação |
| --- | --- |
| `universe`, `initial`, `expanded` | Todos os estados possíveis, seleção inicial e vizinhos adicionais |
| `expansionOrder` | Ordem opcional dos estados restantes quando há disputa por vagas no GitHub. Só entram em `expanded` os vizinhos selecionados após divergências |
| `attempted`, `measured` | Estados tentados, inclusive erros, e estados com resultado confiável, inclusive divergências |
| `gaps` | Estados sem resultado confiável. A linha da matriz distingue `not_selected` de um erro de execução |
| `exhausted` | O teto foi atingido e restaram estados por tentar |
| `requiresRerun` | Ainda há lacunas. Só uma nova matriz completa e aprovada pode comprovar a correção |

**Exaustiva** descreve o plano. Se uma das oito medições for inconclusiva, o painel indica cobertura parcial de 7/8 e mostra o estado que precisa de nova prova. As [sequências de merge](../v1.4/SEQUENCIAS.md) preservam a cobertura da matriz e nunca preenchem suas lacunas.

A importação recalcula as lacunas pelas linhas mesmo se todos os estados foram tentados e descarta totais declarados no arquivo. O relatório ainda exige uma linha por estado. Use `value: null` e `error: "not_selected"` para um estado fora da amostra. O laboratório e a API rejeitam linhas com valor numérico e erro simultâneos.

Uma amostra parcial sem falha obrigatória deixa o trabalho `incomplete` e o Check em `action_required`, inclusive na política individual. Uma divergência obrigatória ou auditoria bloqueante mantém `failure`. Em **Repetir ensaio**, confira o plano exaustivo e as referências. Para obter um novo Check do GitHub, volte a **Exaustiva** na política do projeto. Alterar a política invalida os grupos acompanhados e pode consumir cota.

## Validar e reverter

Com Node 24 e as dependências instaladas, execute `node --test --test-concurrency=1 --test-name-pattern="#47" test/coverage.test.mjs test/distribution.test.mjs test/events.test.mjs`. A suíte usa commits sintéticos e um GitHub App simulado. Os casos com banco real requerem `CP_TEST_POSTGRES` apontando para um banco descartável. Em cinco mudanças, o oráculo detecta uma falha exclusiva de A+B+C. Pares deixa 15 lacunas, Trios recupera o mesmo mínimo e mede também A+B+C+D e A+B+C+E. O teste de orçamento limita a expansão de um par a um único vizinho. A comparação sistemática percorre 750 planos e 10.050 cenários, incluindo uma falha isolada em cada estado possível e matrizes sem falhas.

Para voltar à versão anterior à expansão por risco, conclua ou cancele os trabalhos com `expansionOrder` e restaure o servidor de [`7cc72b7`](https://github.com/Personed/Counter/commit/7cc72b7b2f0b30dffb189eb62ff1f569af6958ca) antes de reverter o executor. A mudança dispensa migração do banco. Confira os resultados históricos antes de repetir os ensaios.

Para desativar a amostragem, salve `{"coverage":{"mode":"exhaustive"}}`. Cancele ou conclua as amostras manuais pendentes e repita os casos que exigem prova. O histórico permanece disponível. Para remover todo o suporte a amostras dos binários, preserve uma cópia dos dados, esvazie a fila e restaure servidor e executor juntos na revisão anterior `f358267`. Essa revisão não interpreta linhas `not_selected`. Para consultar essas medições, mantenha uma cópia com a versão compatível.
