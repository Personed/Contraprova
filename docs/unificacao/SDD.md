# SDD · Contraprova, memória de agentes e replay

**Projeto de software para o produto unificado** · Revisão 1 · 19 de dezembro de 2026 · Proposta para implementação

[Plano de execução](TASKS.md) · [Primeira entrega P0](P0.md) · [Validação e lançamento](VALIDACAO.md)

## 1. Resultado para a equipe

Uma equipe instala o Contraprova, conecta um repositório e escolhe como medir uma regra. Pelo mesmo endereço MCP, um agente consulta as decisões, reserva uma tarefa e registra o que alterou. O revisor abre o Check e encontra a regra, as mudanças que interagem, a primeira divergência observável e a prova da correção. O agente seguinte recupera essa decisão e o histórico correspondente.

A primeira versão atende equipes pequenas com mudanças paralelas. Dois perfis devem completar o mesmo percurso.

| Perfil | Pergunta que responde | Exemplo de aceite |
|---|---|---|
| Adaptador externo | Qual combinação muda o comportamento medido? | A+B+C debita 2.500, mesmo que o conjunto de cinco mudanças debite 1.200 |
| Krygo com replay | Em qual operação observável o cenário mudou? | A+B mantém 1.200 no console e grava 1.600 no primeiro evento de escrita |

O piloto local demonstrou esses mecanismos em dados sintéticos. A integração de produção, a autorização comum, os protocolos novos e as telas descritas abaixo são trabalho planejado. A entrega começa pelas correções de integridade em [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2) e [#3](https://github.com/Personed/Contraprova/issues/3).

## 2. Ponto de partida e limites

| Base examinada | O que aproveitar | Evolução planejada |
|---|---|---|
| [Contraprova 1.1.0](https://github.com/Personed/Contraprova/tree/5188365040b5f35a1a0fad6a892803d3f06995e4) | Node.js 24, API, painel, CLI, regras, matriz Git, executor, GitHub App, contas e cobrança | Evidência por caso, Check atualizado e experiência única |
| [shared-agent-brain 0.1.0](https://github.com/Personed/shared-agent-brain/tree/397e510ba8847763b991c88a04f372a9304d3ba4) | Bun, SQLite WAL, decisões imutáveis, busca, tarefas e MCP | Reservas completas, isolamento por projeto e sincronização recuperável |
| [Krygo 0.9.1](https://github.com/Personed/Krygo/tree/792a9e78fd7f30dac2adc9d5f3a9f30515eb2d40) | Compilador, símbolos, efeitos declarados, gravação e replay no backend Rust | Diagnóstico estruturado, auditoria de testes embutidos e perfil opcional do executor |

**Decisões de escopo**

- Distribuir uma experiência com uma configuração por projeto. Manter os três repositórios e os ciclos de publicação dos componentes. O Contraprova fixa e valida as versões que compõem cada distribuição.
- Preservar o laboratório, a CLI, a importação manual, os adaptadores externos e o uso independente do compilador e do Brain. IA, embeddings e cobrança continuam opcionais.
- Manter a matriz exaustiva por lote de uma a cinco mudanças. Acima disso, mostrar o que ficou de fora. Não extrapolar cobertura entre lotes.
- Manter o titular responsável por aprovar regras e mudanças de política. Não automatizar merge, aprovação de uma própria sugestão ou atribuição de culpa.
- Adiar a fusão física dos bancos e a mudança do formato numérico até haver dados de uso que justifiquem a migração.

## 3. Arquitetura proposta

```mermaid
flowchart TD
  U["Equipe no painel"] --> CP["Contraprova · API e MCP"]
  A["Clientes de agentes"] --> CP
  G["GitHub App"] -->|"PR e push"| CP
  CP -->|"Check revalidado"| G
  CP --> DB[("Projetos, casos e fila")]
  DB --> D["Entrega de eventos"]
  D --> B["Brain · serviço interno"]
  CP -->|"Contexto e tarefas"| B
  B --> IDX[("Memória e índice")]
  W["Executor isolado"] -->|"Reserva e resultado"| CP
  W --> E["Adaptador externo"]
  W --> K["Compilação e replay Krygo"]
  K --> T[("Gravações restritas")]
```

**Contraprova** mantém as decisões de acesso e qualidade. O banco de produção é PostgreSQL. SQLite atende ao desenvolvimento local. A API recebe os webhooks e controla o consumo das cotas. Somente o servidor calcula o veredito a partir de medições validadas. Evitar chamadas de rede dentro das transações de [store.mjs](../../platform/store.mjs).

**Brain** mantém decisões de arquitetura, checkpoints, tarefas, reservas e o índice consultável. No perfil integrado, recebe a identidade restrita ao projeto e dados permitidos pelo servidor. A memória pode estar atrasada. A consulta de uma prova deve retornar ao registro original no Contraprova.

**Executor** obtém o trabalho pela API, confere repositório e autores e prepara os estados fora do processo web. O perfil Krygo separa a compilação da execução e usa uma referência aprovada. Em ambos os perfis, o retorno inclui os commits realmente medidos, o identificador do trabalho e a origem verificada.

## 4. Dados e invariantes

Os nomes são propostas lógicas. A implementação inicial pode adicionar tipos versionados à persistência atual e criar índices específicos para consultas de fila e casos. Os IDs permanecem estáveis mesmo quando nomes, labels, caminhos ou SHAs mudam.

| Registro | Chaves e dados essenciais | Proprietário e garantia |
|---|---|---|
| Projeto vinculado | `workspaceId`, `projectId`, instalação, `repoId`, `brainProjectId`, estado do vínculo | Contraprova. Renomear preserva o ID, trocar o repositório exige novo vínculo |
| Entrega | `deliveryId`, tarefa, decisão, regra, PRs, revisão do lote | Contraprova. Liga a experiência nos três componentes. Distinguir o ID de entrega do produto do ID de webhook do GitHub |
| Regra e referência | ID de versão, entrada, unidade, expectativa, aprovador, adaptador, referência opcional | Contraprova. Cada alteração cria uma versão. A referência de comparação exige aprovação |
| Lote e trabalho | Base/ref e SHA, participantes ordenados, PRs e SHAs, política, versões de regras, geração, reserva e recibo | Contraprova. Cada alteração relevante cria outra geração. Reenvio do mesmo resultado é idempotente |
| Execução e ocorrência | `runId`, origem, relatório, `caseId`, ocorrência, máscaras falhas, participantes e estados desconhecidos | Contraprova. Preservar fatos imutáveis e distinguir mínimos independentes da mesma regra |
| Caso de regressão | Escopo, primeira e última ocorrência, `requiredSource`, revisão, proteção, estado e registro de resolução | Contraprova. O caso exige a cobertura original e a origem mais forte observada |
| Tarefa e reserva | Projeto, tarefa, dependências, detentor, geração, vencimento, próximo passo, revisão e arquivos | Brain. No máximo uma reserva ativa por alvo. Uma geração vencida perde autoridade |
| Evento e confirmação | `eventId`, tipo, versão, projeto, agregado, sequência, tentativas e próxima entrega | Origem grava o evento com a alteração. Destino aplica uma única vez e confirma |
| Referência de replay | Projeto, regra, trabalho, máscara, gravação, versão de ferramenta, backend, resultado, primeiro evento, retenção | Executor e Contraprova. O arquivo completo fica segregado da memória e das buscas |

### 4.1. Aprovação da correção

1. Registrar uma nova ocorrência quando a base passa e há uma divergência medida. Uma falha da base ou base desconhecida permanece diagnosticável sem atribuir regressão às mudanças.
2. Mapear cada máscara para identidades de mudanças. O código A+B vale somente dentro de uma matriz. Distinguir os casos por regra, cenário e interação confirmada. Se faltarem medições, manter a cobertura conservadora e sinalizar o mínimo pendente.
3. Ao propor uma prova, comparar versão da regra e adaptador, entrada, participantes, ordem relevante e cobertura. Exigir mapeamento verificável de commits substituídos. Casos exclusivamente manuais mantêm sua natureza declarada.
4. Conferir a revisão do caso no envio e a revisão que o trabalho recebeu quando começou. Novo fato relevante invalida uma seleção anterior. Recalcular elegibilidade e persistir resolução e auditoria na mesma transação.
5. Distinguir `resolved`, com prova, de `dismissed`, com decisão humana justificada. Alteração do requisito ou retirada do escopo não aumenta a taxa de correções comprovadas.

Os [cenários do M0](P0.md) detalham as recusas e a migração. A evolução das regras e a consulta paginada ficam em [#4](https://github.com/Personed/Contraprova/issues/4) e [#6](https://github.com/Personed/Contraprova/issues/6).

### 4.2. Validade do Check e decisão sobre o lote

O Check usa a revisão do lote. Capturar a base, participantes, regras, política e configuração de referência no agendamento. Antes de publicar, reconsultar GitHub e comparar com o estado local atual. Se o lote mudou, cancelar a publicação obsoleta e deduplicar a nova análise. Sem leitura confiável, não publicar sucesso. Reconciliar atualizações que cheguem depois da conferência.

| Observação | Apresentação ao revisor | Decisão proposta |
|---|---|---|
| Só B falha no lote de A | A individual passou. B divergiu sozinho | Bloquear o lote obrigatório e identificar B. Se B é apenas exploratório, informar o risco separado |
| A e B passam e A+B falha | Interação mínima confirmada entre A e B | Bloquear quando a interação faz parte do escopo exigido |
| Versão final passa, intermediário obrigatório falha | Risco de ativação parcial e combinação divergente | Manter bloqueio e abrir caso se a base passar |
| Base inválida ou estado obrigatório inconclusivo | Base divergente ou medição pendente, com motivo | Sem aprovação. Não converter ausência de dados em falha comprovada |
| Todos os estados exigidos passam | Cobertura do lote e revisão usada | Sucesso somente com auditoria e política satisfeitas e geração vigente |

Conservar a política estrita atual na atualização. Exigir escolha explícita do titular para tornar uma combinação apenas exploratória. A auditoria do diff do alvo e a medição de combinações cobrem conjuntos diferentes. Explicitar os dois no [Check e no painel](https://github.com/Personed/Contraprova/issues/5).

## 5. Identidade, tarefas e MCP

A API resolve a identidade autenticada, o espaço, o projeto e a operação. Um `project` ou `agent` recebido como parâmetro deve coincidir com o vínculo autorizado. Bloquear divergências antes da busca e de chamadas a provedores. Verificar novamente ao consumir uma referência. Aplicar na integração o mesmo limite no serviço interno.

| Identidade | Ações permitidas no fluxo proposto |
|---|---|
| Leitor ou chave MCP de leitura | Consultar contexto autorizado, regras aprovadas e evidências resumidas. Chaves legadas conservam o escopo anterior |
| Agente com coordenação | Consultar, criar ou reservar tarefa autorizada, renovar a própria reserva, registrar checkpoint e propor rascunho |
| Editor humano | Ações de edição já permitidas, revisão de tarefa delegada, importação e validação de correção segundo os critérios do caso |
| Titular | Aprovar e arquivar regras, confirmar equivalência, autorizar descarte, gerenciar credenciais, perfis e políticas |
| Executor do projeto | Reservar, renovar e concluir trabalhos desse projeto. A credencial de execução não concede acesso administrativo |

**Contratos MCP.** Manter o comportamento existente de `analisar_matriz`, `exemplo_cobranca` e `consultar_projeto`. Integrar `get_project_context`, `remember_decision`, `record_checkpoint`, `get_active_locks` e `update_task_status`. Propor `create_task`, `claim_next_task`, `renew_task_lock` e `propose_rule` como extensões versionadas. Anunciar apenas ferramentas autorizadas. Escritas recebem uma chave de idempotência e devolvem IDs e vínculos, com conflito explícito quando a revisão mudou.

**Reserva.** Selecionar a primeira tarefa elegível por prioridade, antiguidade e ID. Testar dependências concluídas e ausência de reserva vigente. Na mesma transação, registrar a atribuição, reserva e auditoria. Um segundo cliente recebe outra tarefa ou fila vazia. Renovar a geração vigente sem repetir a transição de estado. Retomar trabalho vencido a partir do último checkpoint e de uma geração nova.

```mermaid
stateDiagram-v2
    [*] --> todo
    todo --> in_progress
    in_progress --> blocked
    blocked --> in_progress
    in_progress --> review
    review --> done
    review --> todo
    blocked --> todo
    in_progress --> todo
    done --> [*]
```

Em `blocked` ou `review`, a reserva existente respeita seu prazo. Uma revisão autorizada libera a reserva vinculada à tarefa ao concluir ou devolver à fila, mesmo que o revisor seja outra pessoa. A aprovação de uma tarefa é independente da resolução de uma regressão. Ver [#7](https://github.com/Personed/Contraprova/issues/7), [#8](https://github.com/Personed/Contraprova/issues/8), [#10](https://github.com/Personed/Contraprova/issues/10), [#12](https://github.com/Personed/Contraprova/issues/12) e [#13](https://github.com/Personed/Contraprova/issues/13).

## 6. Eventos, recuperação e consistência

O GitHub App do Contraprova recebe PR e push no perfil integrado. Um push na base pode invalidar um Check e também atualizar o índice do Brain. Cada consumidor registra o próprio progresso. O uso independente do Brain mantém seu webhook.

Exemplo proposto de resumo emitido após uma resolução validada, com IDs ilustrativos.

```json
{
  "schema": "contraprova.event/1",
  "eventId": "evt-42",
  "type": "regression.resolved",
  "workspaceId": "ws-demo",
  "projectId": "project-demo",
  "deliveryId": "delivery-7",
  "aggregateId": "case-8",
  "sequence": 4,
  "data": {
    "ruleVersionId": "rule-3",
    "runId": "run-18",
    "source": "worker",
    "passed": 4,
    "count": 4
  }
}
```

- Persistir a alteração e o evento de saída na mesma transação. Enviar depois do commit. O consumidor grava a aplicação e o ID recebido antes de confirmar.
- Repetir com espera progressiva e limite de tentativas. Uma falha depois da gravação e antes da confirmação não repete o efeito. Retomar reservas vencidas após reinício.
- Não aplicar uma sequência anterior à já confirmada. Se houver lacuna, recuperar o histórico do agregado pela origem ou reconstruir sua projeção. Registrar atraso, falha final e ação de reprocessamento.
- Com o Brain indisponível, o Contraprova continua medindo. O MCP informa que a parte de memória está indisponível e preserva o estado de qualidade. Não confirmar uma reserva sem resposta do serviço responsável.

As entregas [#9](https://github.com/Personed/Contraprova/issues/9) e [#11](https://github.com/Personed/Contraprova/issues/11) cobrem a recuperação dos eventos de entrada e de saída.

## 7. Perfil Krygo e compatibilidade

O [Krygo atual](https://github.com/Personed/Krygo/blob/792a9e78fd7f30dac2adc9d5f3a9f30515eb2d40/docs/replay.md) reproduz efeitos observados, incluindo arquivos, console, relógio e HTTP. A igualdade vale para o cenário e a gravação escolhidos. Uma resposta HTTP gravada pode ser reutilizada sem chamar o serviço atualizado. Para validar um serviço externo alterado, medir a nova versão com um adaptador apropriado.

**Índice e auditoria.** Executar `krygo symbols --json` nas raízes relevantes, separar resultados por revisão e comparar declarações de teste e trechos alterados. Examinar asserções e a execução dos testes. Uma lista de símbolos igual não comprova a mesma cobertura. Erro de indexação mantém a última versão identificada como desatualizada. Ver [#16](https://github.com/Personed/Contraprova/issues/16) e [#17](https://github.com/Personed/Contraprova/issues/17).

**Execução.** Fixar versões do compilador, backend Rust, linker, imagem e referência. Separar o diretório de compilação da execução. Usar recursos limitados, origem e autores autorizados, rede desativada no ensaio e credenciais fora das cópias. Uma referência registrada no PR candidato não pode substituir a referência aprovada. Manter o isolamento e o perfil Node do [executor atual](../EXECUTOR.md). Ver [#14](https://github.com/Personed/Contraprova/issues/14), [#15](https://github.com/Personed/Contraprova/issues/15) e [#18](https://github.com/Personed/Contraprova/issues/18).

| Diagnóstico estruturado proposto | Valor de `contraprova/1` com expectativa 1 | Evidência complementar |
|---|---|---|
| Igual | `1` | Versões, identificação da referência e cobertura |
| Divergência confirmada | `0` | Número, tipo e razão do primeiro efeito alterado |
| Compilação falhou, gravação inválida, versão incompatível ou prazo excedido | `null` e `probe` | Etapa e motivo operacional |
| Conflito de merge | `null` e `merge` | Estado que não pôde ser montado |
| Repetições discordantes | `null` e `unstable` | Identificadores das medições independentes |

O comando `krygo replay PATH LOG --json` é proposto em [#14](https://github.com/Personed/Contraprova/issues/14). Manter o relatório inteiro atual separado dos detalhes. Como exemplo, `{"schema":"krygo.replay/1","result":"mismatch","event":1,"operation":"fs.write","reason":"arguments_changed"}`. Rejeitar esquema desconhecido como inconclusivo. Não interpretar qualquer saída de erro como divergência.

**Retenção.** Manter gravações brutas em armazenamento restrito por projeto, com acesso auditado, prazo configurado e exclusão verificável. Proibir envio do conteúdo de `.ktr`, credenciais, diffs integrais e entradas privadas em resumos, logs, embeddings ou Checks. Expiração conserva a identificação e o veredito histórico. Uma nova reprodução requer referência disponível e aprovada.

## 8. Entrega e operação

1. Habilitar M0 independentemente dos serviços opcionais. Adotar migrações aditivas e leitores compatíveis antes de novos escritores. Preservar a recuperação conservadora do legado.
2. Integrar Brain por projeto, começar com leitura e abrir a coordenação após testes entre espaços. Habilitar o perfil Krygo somente após validar isolamento, compatibilidade e retenção.
3. O assistente de [#19](https://github.com/Personed/Contraprova/issues/19) verifica instalação, vínculo, executor e primeira referência. A tela de [#20](https://github.com/Personed/Contraprova/issues/20) exibe regra, decisão, lote, estados, efeito divergente e prova selecionável. Ausência de memória e resultado inconclusivo devem aparecer de formas distintas.
4. Medir atendimento da fila e custo por etapa em [#21](https://github.com/Personed/Contraprova/issues/21). Avaliar reutilização da preparação dos estados em [#22](https://github.com/Personed/Contraprova/issues/22), preservando independência e repetições. Não ampliar a matriz sem justificar o custo.
5. Ensaiar restauração em [#23](https://github.com/Personed/Contraprova/issues/23) e registrar a decisão do piloto em [#24](https://github.com/Personed/Contraprova/issues/24). As [condições de lançamento e reversão](VALIDACAO.md) se aplicam aos dois perfis.

O sucesso técnico do piloto permite decidir sobre o lançamento. Datas, responsáveis, versões comerciais e a publicação efetiva permanecem em aberto.
