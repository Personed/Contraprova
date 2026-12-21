# SDD · Counter v1.0.1 Comercial

**Revisão 3 · 21 de dezembro de 2026 · Identificação da versão atualizada, sem mudança de escopo**

[Plano de execução](TASKS.md) · [Integridade](P0.md) · [Validação](VALIDACAO.md) · [Aceite comercial](https://github.com/Personed/Counter/issues/26)

O [M0](https://github.com/Personed/Counter/milestone/1) foi encerrado após a [PR #27](https://github.com/Personed/Counter/pull/27). O [M2](M2.md) foi encerrado após a [PR #28](https://github.com/Personed/Counter/pull/28). O [M3](M3.md) foi encerrado após a [PR #29](https://github.com/Personed/Counter/pull/29). Reabrir um P0 suspende a entrega e exige nova validação das três garantias.

## 1. O que a primeira venda precisa comprovar

O titular cria um projeto no Counter e configura o adaptador Docker. Com uma credencial do projeto, um agente consulta regras e casos, registra uma decisão, assume uma tarefa e salva um checkpoint. Outro retoma o trabalho com os mesmos dados confirmados. O titular consulta a prova da correção e gerencia a assinatura em reais.

| Requisito do [marco comercial](https://github.com/Personed/Counter/milestone/7) | Evidência de saída |
|---|---|
| Integridade · M0 | Prova da regressão original, origem suficiente e Check da geração vigente |
| Brain embutido · M2 | Memória, busca e coordenação no mesmo PostgreSQL com reserva exclusiva e rollback |
| MCP unificado · M3 | Um `POST /mcp` autenticado por projeto, com leitura e escrita autorizadas no mesmo domínio |
| Stripe BRL | Checkout, portal e webhook de teste alteram o plano e as cotas corretas, inclusive em falhas e cancelamento |

A [v1.0 Comercial](https://github.com/Personed/Counter/releases/tag/v1.0) identifica o marco de aceite. Nesta revisão, o [pacote](../../package.json) e o [MCP](M3.md#contrato-http) usam `counter@1.0.1`. A interface exibe **Counter · v1.0.1 Comercial**. O [guia de atualização](../../README.md#atualizar-uma-instalação) distingue esta revisão das tags já publicadas.

## 2. Arquitetura de produção

Um processo de aplicação Node.js 24 ESM reúne API, MCP, autorização, domínio do Brain e cobrança. O executor do Counter continua isolado da aplicação web e usa **apenas o adaptador via Docker**. O PostgreSQL apontado por `DATABASE_URL` é a única fonte de verdade interna.

```mermaid
flowchart TD
    UI["Painel do titular"] --> APP["Counter · Node 24 ESM"]
    AG["Agente com Bearer"] --> MCP["POST /mcp"]
    MCP --> APP
    GH["GitHub App"] --> APP
    APP -->|"Checks"| GH
    ST["Stripe BRL"] -->|"Webhook assinado"| APP
    APP -->|"Checkout e portal"| ST
    APP -->|"Um cliente por transação"| DB[("PostgreSQL · cp_items e brain_*")]
    WK["Executor Counter"] -->|"Reserva e resultado via API"| APP
    WK --> DO["Adaptador isolado em Docker"]
```

O [Shared Agent Brain de referência](https://github.com/Personed/shared-agent-brain/tree/397e510ba8847763b991c88a04f372a9304d3ba4) orienta o comportamento de decisões, tarefas e reservas. Portar esse recorte para módulos ESM do Counter. Produção dispensa servidor Brain, Bun, SQLite WAL, sqlite-vec, Outbox, consumidores de replicação e reconciliação de dois bancos. A fila existente de medições e o envio de Checks ao GitHub têm outra função e permanecem.

| Superfície já existente | Mudança planejada |
|---|---|
| [Persistência](../../platform/store.mjs) e [configuração](../../platform/config.mjs) | Aplicar migrações no banco atual, disponibilizar repositórios na mesma transação e recusar `ALLOW_SQLITE=1` como alternativa a PostgreSQL em produção |
| [Servidor MCP](../../server.js), [ferramentas do projeto](../../platform/mcp-tools.mjs) e [leitura clássica](../../platform/reader.mjs) | Autorizar cada operação no mesmo endpoint |
| [Casos e execuções](../../platform/projects.mjs), [trabalhos](../../platform/jobs.mjs) e [GitHub](../../platform/github.mjs) | Corrigir as três garantias do M0 antes de expor os vínculos pelo MCP |
| [Stripe](../../platform/billing.mjs) e [planos](../../platform/common.mjs) | Completar a validação do fluxo existente e corrigir divergências demonstradas |
| [Executor](../../worker.mjs) e [adaptador](../../lib/runner.mjs) | Preservar a separação do processo web e a matriz Git em Docker |

## 3. M0 controla a confiança no resultado

O servidor decide se uma execução constitui prova e se um Check pode ser publicado. O agente só pode consultar os resultados autorizados. Os [contraexemplos e predicados de aceite](P0.md) cobrem três invariantes.

1. **Cobertura.** Uma prova posterior à última ocorrência precisa reproduzir o escopo exigido com participantes identificados, ordem de merge compatível e todos os estados válidos. Ausência ou ambiguidade conserva o caso aberto.
2. **Origem.** De uma ocorrência à seguinte, a exigência só se mantém ou aumenta. Uma importação posterior nunca reduz a exigência de executor.
3. **Atualidade.** Resultado, composição do lote, base, revisão da política e geração precisam coincidir na autorização para publicar. Se o GitHub mudar durante o envio, detectar o desvio e invalidar o resultado. Testar a corrida externa separadamente das garantias transacionais locais.

Uma aprovação de regra, resolução de caso ou decisão de lançamento permanece sob controle humano e sujeita às verificações do servidor.

## 4. M2 incorpora a memória ao banco existente

### Modelo mínimo

Preservar a identificação atual de espaço e projeto em `cp_items`. Toda chave de domínio inclui `workspace_id` e `project_id`. A chave composta das entidades do Brain deve impedir referências cruzadas. Ao referenciar o armazenamento genérico, conferir também `kind`, `scope` e `id` na transação, sem presumir uma tabela relacional de projetos que ainda não existe.

| Tabela | Estado mantido | Restrições essenciais |
|---|---|---|
| `brain_decisions` | Texto imutável, autor, revisão, antecessora e referências de regra, execução ou caso | Nova decisão substitui por referência, preservando a revisão anterior |
| `brain_tasks` | Decisão, estado, versão, prioridade e dependências | Dependências locais e acíclicas, chave de operação estável |
| `brain_locks` | Tarefa, detentor, geração e validade | Uma linha corrente por tarefa. Preservar a geração ao liberar e incrementá-la na retomada |
| `brain_checkpoints` | Tarefa, revisão, autor, geração, resumo e referências | Impedir duplicata por operação ou revisão e rejeitar geração vencida |

A identidade de uma solicitação inclui projeto, agente, operação e chave de idempotência. Persistir a identidade e o conteúdo comparável junto da mutação. Uma repetição idêntica retorna a confirmação anterior. Chave reaproveitada com outra carga gera conflito. Não copiar para o Brain o veredito de uma execução como estado independente.

### Transação de domínio

1. Adquirir um cliente do pool atual. Estender `store.tx` para construir os repositórios de `cp_items` e `brain_*` sobre a **mesma conexão**. Manter a serialização atual enquanto ela for suficiente.
2. Resolver projeto e permissões. Antes da mutação, verificar a chave de operação e bloquear a linha da tarefa para validar dependências, versão, prazo pelo relógio do banco e geração da reserva.
3. Na reserva, selecionar uma tarefa elegível com ordem estável por prioridade, criação e ID. Gravar atribuição, reserva e auditoria juntas. Na conclusão por revisor autorizado, liberar a reserva na mesma transação. Uma renovação preserva a geração.
4. No checkpoint, gravar a revisão e o progresso juntos. Ao vincular uma decisão à prova, conferir a execução oficial e a identidade do projeto. Se uma etapa falhar, executar `ROLLBACK`. Responder apenas após `COMMIT`. Uma nova leitura já vê o resultado.
5. Manter GitHub, Stripe, geração de embeddings e execução Docker fora da transação. O domínio não precisa de entrega em segundo plano.

### Busca e implantação

Usar [tsvector com índice GIN](https://www.postgresql.org/docs/current/textsearch-tables.html) para o texto autorizado de decisões e checkpoints. Na mesma base, provisionar a extensão `vector` do [pgvector](https://github.com/pgvector/pgvector). Registrar modelo e dimensão dos vetores disponíveis. Começar com busca exata entre registros compatíveis do projeto. Limitar e ordenar resultados com desempate estável. Embeddings são opcionais e uma consulta textual independe de API externa.

Verificar no PostgreSQL escolhido se a extensão está disponível e se a migração pode usá-la. A falta da extensão bloqueia a configuração comercial. SQLite pode continuar atendendo ao laboratório local legado, sem replicação nem caminho de produção. Testar a implantação em PostgreSQL real, incluindo migração repetida e restauração.

## 5. M3 dá acesso pelo MCP do Counter

Usar somente `POST /mcp` com `Authorization: Bearer <token>`. O titular emite e revoga o token por projeto. Mostrar o valor uma única vez, manter apenas o resumo verificável e vincular a identidade ao espaço, projeto, agente e escopo. Obter esses dados no servidor a cada chamada. Nunca confiar no projeto informado pelo cliente.

| Credencial | Operações autorizadas |
|---|---|
| `MCP_TOKEN` global existente | Manter recursos públicos e exemplos, sem contexto privado |
| Chave `cpr_` existente | Manter `consultar_projeto` e a leitura disponível hoje, sem ampliação automática |
| Bearer de leitura do projeto | `get_project_context` com decisões, tarefas, reservas, checkpoints, regras, casos e provas do projeto |
| Bearer de coordenação do projeto | Leitura e comandos para registrar decisão, criar ou reservar tarefa, renovar ou liberar reserva e salvar checkpoint |

Filtrar `tools/list` e verificar também `tools/call`. Ler os dados por SQL parametrizado no PostgreSQL. Aplicar os filtros de projeto antes da classificação e paginação. Retornar limites e truncamento explícitos. Conteúdo recuperado é dado do projeto. Uma ferramenta não pode executar instruções vindas da memória.

Revalidar permissões e geração na transação de escrita. Recusar acesso indevido sem revelar a existência de outro projeto. Erro de banco gera falha temporária explícita. Nenhuma ferramenta de coordenação aprova regras, altera política, cobra clientes ou encerra regressões.

## 6. Cobrança em reais

Aproveitar o [fluxo de Stripe já existente](../INTEGRACOES.md#stripe) e o [teste de integração](../../test/integrations.test.mjs). Usar uma conta secundária para o ensaio, pois o espaço inicial segue a configuração do servidor. Conferir o preço mensal em BRL contra o valor em centavos de cada plano ofertado.

O retorno do Checkout apenas conduz ao painel. Validar o corpo original e a assinatura do [webhook](https://docs.stripe.com/webhooks), consultar a assinatura do cliente correspondente e aplicar o estado vigente ao espaço correto. Plano reconhecido em `active` ou `trialing` habilita o acesso pago. Tratar eventos repetidos, fora de ordem e concorrentes. Rejeitar atualização obsoleta e reconsultar em caso de conflito. Gravar evento, estado e auditoria juntos no PostgreSQL.

O [aceite da cobrança](https://github.com/Personed/Counter/issues/25) inclui Checkout, portal, alteração, falha, recuperação e cancelamento no ambiente de teste. Seguir o [roteiro de teste e operação](STRIPE.md) e conferir separadamente a configuração comercial. Proteger credenciais e não usar cobrança real como teste.

## 7. Limite da entrega

O [M4](https://github.com/Personed/Counter/milestone/5) está **congelado**. Qualquer retomada do Krygo exige nova decisão após o lançamento. Excluir compilador, bibliotecas, imagens, modos de replay, formatos, auditoria `.kg` e testes obrigatórios de Krygo do build, das dependências e do aceite da v1. O adaptador Docker é o único caminho de execução de produção.

M1 e M5 permanecem no backlog pós-lançamento. A primeira versão comercial dispensa painel novo, ponte entre serviços, importador de projetos do Brain autônomo, proposta de regra via MCP e piloto com dois executores. O aceite corresponde exclusivamente aos quatro itens da [#26](https://github.com/Personed/Counter/issues/26). O [roteiro de validação](VALIDACAO.md) define os ensaios e a reversão.
