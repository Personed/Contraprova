# Proteger um incidente reproduzido

Uma simulação isolada identifica uma hipótese de falha. Para comprovar a correção no projeto, o Counter exige que a mesma regra aprovada reproduza o defeito no commit original e passe no commit corrigido. O titular confere o resultado antes de encerrar o caso.

## Do incidente à correção

1. Prepare uma [reprodução de migrações](REPRODUCAO.md) ou [simulação de entregas](ENTREGAS.md). Use uma versão atualizada do servidor e do executor. Para gerar o caso, as duas repetições precisam confirmar a mesma divergência.
2. Em **Executor**, selecione **Proteger incidente** na reprodução com falha. Confira o SHA completo da revisão defeituosa. Se o [incidente](INCIDENTES.md) tiver um deploy indexado, o SHA fica fixo. Caso contrário, identifique o commit no clone do executor e informe seu SHA. Confirme a retenção do caso mínimo.
3. Em **Execuções → Regressões**, abra **Revisar regra**. Confira a entrada, o resultado esperado e a implementação do adaptador. Somente o titular pode aprovar. A regra usa o contrato JSON do Counter e, quando aprovada, também participa dos ensaios comuns do projeto.
4. Volte à regressão e selecione **Comparar revisões**. Informe o SHA completo de um descendente da revisão defeituosa. A comparação custa uma análise. Acompanhe em **Executor**. Um reenvio do mesmo pedido de agendamento reutiliza o trabalho.
5. Em **Execuções → Regressões**, consulte **Ver medição**. Se a divergência original foi reproduzida e a correção passou, use **Confirmar correção**. Confira os dois SHAs e selecione **Encerrar com prova**. A API verifica as duas fontes, a regra, o projeto, a reserva concluída e as medições novamente na transação de encerramento.

**Tempo até a reprodução** mede do instante observado do incidente até o fim da reprodução confirmada que originou a versão do caso. O valor mínimo exibido é zero para evitar durações negativas por diferença entre relógios. **Fontes e retenção** identifica o incidente, a versão da fonte, o trabalho e a regra.

## O que o adaptador precisa medir

Configure o [executor](../EXECUTOR.md) com `CP_MODE=docker`, `CP_REPEAT` entre 2 e 5 e o adaptador do projeto em `CP_ADAPTER`. A reprodução inicial usa também `CP_REPLAY=1` e o PostgreSQL descartável. Os dois commits precisam estar disponíveis no clone. A comparação usa uma única reserva, a imagem Docker fixada pelo ID local e árvores Git temporárias com os dois commits exatos. A máquina de execução e o adaptador precisam ser confiáveis.

O adaptador recebe pelo stdin um objeto com `version` igual a 2, `ruleRevision` e `input`. Ao reconhecer `input.format` igual a `counter/incident/1`, execute o comportamento da árvore montada em `/workspace`. Devolva no stdout um único JSON com a mesma versão, a revisão recebida e o campo `value`. Se faltar suporte ao cenário, use `error` igual a `probe` no lugar de `value`. O executor só aceita repetições estáveis.

### Entregas

Quando `input.kind` vale `deliveries`, a entrada contém a semente e os passos da sequência reduzida. Eles já estão na ordem confirmada. Preserve o tempo virtual, a entrega, a cópia, a tentativa, o serviço, o recurso, a versão e as barreiras. Use a leitura de cada consumidor quando o código do projeto depender dela. Uma confirmação perdida ocorre após a escrita. Um serviço indisponível falha antes da leitura.

Informe em `value.writes` uma entrada por ação `write`, na mesma ordem. A tabela usa o exemplo da barreira com duas leituras antes da escrita.

| Revisão | Valor medido | Interpretação |
| --- | --- | --- |
| Defeituosa | `{"writes":["applied","applied"]}` | Duas cópias do mesmo evento gravaram. |
| Correção inválida | `{"writes":["applied","applied"]}` | A duplicação continua e o caso fica aberto. |
| Correção válida | `{"writes":["applied","ignored"]}` | Apenas uma gravação surtiu efeito. |

A referência exige uma aplicação por operação e versões crescentes nos webhooks. O servidor recalcula o caso reduzido e confere as duas execuções do simulador. A redução preserva a primeira divergência por remoções individuais, conforme os [limites do redutor](ENTREGAS.md#interpretar-a-evidência).

### Migrações

Quando `input.kind` vale `migration`, a entrada identifica uma tabela e uma linha por meio de `table`, `columns` e `initial`. O servidor confere a consulta, as contagens de mudanças e a restauração de cada etapa. Seleciona a primeira linha divergente e remove uma operação de cada vez enquanto a projeção ainda produz o mesmo valor, ausência de coluna ou estado de retorno. Os passos seguem a forma `[número, direção, operação, coluna, argumento opcional]`.

- Para uma consulta, execute até a migração `through` e compare a coluna `column` com `reference`. Mesmo uma lista de passos vazia pode demonstrar uma coluna ausente. Retorne `{"probe":"match"}`, `{"probe":"mismatch"}` ou `{"probe":"missing_column"}`.
- Para uma reversão, a linha é o estado anterior à migração `restore`. Execute a ida e a volta dessa versão. Retorne `{"restored":true}` ou `{"restored":false}` conforme a restauração dos dados, do esquema e da ordem das colunas.

Os símbolos `v1`, `v2` e seguintes substituem os números da fonte. Mapeie símbolos iguais para o mesmo valor sintético e símbolos diferentes para valores distintos. Preserve `null` e use um instante fixo para `clock`. Essa redução cobre as operações por linha da reprodução com estado. A simbolização preserva igualdade e pode perder relações numéricas, como faixas de preço. Se a revisão original deixar de reproduzir o defeito, o resultado fica inconclusivo.

## Quando o caso continua aberto

| Evidência | Ação |
| --- | --- |
| A revisão defeituosa passou ou exibiu outro defeito | Confira o SHA, a entrada e o adaptador. Uma correção verde isolada é insuficiente. |
| A correção divergiu | Corrija o código e compare novamente com o mesmo commit defeituoso. |
| Houve erro, instabilidade, lacuna ou perda de acesso à fonte | Corrija a origem do problema e repita a medição. A nova comparação substitui a candidata anterior. |
| A regra foi arquivada ou o projeto mudou de especificação ou repositório | Revise o escopo e promova uma nova reprodução. |

Relatórios importados, ensaios comuns e a resolução genérica de regressões não encerram este caso. Na medição vinculada, a falha na base é necessária. O Counter mantém o resultado normal da matriz no histórico e mostra a decisão específica do par em **Regressões**.

## Retenção, reabertura e reversão

- O incidente expira sete dias após a observação. A fonte cifrada expira em até 24 horas ou com o incidente, o que vier primeiro. O descarte cancela comparações pendentes. Mesmo após uma comparação bem-sucedida, o encerramento exige as duas fontes ativas.
- Com autorização do titular, permanecem no projeto a regra, os aliases, tempos, versões, identificadores, efeitos e provas. O caso não contém as linhas originais, o conteúdo de entrada do provedor ou uma cópia do plano cifrado. Use dados sintéticos ou anonimizados desde a entrada. As regras aprovadas ficam disponíveis para os leitores autorizados.
- Se a fonte vencer enquanto o incidente estiver ativo, autorize e reproduza uma nova versão. Promover novamente o mesmo cenário confirmado para o mesmo incidente, projeto e commit atualiza a fonte e reabre o caso quando necessário. A decisão anterior permanece no histórico. É preciso uma nova prova. Reenviar a mesma promoção ou apresentar uma execução iniciada antes da última decisão não reabre o caso. Após a expiração do incidente, uma nova ocorrência terá seu próprio vínculo.
- Para reverter, suspenda as promoções, cancele comparações pendentes e arquive as regras geradas antes de voltar o servidor e os executores à versão anterior. Preserve os históricos. A versão anterior desconhece a validação específica destes casos. Mantenha os casos de incidente sem alterações até restaurar a versão compatível. Não há migração de esquema persistente.

## Verificação

Use Node.js 24 e as dependências instaladas. Configure `CP_TEST_POSTGRES` com um banco descartável com pgvector para incluir o teste de integração. O teste Docker usa o ZIP do commit atual, `pgvector/pgvector:pg17` e `node:24-alpine` disponíveis localmente. O [exemplo com Git](../../test/platform.test.mjs) cria três commits em um repositório temporário e executa a implementação de cada revisão. Os [testes do ciclo completo](../../test/incident-cases.test.mjs) também cobrem recusa, expiração e reabertura.

```sh
node --test --test-concurrency=1 --test-name-pattern='#56' test/incident-cases.test.mjs test/platform.test.mjs
CP_TEST_DOCKER=1 node --test --test-name-pattern='Execução local · #56' test/platform.test.mjs
npm test
npm run smoke
```
