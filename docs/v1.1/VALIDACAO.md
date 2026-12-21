# Ensaios do Counter 1.1.0-rc.1

A [PR #70](https://github.com/Personed/Counter/pull/70) vincula o SHA entregue ao CI e aos hashes dos pacotes. A linha de base do serviço é [2b25d30](https://github.com/Personed/Counter/commit/2b25d301a7cc670f47ea8b9a8a80ab8181f023a7), que já identifica a v1.0.1. As medições locais usam Linux x64, Node 24.24.0, Git 2.56.1 e PostgreSQL 17 com pgvector. Os dados são sintéticos. As amostras de tempo abaixo são observações individuais ou medianas da rodada local e podem variar no CI.

## Reprodução

Em um checkout limpo com o histórico da revisão base, instale as dependências via `npm ci --ignore-scripts`. Defina `CP_TEST_POSTGRES` somente para um PostgreSQL descartável com a extensão vector em public, permissão para criar schemas e clientes pg_dump e pg_restore compatíveis. Use os parâmetros descritos no [guia de validação](README.md).

| Comando | O que verifica |
| --- | --- |
| `npm run check -- --db` | Acesso de leitura e pgvector, em ambiente de teste com DATABASE_URL, PG_LOCAL=1 e SETUP_CODE próprios |
| `npm test` | Suíte completa, com regressões de integridade, migração, restauração e fila |
| `npm run smoke` e `npm run smoke:dist` | Acesso, sessão e ativos do servidor. O segundo comando instala e usa os dois ZIPs, exige unzip e rejeita manifesto conflitante |
| `npm run check:browser` | Chromium, teclado e permissão de leitura. Disponibilize Playwright 1.62.1 no ambiente de teste e seu Chromium ou defina COUNTER_CHROMIUM para o executável. Nenhum deles é dependência da distribuição |
| `npm run bench:upgrade` | Abrir o arquivo do commit anterior com Git e tar, criar projeto e dados naquela versão, atualizar, reler e reaplicar |
| `CP_STRESS=1 node --test test/queue.test.mjs` | Fila ampliada, reposição contínua e dois consumidores PostgreSQL |
| `npm run --silent bench:trees > /tmp/counter-ensaios.json` | Quatro cenários, cinco amostras por cenário e três modos. Em Linux, use Python 3 com posix_fadvise |
| `npm run demo` e `node offline.mjs` | Recriar as quatro matrizes e o laboratório em uma cópia descartável. O comando regrava web/demo.json com os commits locais |

O CI também baixa a imagem node:24-alpine, resolve sua identidade local por SHA e roda `CP_TEST_DOCKER=1 node --test --test-name-pattern="Execução local" test/platform.test.mjs`. A regra de isolamento tenta gravar na árvore montada e verifica que cada nova execução começa sem o arquivo da anterior em /tmp.

## Instalação, diagnóstico e revisão

- O ensaio do pacote usou banco vazio, dependências de produção, manifesto sem injeção de SHA, servidor em loopback e executor em processo separado. Foram 710 ms desde a criação do projeto até a prova 4/4 com duas repetições e uma unidade de cota. Exclui a instalação do ambiente, cadastro e atividade humana. A meta de cinco minutos para um usuário novo ainda precisa de uma observação humana.
- O diagnóstico verifica suspensão, permissões, eventos, vínculo e referência do GitHub App, além de projeto, versão, Git, adaptador, imagem e origem no executor. A API do provedor foi simulada. A falha de autorização não cria Check, reserva ou consumo. Falta confirmar uma instalação real em homologação.
- O piloto sintético durou 4.834 ms, da criação do ambiente à recuperação da prova vinculada. Participaram o titular, o revisor e dois clientes MCP. Antes da correção, a última combinação passou, mas 30/120 ordens simuladas atravessaram falhas. Com a correção, 32/32 combinações passaram. A suíte também recusa prova sem a fonte exigida, associação ambígua e Check para base desatualizada.
- Em Chromium, 390 × 844 e 1.440 × 844, a página e o diálogo tiveram zero transbordamento horizontal. Enter abriu a validação, selecionou a prova e confirmou o caso de A+B, de 1.600 para 1.200 tokens, com 4/4 estados. O perfil leitor não teve ação de escrita. Escape devolveu o foco à página. Os testes de DOM cobrem registros antigos, falta de decisão, ausência de replay, ordem das linhas e prova obsoleta.

## Reserva sob carga

As amostras PostgreSQL usam dois projetos e duas conexões concorrentes. A entrada mais antiga em reserva válida é preservada. Uma terceira expiração encerra o trabalho e a próxima reserva desempata por ID. O cenário curto mantém as reservas e acrescenta um item por rodada. No cenário longo, a bancada retira os dois itens atendidos e repõe dois por rodada para manter a carga. Esse teste mede a seleção sem incluir execução do adaptador ou publicação.

| Trabalhos iniciais | Rodadas | Reservas distintas | Tempo para reservar o par em ms, p50 / p95 / máx. | Idade selecionada em ms, p50 / p95 / máx. |
| ---: | ---: | ---: | ---: | ---: |
| 1.050 | 25 | 50/50 | 1,82 / 2,26 / 3,69 | 1.179 / 1.185 / 6.127 |
| 5.000 | 500 | 1.000/1.000 | 1,59 / 2,05 / 14,61 | 5.704 / 5.929 / 6.503 |

A janela antiga começava no item 50 ou 4.000. A seleção atual entregou primeiro os itens elegíveis 2 e 3 nos dois cenários. Em 30 EXPLAIN ANALYZE no cenário curto, a janela dos últimos mil usou varredura sequencial e ordenação (p50/p95 de 0,285/0,302 ms). A seleção por antiguidade usou cp_queue_fifo e cp_items_pkey (0,021/0,030 ms). No cenário longo, os respectivos pares foram 0,156/0,174 e 0,024/0,091 ms. As consultas devolvem números diferentes de linhas. Os tempos SQL excluem transporte. As idades incluem o atraso sintético inicial. Reservas ativas aumentam a busca e a serialização de escritas continua existindo.

## Migração e restauração

O ensaio da versão anterior preservou os 27 registros ordenados de cp_items, o caso protegido, a tarefa em fila e a decisão pesquisável. Atualizar, reabrir, reler pela anterior e reaplicar levaram 9, 6, 7 e 6 ms. O teste da versão anterior faz consultas da aplicação. Não autoriza escrita após downgrade.

Uma cópia truncada falhou sem deixar schema parcial. A cópia íntegra em destino isolado levou 40 ms para o dump e 34 ms para restaurar, conferir artefatos e reabrir. As nove tabelas ficaram idênticas, inclusive 19 registros de cp_items, duas decisões, duas tarefas, uma dependência, uma reserva do Brain, uma prova, um checkpoint e seis operações. Preservaram-se o caso aberto, a exigência de fonte worker e o trabalho pendente. O inventário externo da fixture conferiu dois arquivos e 10.369 bytes por tamanho e SHA-256. A ausência de um e a corrupção do outro reduziram a contagem válida a zero antes da reposição. Não houve perda observada. O volume não representa um objetivo de recuperação para produção.

O fluxo normal remove sessões com mais de sete dias, convites com mais de um dia e eventos de deduplicação do GitHub com mais de 30 dias nas respectivas operações. O teste conserva exemplos recentes e casos e provas de um ano. As credenciais revogadas ou expiradas antes do backup permaneceram inválidas. Ao restaurar um ponto antigo, reconcilie revogações posteriores antes de reabrir o acesso. Siga o [procedimento de recuperação](README.md#atualizar-e-recuperar--23).

## Preparação das árvores

Os [dados desta rodada](benchmark-rc.json) substituem os [20 pares exploratórios](benchmark.json) como referência do candidato. Para cada número de mudanças e regras, cinco grupos alternam a ordem de três modos. Cada modo usa um processo coordenador novo por par e um processo Node por chamada ao adaptador. A fase fria pede ao Linux que descarte as páginas da cópia privada. É uma indicação ao kernel, sem limpar o cache global. A fase aquecida repete no mesmo repositório. Cada fase cria diretórios próprios para árvores e compilação.

O modo individual prepara uma árvore por regra e estado. O lote prepara uma por estado. A variante compilada acrescenta o cache de compilação do Node dentro da mesma invocação, separado por estado, fontes, adaptador, executável, arquitetura, V8 e opções. Não há imagem Docker nesta medição local. As provas reais no Docker usam imagem fixada pelo teste e contêiner novo por disparo. Os relatórios foram comparados integralmente em **120 execuções e 7.680 chamadas**, duas por estado e regra. Conflito de merge, saída inválida e instabilidade têm teste separado.

Tempos medianos em milissegundos. Cada tripla segue a ordem **individual / lote / lote com compilação**.

| Mudanças × regras | Fase | Chamadas por modo | Preparação | Total |
| --- | --- | ---: | ---: | ---: |
| 1 × 1 | Fria | 4 | 34 / 34 / 33 | 135 / 127 / 139 |
| 1 × 1 | Aquecida | 4 | 27 / 27 / 26 | 134 / 117 / 117 |
| 1 × 3 | Fria | 12 | 95 / 36 / 39 | 372 / 308 / 310 |
| 1 × 3 | Aquecida | 12 | 80 / 29 / 28 | 348 / 308 / 297 |
| 3 × 3 | Fria | 48 | 295 / 116 / 112 | 1.414 / 1.304 / 1.278 |
| 3 × 3 | Aquecida | 48 | 280 / 103 / 109 | 1.429 / 1.226 / 1.271 |
| 5 × 3 | Fria | 192 | 1.275 / 445 / 444 | 5.581 / 4.709 / 4.690 |
| 5 × 3 | Aquecida | 192 | 1.254 / 426 / 427 | 5.509 / 4.728 / 4.610 |

Com cinco mudanças e três regras, o lote passou de 96 para 32 preparações e manteve 192 chamadas. A preparação caiu 65,1% a frio e 66,0% a quente. O tempo total caiu 15,6% e 14,2%. O pico mediano amostrado da árvore, incluindo .git, foi 85.186 bytes. Compilar acrescentou 193.072 bytes, com benefício adicional inconsistente nos cenários menores. O RSS máximo mediano a frio foi 167.240 / 167.240 / 167.112 KiB. O pico do processo inclui a leitura do executável para identificar o runtime, acumula as duas fases e exclui filhos. Os valores não dimensionam contêineres nem custos monetários.

**Decisão técnica.** A meta de 70% na preparação não foi atingida. Manter `CP_REUSE_TREE=0` por padrão. Para um piloto optativo em Docker, use `CP_REUSE_TREE=1` somente no executor. Para voltar, drene a fila, retire a opção e reinicie o executor. O cache de compilação fica restrito ao benchmark. Nenhum resultado ou diretório passa de um trabalho para outro.

## Paridade e decisão

A instalação isolada conferiu saúde, versão, SHA e os 14 ativos. Em 21/12/2026, a leitura pública sem credenciais da produção encontrou saúde HTTP 200, sem versão ou SHA no JSON, e painel v1.0.1. Dos 14 ativos, somente demo.json coincidiu. Oito retornaram conteúdo ou tipo divergente e cinco retornaram 404 (tema, resultados e três fontes). O verificador reprovou a paridade com o candidato. A instalação pública permanece na versão anterior.

Para promover, execute a verificação no destino aprovado, compare os hashes da entrega e preserve a instalação anterior em caso de divergência. A [#71](https://github.com/Personed/Counter/issues/71) mantém a [medição com cinco pessoas](PILOTO.md) e a decisão de publicação em aberto. O titular autorizou revisão e merge após a aprovação técnica. Nenhum teste de automação participa da amostra humana.
