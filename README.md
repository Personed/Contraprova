# Counter

**v1.0.1 Comercial** · [Notas da versão](https://github.com/Personed/Counter/releases/tag/v1.0.1) · [Validação comercial](https://github.com/Personed/Counter/issues/26)

[Planejamento da v1.1 à v2.0](docs/ROADMAP.md) · [Instalação, operação e ensaios da v1.1](docs/v1.1/README.md)

Verifique se mudanças de vários agentes continuam respeitando as regras do produto quando entram juntas. O servidor registra as decisões e os resultados. Um executor separado monta as combinações em Git e mede o comportamento do código.

O exemplo em **Laboratório** tem cinco branches que passam juntas. Desative D e o débito de 1.200 tokens sobe para 2.500. O problema aparece na interação entre A, B e C. A correção mantém o valor certo em todos os 32 estados medidos.

## Comece aqui

Use Node.js 24 e Git. Na raiz do repositório execute os comandos abaixo.

```sh
npm ci --ignore-scripts
npm run setup
npm run check
npm run dev
```

Abra [localhost:8080](http://localhost:8080). No primeiro cadastro, use o `SETUP_CODE` gerado em `.env`. Esse arquivo contém segredos e fica fora do Git. A conta inicial administra um espaço Team por padrão. Novos cadastros exigem convite. O [laboratório](http://localhost:8080/lab) usa apenas dados sintéticos ou arquivos locais.

**Para publicar**, siga o [guia da Vertra Cloud](docs/VERTRACLOUD.md). A configuração usa Node.js 24, 512 MB para o app web e PostgreSQL com TLS e pgvector para produção. SQLite atende ao desenvolvimento local. O painel pode ser usado com importações manuais antes de configurar GitHub, IA, executor ou cobrança.

## Atualizar uma instalação

Nesta revisão, o pacote e o [servidor MCP](docs/unificacao/M3.md#contrato-http) identificam o Counter como `counter@1.1.0-rc.1`. A tela de acesso exibe **Counter · v1.1.0-rc.1**. A versão em desenvolvimento não foi publicada como release. No painel, passe o ponteiro sobre a marca Counter para conferir a versão.

O alinhamento interno veio depois da publicação. A tag [v1.0.1](https://github.com/Personed/Counter/releases/tag/v1.0.1) preserva o [commit `dc2333f`](https://github.com/Personed/Counter/commit/dc2333fb59a10419b8cd530f256522b2462ce96d), cujo pacote ainda indica `1.0.0`. A tag [v1.0](https://github.com/Personed/Counter/releases/tag/v1.0) preserva a revisão anterior à mudança de nome.

- O painel, a CLI e o laboratório leem relatórios anteriores. As novas exportações usam `counter/1`. Atualize o servidor antes dos executores que enviam esse formato.
- A atualização conserva o banco PostgreSQL e as sessões válidas no mesmo domínio. Em desenvolvimento, `DB_FILE` tem prioridade. Sem essa variável, o servidor usa `.data/counter.sqlite` ou reutiliza a base local anterior se o novo arquivo ainda não existir.
- Se o projeto exige um Check para merge, confira a [transição no GitHub](docs/INTEGRACOES.md#github-app). Para uma implantação existente, siga as [orientações da Vertra](docs/VERTRACLOUD.md#3-criar-o-app).

## Como funciona

1. Crie um projeto e defina o contrato do seu adaptador em **Integrações** na aba **IA e políticas**.
2. Em **Regras**, escreva um exemplo, [analise os testes de uma pasta local](docs/v1.2/DESCOBERTA.md) ou peça uma sugestão à IA. Revise a entrada, o contrato e o resultado esperado. O titular aprova cada versão.
3. Importe uma medição da CLI em **Execuções** ou agende o teste sobre os commits pelo **Executor**. A conexão com o GitHub App permite iniciar o processo pelos eventos de PR.
4. Em **Visão geral**, abra **Investigar** ou **Ver medição**. Em **Execuções**, use os filtros de origem e resultado na página atual e abra **Detalhes**. Consulte as divergências, os estados inconclusivos ou toda a matriz. Confira separadamente as ordens simuladas e as sequências executadas no Git, quando o relatório as incluir.
5. Em **Execuções**, proteja o caso e use **Validar correção**. Filtre por versão, origem, prefixo de commit ou data em UTC. A prova deve ser posterior à última ocorrência, com a matriz completa aprovada, na mesma base e ordem de mudanças. Se alguma ocorrência veio do executor, a prova também precisa vir dele. Consulte o [roteiro de integridade](docs/unificacao/P0.md).
6. Acompanhe auditorias de testes, uso por modelo, despesas de geração e custos declarados de retrabalho. A participação de um agente em uma combinação divergente indica onde investigar. A atribuição de responsabilidade exige revisão humana.

### Revisar uma regressão

**Só abertas** percorre todas as regressões em aberto. Os totais do projeto incluem os registros fora da primeira página. Uma base válida continua aprovada se uma medição posterior for inconclusiva. Se A+B diverge e falta medir A, o painel mostra **Mínimo pendente** e a razão da incerteza. A evidência precisa confirmar os subconjuntos para afirmar que A+B é mínimo.

Antes de substituir ou arquivar uma regra, o titular vê os casos afetados. Para comprovar a correção com uma sucessora aprovada, escolha uma nova prova e justifique a equivalência. O servidor verifica a linhagem, o mesmo nome, a entrada JSON, a unidade e o valor esperado, além da origem e da cobertura. A evidência original permanece disponível. Se o produto mudou de requisito, **Descartar** registra essa decisão e a justificativa do titular sem contabilizar uma correção.

### Investigar no laboratório

Use **Testar no laboratório** para explorar a matriz da execução sem repetir o ensaio. O valor muda conforme as branches selecionadas. Para comparar o cálculo original com a correção do exemplo, escolha **Voltar ao exemplo**. A página pública `/lab` e o arquivo `Counter.html` também funcionam sem sessão. Um JSON aberto pelo botão **Importar JSON** do laboratório permanece no navegador. A opção **Importar relatório** do painel envia a medição ao projeto.

Use `--order auto` na CLI para conferir a previsão da matriz com merges sucessivos em cópias descartáveis. No exemplo, **A → B → C → D → E** chega a 2.500 tokens e volta a 1.200 com D. **A → B → D → C → E** mantém 1.200 em cada etapa. Selecione um prefixo em **Sequências executadas no Git** para conferir valor, commit e árvore.

Em **Planos de reversão**, compare o que acontece ao retirar C e D. Com a entrega **A → B → D → C → E**, retirar D primeiro reabre a falha até a retirada de C. Retirar C primeiro mantém 1.200 tokens. Use `--order ABDCE --rollback DC --rollback CD` para repetir os dois planos.

Para consultar a execução que o Check destacou, abra **Inspecionar na CLI e no VS Code** na revisão. O [guia de inspeção](docs/v1.4/INSPECAO.md) mostra como comparar os planos e preparar uma reprodução pelos commits medidos. Para conferir um relatório baixado sem acessar a rede, use `node cli.mjs inspect --offline relatorio.json --json`.

Para ver o que mudou desde a entrega anterior, use `node cli.mjs inspect --offline atual.json --against anterior.json`. No VS Code, instale o VSIX gerado por `npm run editor:build` e escolha **Counter: Comparar entregas**. A CLI e o editor também aceitam duas revisões do mesmo projeto no Counter.

A tecla `/` abre a busca de telas e regras fora dos campos de texto. No celular, o menu reúne a navegação e a troca de espaço.

## Quando abrir uma regressão

O Counter abre uma regressão automaticamente quando a base passa e uma combinação medida falha. Isso inclui uma etapa intermediária que falha mesmo que a versão completa passe. Se a própria base divergir, o histórico registra o problema e mostra se a combinação final passou. A aprovação continua exigindo todos os estados válidos. A atualização preserva os registros existentes.

A [auditoria de testes](docs/INTEGRACOES.md#o-que-é-verificado) considera os outros arquivos do mesmo pacote e os trechos alterados. O painel e o Check distinguem alertas fortes, itens para revisar e arquivos sem diff que ainda exigem análise.

## Documentação

| Guia | Conteúdo |
| --- | --- |
| [Plano da v1.0 Comercial](docs/unificacao/TASKS.md) | [Integridade P0](docs/unificacao/P0.md) antes de qualquer funcionalidade, [Brain em Node 24 e PostgreSQL, MCP por projeto](docs/unificacao/SDD.md) e [aceite com Stripe BRL](docs/unificacao/VALIDACAO.md) |
| [Brain embutido](docs/unificacao/M2.md) | Decisões, busca, reservas e checkpoints no PostgreSQL. Acesso externo pelo MCP do projeto |
| [MCP por projeto](docs/unificacao/M3.md) | Conecte um agente de leitura ou coordenação, consulte provas e retome uma tarefa com o último checkpoint |
| [Transferência pelo MCP](docs/v1.6/TRANSFERENCIA.md) | Delegue um caso mínimo a outro agente com acesso restrito, orçamento e prazo |
| [Propostas de correção](docs/v1.6/PROPOSTAS.md) | Autorize um agente a propor mudanças delimitadas e revise cada rascunho antes da publicação |
| [Verificação independente](docs/v1.6/VERIFICACAO.md) | Repita o caso mínimo e a matriz completa em outro executor e confira o Check do rascunho |
| [Publicação na Vertra Cloud](docs/VERTRACLOUD.md) | Variáveis, banco, rede, primeiro acesso, atualização e recuperação |
| [Assinaturas em BRL](docs/unificacao/STRIPE.md) | Conferir preços e portal, reproduzir a renovação em teste e suspender novas compras |
| [Integrações e planos](docs/INTEGRACOES.md) | GitHub Checks, OpenAI, Anthropic, MCP, controle de acesso e Stripe |
| [Executor](docs/EXECUTOR.md) | Docker, autorização de commits e ensaio reproduzível |
| [Impacto por revisão](docs/v1.3/IMPACTO.md) | Siga um arquivo até testes, regras e integrações pelo painel ou MCP |
| [Adaptadores de referência](adapters/README.md) | Kit de conformidade do protocolo v2 em Node.js, Python, Go e Rust |
| [Laboratório e CLI](docs/LABORATORIO.md) | Experimento, formatos, limites e interpretação da análise |
| [Sequências de merge](docs/v1.4/SEQUENCIAS.md) | Executar ordens específicas, localizar falhas mascaradas e comparar o custo observado |
| [Reversões parciais](docs/v1.4/REVERSOES.md) | Comparar retiradas para o mesmo objetivo, declarar restrições e examinar os commits de reversão |
| [Fila de merge do GitHub](docs/v1.4/FILA.md) | Medir o commit integrado, acompanhar o Check e autorizar uma nova análise |
| [Incidentes de produção](docs/v1.5/INCIDENTES.md) | Filtrar sinais de OpenTelemetry, Sentry, Grafana e Datadog e investigar o deploy e as regras do projeto |
| [Reprodução com estado](docs/v1.5/REPRODUCAO.md) | Repetir uma hipótese de esquema e conferir a volta das migrações em PostgreSQL descartável |
| [Concorrência e reentregas](docs/v1.5/ENTREGAS.md) | Reproduzir uma escrita duplicada e um webhook fora de ordem, reduzir a sequência e conferir a correção |
| [Do incidente à correção](docs/v1.5/PROTECAO.md) | Revisar o caso reproduzido, medir o defeito no Git e comprovar a correção antes que a fonte expire |
| [Memória de engenharia](docs/v1.6/MEMORIA.md) | Consultar regressões e decisões por arquivo, conferir as fontes e distinguir medições de hipóteses |
| [Variáveis do servidor](.env.example) e [do executor](.env.worker.example) | Modelos sem credenciais |

## Verificação

| Comando | Cobertura |
| --- | --- |
| `npm test` | Git, matriz, sessão, equipes, API, painel em DOM simulado, SQLite, PostgreSQL embarcado e integrações com respostas controladas |
| `CP_TEST_POSTGRES` e `npm test` | Adiciona os testes de migração, concorrência, busca, isolamento e coordenação via MCP, além dos testes de concorrência e recuperação dos webhooks do Stripe, em um PostgreSQL descartável com a extensão `vector` habilitada em `public`. Use `pg_dump` e `pg_restore` da mesma versão no PATH. A CI usa os binários do contêiner |
| `npm run smoke` | Verifica cadastro, sessão segura e conteúdo público. Com `CP_TEST_POSTGRES`, usa produção em um schema descartável. Sem a variável, usa o laboratório local com SQLite |
| `npm run demo` | Refaz quatro matrizes em Git, verifica o resultado e atualiza os dados sintéticos em `web/demo.json` |
| `node offline.mjs` | Gera `Counter.html` para abrir o laboratório sem servidor |
| `npm run worker -- --once` | Busca no máximo um trabalho com as credenciais de `.env.worker` |

## Arquitetura e limites

- `server.js` serve a interface, a API e o MCP. `platform/` contém acesso, regras, auditoria, integrações, fila e persistência. `lib/matrix.mjs` é compartilhado pelo servidor, CLI e painel. `worker.mjs` e `lib/runner.mjs` executam a medição fora da aplicação web.
- O formato original mede inteiros. Os [contratos v2](docs/v1.2/CONTRATOS.md) também aceitam booleanos, JSON, eventos, desempenho e diferenças visuais. O kit de referência mede preços em centavos. Conflito de merge, falha do teste e instabilidade são resultados inconclusivos. O relatório distingue importações declaradas de execuções recebidas do executor.
- Cada regra admite de uma a cinco mudanças, até 32 combinações e 120 ordens simuladas. Migrações, concorrência e efeitos dependentes de histórico precisam de testes específicos. Leia os [limites do método](docs/LABORATORIO.md).
- O serviço foi desenhado para equipes pequenas. A fila é persistente e as transações são serializadas para preservar consistência e cotas. A auditoria de diff usa heurísticas. O controle de acesso usa contas locais e convites. Mantenha uma cópia segura das credenciais e do banco.
- O laboratório é público. O servidor expõe uma lista fixa de arquivos. Não coloque resultados privados nos recursos do laboratório. O executor precisa de ambiente descartável, um adaptador revisado e um conjunto de autores autorizados.
