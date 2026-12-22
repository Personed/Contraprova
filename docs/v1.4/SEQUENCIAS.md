# Simular e executar ordens de merge

A matriz integra cada conjunto de mudanças em uma ordem fixa. A simulação consulta essa tabela em cada etapa, supondo que o conjunto ativo determine o resultado. Para conferir uma ordem no Git, acrescente `--order` à CLI. O Counter mede a base e o resultado de cada merge sucessivo, chamado de prefixo.

## Reproduzir a falha mascarada por D

Na raiz do Counter, com Node.js 24 e Git, use nomes de saída livres. Os dados deste exemplo são sintéticos. O primeiro ensaio termina com código 1 porque encontrou uma divergência.

```sh
node example/create.mjs demo-git
node cli.mjs --repo demo-git --base main --probe example/probe.mjs --expected 1200 --unit tokens --order auto --out antes.json stream router ledger batch model
```

As letras A a E seguem a ordem dos argumentos. A matriz diverge em A+B+C e A+B+C+E. Das 120 ordens simuladas, 30 passam por pelo menos um desses estados. O modo automático executa duas neste caso. A tabela inclui a base e os valores em tokens depois de cada letra.

| Versão de C | Ordem no Git | Base | 1 | 2 | 3 | 4 | 5 | Resultado |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| ledger | A → B → D → C → E | 1.200 | 1.200 | 1.200 | 1.200 | 1.200 | 1.200 | Passou |
| ledger | A → B → C → D → E | 1.200 | 1.200 | 1.200 | **2.500** | 1.200 | 1.200 | D mascarou a falha |
| ledger-fix | A → B → D → C → E | 1.200 | 1.200 | 1.200 | 1.200 | 1.200 | 1.200 | Passou |
| ledger-fix | A → B → C → D → E | 1.200 | 1.200 | 1.200 | 1.200 | 1.200 | 1.200 | Passou |

Ativar a consolidação D antes de concluir A+B+C evita a cobrança indevida nessa ordem. O erro em C permanece. Repita as mesmas duas sequências com a correção de C. O segundo ensaio termina com código 0 e nenhuma ordem simulada diverge.

```sh
node cli.mjs --repo demo-git --base main --probe example/probe.mjs --expected 1200 --unit tokens --order ABDCE --order ABCDE --out depois.json stream router ledger-fix batch model
```

Em **Laboratório**, importe um JSON ou abra o [exemplo incluído](../../web/demo.json). Em **Sequências executadas no Git**, selecione **+C** depois de A e B. Confira a leitura e o caminho `#/sequences/1/steps/3` no primeiro arquivo. **Ver A+B+C na matriz** abre a previsão correspondente. Em **Execuções**, os detalhes de um relatório importado também levam ao laboratório.

## Como escolher e interpretar

- **Ordem explícita** usa uma vez cada letra maiúscula e permite repetir a opção para ordens distintas. O modo `auto` escolhe a primeira ordem aprovada na simulação e uma que apresente falha, priorizando uma falha mascarada. Se só houver ordens inconclusivas, escolhe a primeira. Pode executar uma ou duas ordens.
- **Risco** considera primeiro as ordens aprovadas, depois as inconclusivas e por último as que divergiram. Uma falha prevalece sobre lacunas no mesmo percurso. Entre ordens da mesma classe, vêm primeiro as com menos divergências e depois menos lacunas. Empates usam o custo e, por fim, as letras em ordem alfabética. Uma ordem inconclusiva ainda precisa de medição.
- **Custo** na simulação estima até `(mudanças + 1) × repetições` chamadas adicionais por ordem. No Git, `elapsedMs` mede a duração local da cadeia, incluindo preparação, merges, testes e limpeza das cópias. Exclui a matriz inicial. Tempos variam com a máquina e a carga. A simulação e o ensaio têm classificações separadas.
- **Conflito** interrompe aquela cadeia. A etapa recebe `conflict` se o índice contém entradas não resolvidas, ou `merge` para outros erros de integração. As seguintes recebem `blocked`, sem commit ou valor inventado. Uma falha de medição ou instabilidade deixa a etapa inconclusiva e permite tentar a próxima.
- **Sensibilidade à ordem** compara prefixos de ordens distintas com o mesmo conjunto de mudanças. O laboratório liga as etapas quando as árvores Git diferem, apenas uma integração conflita ou as medições comparáveis divergem. Commits distintos podem ter conteúdo idêntico. Uma leitura diferente também pode indicar variação do ambiente. Repita o ensaio para investigar.
- **Falha mascarada** indica a mudança que levou uma etapa divergente diretamente a uma aprovada. O percurso continua reprovado. Um prefixo sem medição interrompe essa inferência.

## Evidência e limites

A CLI resolve a base e as branches em commits antes de medir a matriz. Cada ordem começa na base em uma árvore de trabalho descartável. Cada `git merge --no-ff` parte do resultado anterior. O teste roda em outra cópia daquele commit. Repetições da mesma etapa compartilham essa cópia. O teste deve restaurar o estado inicial entre repetições.

O campo opcional `sequences` registra ordem, duração e etapas. Cada etapa referencia o commit de origem em `commits`, a máscara do conjunto, o commit integrado e a árvore quando disponíveis, além do valor ou do erro. A base é a etapa zero. O laboratório recalcula a classificação e mostra os caminhos no JSON. Os objetos Git temporários são removidos ao final. Para reproduzir, preserve os commits de origem, a versão do Git, o teste, a regra e o ambiente.

A CLI retorna 2 se a base for inválida ou faltarem medições, 1 se houver divergência com base válida e cobertura completa, e 0 se a matriz, todas as sequências e as [reversões solicitadas](REVERSOES.md) passarem. Uma execução extra não preenche lacunas na matriz. A importação valida a estrutura e as referências declaradas. A procedência de um arquivo enviado depende do remetente. O fluxo de regressões, a aprovação de correções e os Checks continuam usando a matriz.

A opção é local. A API de código `scanBatch` aceita `orders: ['auto']` ou uma lista de ordens explícitas para um trabalho inteiro, inclusive com contratos estruturados. Uma tarefa distribuída de estado único não executa sequências. Para arquivos grandes, prefira poucas ordens por relatório. O projeto limita o relatório a 50.000 bytes e o laboratório aceita arquivos de até 256 KiB.

Use apenas repositórios e testes revisados em ambiente descartável sem segredos. O teste recebe as permissões do processo local. A cópia Git separa arquivos, mas não isola a rede ou o sistema operacional. O ensaio não reproduz implantações, migrações, filas nem estado persistente entre etapas.

## Verificação e reversão

```sh
node --test test/sequences.test.mjs test/events.test.mjs
npm run check:browser
```

Os testes incluem uma integração com `merge=union` em que inverter duas mudanças altera o conteúdo final, conflitos, referência movida durante o ensaio, validação de evidências e remoção de dados privados de eventos. O teste de navegador usa Chromium em 390 e 1.440 px.

Para voltar ao fluxo da matriz, omita `--order`, `--rollback` e `--irreversible` ou remova `orders`, `rollbacks` e `irreversible` da chamada local. Relatórios anteriores continuam válidos. Para reverter o código, restaure em conjunto as versões anteriores da CLI, painel, laboratório e pacotes do servidor e executor. Preserve os JSONs originais para consultar a evidência em uma versão compatível. A mudança dispensa migração de banco.
