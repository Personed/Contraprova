# Validação da v1.0 Comercial

[SDD](SDD.md) · [Plano de execução](TASKS.md) · [P0](P0.md) · [Aceite da versão](https://github.com/Personed/Counter/issues/26)

Este roteiro especifica ensaios a executar. A publicação do planejamento e a CI da documentação não comprovam a implementação. A decisão comercial requer **quatro resultados positivos para a mesma revisão**.

## 1. Integridade obrigatória · M0

Executar os [cenários completos](P0.md) antes de qualquer funcionalidade. Repetir no candidato comercial. Anexar à issue correspondente o teste que falha na revisão de origem, o controle positivo, os casos negativos, o argumento de correção e a CI da correção.

| Frente | Ensaio exigido | Condição de aprovação |
|---|---|---|
| [#1](https://github.com/Personed/Counter/issues/1) · Cobertura | Abrir A+B+C. Tentar fechar apenas com `trace`. Repetir com `ledger-fix` e com duas resoluções concorrentes | A prova alheia recebe 409. A correção com 8/8 estados e mapeamento válido encerra somente o caso correspondente, uma vez |
| [#1](https://github.com/Personed/Counter/issues/1) · Propriedades | Variar isoladamente cada uma das 62 posições para lotes de 1 a 5 mudanças. Forçar duplicação, ausência, troca, erro e divergência | Todas as variantes inválidas são recusadas. Aceitar a matriz íntegra de cada tamanho |
| [#2](https://github.com/Personed/Counter/issues/2) · Origem | Exercitar as transições de origem, inversões, reenvios e gravações concorrentes, inclusive após reinício | Após falha do executor, nenhuma importação resolve o caso ou rebaixa a exigência. O executor pode provar a correção |
| [#3](https://github.com/Personed/Counter/issues/3) · Check | Alterar base, PR, regra, política ou geração em cada etapa. Atrasar webhook e resposta. Simular falha de leitura | Sem autorização de sucesso diante de divergência ou incerteza. Mudança durante o envio é detectada e reconciliada. Sem duplicar trabalho ou cota |
| M0 · Banco | Repetir e interromper a migração num PostgreSQL descartável. Restaurar em outro destino de teste | IDs, vínculos, origem exigida e auditoria preservados. Dados ambíguos não habilitam resolução automática |

**Bloqueio operacional.** Somente prosseguir após fechar as três issues e o [M0](https://github.com/Personed/Counter/milestone/1). Reabrir qualquer P0 suspende toda funcionalidade e invalida o aceite comercial até nova verificação.

## 2. Brain embutido · M2

Usar o Counter em Node 24 ESM, um PostgreSQL real com pgvector e clientes independentes. Criar dois projetos com nomes de tarefas e conteúdos semelhantes. Não usar um emulador como única evidência de concorrência.

Confira a busca em português no próprio banco de destino antes de importar os dados. No ensaio com PostgreSQL 17.12 em Linux, `C.UTF-8` encontrou o termo e `C` falhou mesmo com codificação UTF-8. A consulta abaixo deve devolver `true` na coluna `encontrou`. Se falhar, confira a localidade usada ao criar o banco e repita o [teste de busca](../../test/brain-memory.test.mjs).

```sql
SELECT datctype AS localidade,
       to_tsvector('simple', 'Revisão semântica do cache') @@ plainto_tsquery('simple', 'SEMÂNTICA') AS encontrou
FROM pg_database WHERE datname = current_database();
```

| Frente | Ensaio | Condição de aprovação |
|---|---|---|
| [#9](https://github.com/Personed/Counter/issues/9) · Instalação | Instalar e atualizar, repetir migração, reiniciar, restaurar backup. Simular ausência de `DATABASE_URL` e de extensão `vector` | Produção exige PostgreSQL mesmo com `ALLOW_SQLITE=1`. A extensão é conferida antes da liberação. Apenas um banco é usado |
| [#9](https://github.com/Personed/Counter/issues/9) · Busca | Inserir decisões distintas com o mesmo termo. Usar vetores sintéticos conhecidos, uma dimensão incompatível e dados sem vetor | `tsvector` encontra o texto confirmado sem API externa. `pgvector` classifica apenas os registros compatíveis do projeto |
| [#7](https://github.com/Personed/Counter/issues/7) · Reserva | Renovar, expirar, retomar e concluir por revisor. Injetar falha ao auditar | Uma reserva vigente por tarefa. Geração antiga recusada. Estado, prazo e auditoria avançam ou são desfeitos juntos |
| [#8](https://github.com/Personed/Counter/issues/8) · Tarefa e checkpoint | Cinco clientes disputam a única tarefa livre. Testar dependência pendente, perda da resposta após commit e reinício | Um vencedor. Um único checkpoint por operação. O novo detentor recupera a revisão confirmada |

Confirmar as contagens com uma conexão independente após o commit e após o rollback. Registrar a revisão do esquema e o resultado de restauração. Encerrar o [M2](https://github.com/Personed/Counter/milestone/3) após esses ensaios.

## 3. MCP unificado · M3

Reproduzir o [contrato e os testes de integração do M3](M3.md#validação). Usar o mesmo `POST /mcp` para todos os clientes. Gerar credenciais de teste do projeto A e do projeto B. Usar identidades diferentes para leitura e coordenação. Manter uma chave de leitura antiga e o token global como controles.

| Frente | Ensaio | Condição de aprovação |
|---|---|---|
| [#10](https://github.com/Personed/Counter/issues/10) · Bearer | Trocar o projeto nos argumentos, revogar, rotacionar e repetir a chamada. Verificar o escopo em `tools/list` e `tools/call` | Dados, contagens, IDs e permissões permanecem isolados. Chaves antigas não ganham escrita. Credenciais não aparecem nos registros |
| [#11](https://github.com/Personed/Counter/issues/11) · ACID | Interromper uma operação que vincula decisão, execução e auditoria após cada escrita. Repetir após perda da resposta | Tudo ou nada no mesmo PostgreSQL. A leitura seguinte vê os vínculos e o veredito oficial sem atraso de entrega nem duplicação |
| [#12](https://github.com/Personed/Counter/issues/12) · Contexto | Usar um cliente MCP HTTP para inicializar, listar, ler, buscar e paginar. Derrubar a conexão ao banco | Uma chamada autorizada encontra a decisão, o checkpoint e a prova. A indisponibilidade produz erro explícito sem fornecer aprovação ou dados de outro projeto |
| [#13](https://github.com/Personed/Counter/issues/13) · Comandos | Registrar decisão, reservar tarefa, salvar checkpoint e liberar. Retomar por outro agente. Repetir um comando antigo | Uma geração vencida não escreve. O segundo agente recupera a revisão correta. O agente não altera regras aprovadas, cobrança, política ou resolução de casos |

Verificar que a aplicação usa diretamente as tabelas `brain_*` e `cp_items`. Não iniciar servidor Brain nem tarefas de replicação. Encerrar o [M3](https://github.com/Personed/Counter/milestone/4) com o contrato HTTP reproduzido.

## 4. Stripe em BRL · [#25](https://github.com/Personed/Counter/issues/25)

Os [testes de integração](../../test/integrations.test.mjs) e de [cobrança](../../test/billing.test.mjs) usam respostas controladas. Os testes de concorrência e recuperação usam PostgreSQL real com `CP_TEST_POSTGRES`. Consulte o [registro do ensaio no sandbox](STRIPE.md) e a [conferência comercial](https://github.com/Personed/Counter/issues/25#issuecomment-7890348345). Para cada candidato, executar o percurso completo num ambiente de teste do Stripe conforme o [guia do repositório](../INTEGRACOES.md#stripe). Usar um espaço secundário. Não efetuar cobrança real.

| Etapa | Exercício | Condição de aprovação |
|---|---|---|
| Oferta | Comparar os preços oferecidos com `plans` em [common.mjs](../../platform/common.mjs). Testar moeda, intervalo ou valor incorreto | Apenas os preços mensais ativos em BRL, com valor correto em centavos, permitem Checkout |
| Compra | Repetir o pedido e retornar ao painel antes do webhook. Repetir com usuário sem permissão | A sessão não duplica a assinatura. O retorno isolado não concede o plano. Somente o titular pode gerenciar a compra |
| Webhook | Enviar um evento válido e outro com assinatura inválida, repetir o evento válido e inverter a entrega de dois eventos. Simular leituras concorrentes e falha transitória | Reconsultar a assinatura válida. O plano não regride por mensagem atrasada. Uma aplicação por evento, com atualização e auditoria do espaço correto |
| Ciclo de vida | Usar o portal. Alterar plano, renovar, falhar, recuperar e cancelar efetivamente. Observar uma conta de controle | Plano e cotas refletem a assinatura vigente. Apenas preços reconhecidos em `active` ou `trialing` conferem acesso pago. O histórico permanece após retorno ao Free |
| Configuração comercial | Conferir domínio HTTPS, preço por plano, portal, credenciais e destino `/api/hooks/stripe` do mesmo ambiente | Evidência de configuração sem segredos nem informações de pagamento. Procedimento testado para suspender novas compras preservando webhooks e assinaturas existentes |

## Decisão e reversão

Na [#26](https://github.com/Personed/Counter/issues/26), reunir apenas as quatro evidências acima. Registrar SHA, versão de Node, PostgreSQL e extensão, identificação da imagem do adaptador Docker, resultado da CI e decisão do titular. Usar identificadores mascarados para o Stripe. O [milestone comercial](https://github.com/Personed/Counter/milestone/7) permanece aberto enquanto faltar qualquer evidência.

A instalação limpa e o ensaio do candidato devem funcionar sem Bun, sqlite-vec, arquivo de banco do Brain, serviço de sincronização ou Krygo. Conferir dependências, imagens e comandos obrigatórios. Apenas o adaptador isolado do Counter via Docker executa o código avaliado. M1, M4 e M5 não participam do aceite.

| Se ocorrer | Ação imediata | Antes de retomar |
|---|---|---|
| Prova incorreta ou Check desatualizado | Suspender resoluções ou publicações afetadas e reabrir o P0 | Revalidar casos e gerações, repetir o M0 e atualizar o aceite |
| Migração ou reserva inconsistente | Suspender escritas afetadas. Preservar o banco e testar a restauração em cópia isolada | Conferir contagens, vínculos, gerações e origens. Não reativar versão que ignore os P0 |
| Falha de isolamento no MCP | Revogar credenciais afetadas e desativar operações privadas impactadas | Repetir testes de isolamento, rotação e concorrência |
| Divergência na assinatura | Suspender novas compras. Manter recepção de eventos válidos e preservar o histórico | Conferir a assinatura por cliente e revalidar plano, eventos e cotas antes de reabrir |

### Comandos já disponíveis

```sh
npm ci --ignore-scripts
npm test
npm run demo
npm run smoke
```

A [CI](../../.github/workflows/ci.yml) registra as versões de Node, PostgreSQL, pgvector e do esquema durante os testes com o banco real. A etapa Docker registra e usa o ID da imagem local. Para repetir os dois testes do adaptador no candidato, execute os comandos abaixo com o Docker disponível.

```sh
docker pull node:24-alpine
CP_TEST_DOCKER=1 node --test --test-name-pattern="Execução local" test/platform.test.mjs
```

O primeiro teste protege a regressão de três mudanças, rejeita uma reimportação verde e a correção alheia e aceita a correção de oito estados. O segundo mede duas composições com Git e simula as respostas do GitHub. A base avança sem webhook após a primeira medição. Apenas o Check da base nova recebe sucesso. A suíte completa cobre as demais variações, a concorrência e a recuperação. Vincule os resultados ao SHA verificado e preserve a distinção entre os ensaios de Stripe e a configuração comercial.

## Regressões, Checks e provas após a v1

Use `npm test` e, para as verificações entre conexões, a configuração de PostgreSQL com pgvector da CI em um banco descartável. Os testes exercitam o servidor com dados sintéticos.

- [#4](https://github.com/Personed/Counter/issues/4) · Em `evidence.test.mjs`, conferir proteção, sucessão, recusa de mudança de contrato, troca de permissão e concorrência entre descarte e equivalência. Em `mcp-proofs.test.mjs`, vincular a nova prova sem transferir a ocorrência anterior.
- [#5](https://github.com/Personed/Counter/issues/5) · Em `analysis.test.mjs` e `checks.test.mjs`, distinguir falha isolada, interação, base inválida, estado incerto, alteração da política e cobertura parcial. O GitHub App usa respostas simuladas.
- [#6](https://github.com/Personed/Counter/issues/6) · Em `pages.test.mjs`, percorrer dois espaços com empates de data, 65 casos, 64 trabalhos e 66 execuções por projeto. Conferir a filtragem por versão, origem, prefixo do SHA e data em UTC, a recusa de uma prova desatualizada e o aviso de truncamento na leitura MCP clássica. Em `client.test.mjs`, conferir os três fluxos pelo painel.

### Roteiro de usabilidade

Em um projeto de teste, importe como última execução o terceiro relatório de `web/demo.json`. Abra a visão geral em uma tela pequena e em desktop. Peça a cada participante que identifique a menor combinação responsável pela divergência observada e o tamanho da diferença. Registre tempo, cliques e respostas antes de mostrar a solução.

A meta proposta é que pelo menos quatro de cinco participantes identifiquem A+B+C e o acréscimo de 1.300 tokens em até 30 segundos e no máximo dois cliques. As verificações automatizadas de texto, navegação e layout não medem o tempo de compreensão de uma pessoa.
