# Ensaios da v1.1 em desenvolvimento

Base de comparação do serviço [2b25d30](https://github.com/Personed/Counter/commit/2b25d301a7cc670f47ea8b9a8a80ab8181f023a7). Ensaios locais em Linux x64, Node 24.24.0, Git 2.56.1 e PostgreSQL 17 com pgvector. Somente projetos descartáveis. O resultado do CI deve ser lido na revisão correspondente da PR.

## Instalação e revisão

- `npm run check -- --db` confirmou PostgreSQL e pgvector sem migração. `npm run smoke` iniciou o servidor em modo de produção isolado, conferiu os ativos públicos, acesso inicial e sessão. O teste de paridade rejeita revisão ausente, incorreta, versão diferente e módulo alterado.
- `node --test test/v11.test.mjs` exercita o diagnóstico sem reserva, protocolos incompatíveis, isolamento, leitura e proteção. Com `CP_TEST_POSTGRES` o piloto cria titular, revisor e dois clientes MCP. O primeiro agente registra decisão e reserva a tarefa. Após a prova do executor, o segundo recupera contexto e revisão. Uma amostra levou 4.958 ms do início da fixture até consultar a prova vinculada, sem contabilizar instalação, configuração humana ou download de imagens.
- O piloto usa o exemplo sintético confiável, Git real e um processo Node separado por medição. Antes da correção, 30/120 ordens simuladas têm falha apesar da versão final aprovada. A correção passou em 32/32 combinações. Não há chamadas a repositórios de clientes, serviços de pagamento ou produção.
- Em Chromium local com 390 × 844 e 1.440 × 844, o guia, a revisão por link e a comparação abriram sem transbordamento horizontal da página ou do diálogo. Pressionar Enter em validar, selecionar e confirmar encerrou o caso com 4/4 estados. O teste de DOM também cobre linhas fora de ordem. A meta de compreensão requer participantes humanos.

## Fila e recuperação

Defina `CP_TEST_POSTGRES` para um banco **descartável** com extensão vector em public e clientes pg_dump e pg_restore compatíveis. Execute `node --test --test-concurrency=1 test/queue.test.mjs test/brain-restore.test.mjs`. Cada teste usa um schema isolado.

A fila tem 1.050 entradas no projeto principal e um segundo projeto. Duas conexões concorrem em 25 rodadas com novas entradas. Uma reserva válida é pulada, uma expirada pela terceira vez é encerrada e duas entradas com data empatada são ordenadas pelo ID. O algoritmo anterior começava no item 50. A consulta nova reservou os itens 2 e 3 e não repetiu nenhum dos 50 IDs.

| Medida local em ms | p50 | p95 | Máximo |
| --- | ---: | ---: | ---: |
| Consulta antiga, janela dos últimos mil | 0,311 | 0,510 | — |
| Primeira tentativa com junção e materialização do lote | 1,785 | 2,647 | — |
| Seleção por ordem de entrada e chave primária | 0,022 | 0,033 | — |
| Duas reservas concorrentes por rodada | 2,15 | 2,95 | 4,13 |
| Idade das 50 entradas selecionadas | 1.249 | 1.262 | 6.185 |

Cada consulta final foi medida 30 vezes por EXPLAIN ANALYZE. A antiga usou varredura sequencial e ordenação. A atual percorreu cp_queue_fifo e buscou cada trabalho por cp_items_pkey. Os planos comparados retornam quantidades diferentes de linhas. Os tempos SQL excluem transporte e processamento no Node. As idades incluem o atraso sintético inicial. Com muitas reservas ativas, a quantidade de entradas percorridas ainda pode crescer. A serialização de escritas permanece.

Na atualização local com dados da revisão base, o primeiro acesso levou 10 ms, a segunda abertura 7 ms, a leitura pela versão anterior 5 ms e a reaplicação 11 ms. A comparação ordenada dos registros de cp_items não encontrou diferenças. O caso protegido, a reserva pendente e a decisão permaneceram disponíveis. No ensaio separado com pg_dump e pg_restore, uma cópia truncada foi rejeitada sem deixar o schema parcial. Uma execução da suíte mediu 53 ms de cópia e 31 ms para restauração e reabertura. Todas as tabelas comparadas foram preservadas. São dados sintéticos pequenos, sem garantia de tempo ou perda máxima para uma instalação real.

## Preparação de árvores Git

Execute `npm run bench:trees` para repetir os [20 pares registrados](benchmark.json). Cinco pares por cenário, com ordem alternada entre modos, dois disparos por estado e regra e um processo novo por amostra. O primeiro par inicia o cenário e os demais podem se beneficiar do cache do sistema. Não há descarte forçado do cache. Cada grupo compara relatórios inteiros e contagem de chamadas. O teste de regressão separado cobre conflito Git, adaptador inválido e instabilidade.

| Mudanças × regras | Preparações por regra → em lote | Medições por modo | Mediana da preparação em ms | Mediana total em ms | Pico de RSS do coordenador em KiB, mediana |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 × 1 | 2 → 2 | 4 | 32 → 30 | 194 → 197 | 39.240 → 39.240 |
| 1 × 3 | 6 → 2 | 12 | 88 → 29 | 569 → 526 | 39.880 → 39.496 |
| 3 × 3 | 24 → 8 | 48 | 346 → 119 | 2.296 → 2.059 | 42.436 → 40.900 |
| 5 × 3 | 96 → 32 | 192 | 1.531 → 516 | 8.946 → 8.032 | 45.764 → 42.572 |

No maior cenário, a mediana do tempo de preparação caiu 66,3% e a total caiu 10,2%. Uma regra isolada não apresentou ganho total. O RSS não soma processos filhos. A amostra de armazenamento contabilizou 677 bytes lógicos nos arquivos de primeiro nível da árvore base por processo, sem objetos do Git ou pico do volume. O adaptador sintético roda em Node diretamente no benchmark. Essa medição não estima a latência do Docker.

**Decisão de desenvolvimento.** Manter `CP_REUSE_TREE=0`. Com `CP_REUSE_TREE=1`, somente o executor Docker compartilha uma árvore montada para leitura entre regras do mesmo trabalho e estado. Cada disparo usa outro contêiner. Não há cache de resultados, artefatos compilados ou compartilhamento entre trabalhos. Para voltar, retire a opção e reinicie o executor após drenar a fila. A meta de 70% permanece em aberto. Ampliar a amostra com imagens e repositórios representativos antes de alterar o padrão.

## Antes de lançar

Repetir o fluxo com GitHub App em homologação, imagens fixadas, carga sustentada e cópia representativa dos artefatos externos. Medir a primeira prova com configuração humana, testar compreensão com cinco revisores e conferir a paridade do destino real na revisão aprovada. Registrar evidências e a decisão do titular na [#39](https://github.com/Personed/Counter/issues/39).
