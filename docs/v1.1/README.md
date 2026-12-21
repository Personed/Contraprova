# Counter v1.1 · guia de validação

Candidato `1.1.0-rc.1` do [marco v1.1](https://github.com/Personed/Counter/milestone/6). A [v1.0.1](https://github.com/Personed/Counter/releases/tag/v1.0.1) continua sendo a referência comercial.

## Distribuição para validação · #19

A partir de um checkout limpo do commit escolhido, rode `npm ci --ignore-scripts` e `npm run dist` com Node 24 e Git com suporte a `--add-virtual-file`. A geração usa apenas arquivos do commit. Confira os dois hashes SHA-256 e identifique os ZIPs por versão e revisão em `dist/`.

- **Web** inclui painel, Brain, servidor, lockfile, configuração de hospedagem e diagnósticos. No host web, instale com `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`. Use um único PostgreSQL com pgvector. Não monte o socket Docker.
- **Worker** inclui exemplo, adaptador e executor sem dependências npm externas. Extraia em outro host e configure `.env.worker` a partir do modelo. O Docker é o padrão.
- Para verificar a entrega sem afetar uma instalação, defina `CP_TEST_POSTGRES` para um PostgreSQL **descartável** com vector em public. Rode `npm run smoke:dist` no checkout de origem, com unzip instalado. A verificação extrai os ZIPs, instala as dependências de produção, confere o manifesto e recusa SHA divergente. Inicia um servidor em loopback, valida a paridade e roda a primeira matriz do exemplo com dois processos separados. O adaptador sintético usa o modo local confiável apenas neste ensaio. O CI exercita Docker separadamente.

## Primeira medição · #19

1. Use Node 24 e Git. Em desenvolvimento, rode `npm ci --ignore-scripts`, `npm run setup`, `npm run check` e `npm run dev`. Preserve um arquivo de ambiente já existente. Acesse o painel local na porta 8080 e crie o primeiro projeto. O Laboratório abre o exemplo sem executor. Uma importação da CLI também dispensa GitHub e Brain.
2. Em produção, siga o [guia de hospedagem](../VERTRACLOUD.md). Configure o PostgreSQL com pgvector e execute `npm run check -- --db` antes de atualizar o servidor. A consulta é de leitura e distingue conexão de extensão ausente. A instalação SQLite local não inclui Brain.
3. Em **Regras**, use a entrada `{"total":1200}`, unidade `tokens` e valor esperado `1200` para o exemplo. O titular aprova a regra. Para PRs, configure a [instalação do GitHub App](../INTEGRACOES.md#github-app), confirme as permissões e faça o vínculo em **Integrações**. O servidor verifica o código na branch padrão. Em **Conferir permissões e base**, o titular valida a instalação ativa, o ID do repositório, leitura de Contents, Metadata e Pull requests, escrita em Checks, eventos Push e Pull request e o SHA da base. Se faltar acesso, ajuste a instalação no GitHub ou refaça o vínculo e repita a checagem. O diagnóstico não publica um Check.
4. Em **Fila → Configuração**, gere a chave do executor e copie o modelo para o arquivo privado da máquina isolada. Use um clone confiável e um adaptador aprovado fora dele. Mantenha segredos fora do Git. Use uma imagem Docker previamente baixada, de preferência fixada por digest. Preencha `CP_PROJECT` com o ID exibido para conferir o vínculo no início. Para testar o exemplo, `npm run demo:repo` em uma cópia descartável gera `demo-git/`. Aponte `CP_REPO` para esse clone e `CP_ADAPTER` para `example/adapter.mjs` do pacote. Deixe `CP_FETCH=0` nesse ensaio local.
5. Rode `npm run worker -- --check`. O comando confere a chave, o protocolo, o projeto informado, o adaptador, a referência local, o Git e a imagem. Quando vinculado, confere o origin, os autores, a instalação e a base remota. Com `CP_FETCH=0`, o commit remoto deve existir no clone. Com `CP_FETCH=1`, a busca dos commits só ocorre durante a execução. Não reserva trabalho. Corrija a etapa indicada e repita. Inicie `npm run worker`. Atualize o painel para ver a conexão. Último contato superior a dez minutos aparece como desatualizado. Um executor sem versão permanece compatível e é identificado como legado.
6. Agende um ensaio com os SHAs completos da base e de uma a cinco mudanças. No exemplo use `git -C demo-git rev-parse main stream router ledger batch model`. A primeira linha é a base. Compare com a execução que substitui `ledger` por `ledger-fix`. Uma alteração sem vínculo automático de ancestralidade pode exigir a correspondência explícita dos commits pelo titular.
7. Em **Integrações → Agentes e MCP**, use o modelo por projeto em clientes que suportam variáveis de ambiente. Guarde o Bearer na variável indicada. Para clientes com outra sintaxe, informe a URL e o cabeçalho no gerenciador de segredos do cliente. Revogue o agente ao desconectar. O modelo nunca contém o Bearer.

## Revisar uma entrega · #20

O Check, a regressão e o campo MCP `reviewPath` apontam para `/#execucoes/<projeto>/<execução>` na origem do painel. É preciso entrar no espaço correto. O link não concede acesso. A revisão mostra a regra atual associada e até dez decisões ligadas à revisão exata da prova. Ausência de vínculo é explícita.

- O exemplo exibe 32 combinações medidas, duas divergentes, estado final aprovado e 30 de 120 ordens **simuladas** com falha. D oculta a divergência de A+B+C. Os merges usam uma ordem fixa. Sequências de implantação reais são trabalho da v1.4.
- Proteger o caso e selecionar uma prova elegível mostra antes e depois por combinação. O exemplo de duas mudanças confere A+B de 1.600 para 1.200 e 4/4 estados aprovados. A resolução revalida a prova no servidor. Um leitor não pode executar ações de escrita.
- Repetir um ensaio do executor preenche um novo agendamento manual sujeito a confirmação e cota. Uma repetição manual não publica o Check de um PR.

## Operar a fila · #21

A ordem é por entrada e ID no projeto. A consulta procura o primeiro trabalho em espera ou com reserva vencida, preservando a ordem ao renovar. A terceira expiração encerra o trabalho. Cada consulta de reserva limpa no máximo 32 expirados antes de devolver controle aos demais clientes. As transações PostgreSQL continuam serializadas entre réplicas.

O painel distingue espera inicial, seleção no banco, preparação, medição e publicação do Check. A preparação inclui trabalho do executor fora do adaptador. Publicação mede o PATCH bem-sucedido. Os tempos do executor são informativos. Ausência de medição deixa o campo oculto. Se a idade do item disponível aumentar, confira último contato, incompatibilidade, expirações e custo da medição. Se a seleção crescer, examine o plano e o número de reservas ainda válidas antes de aumentar concorrência.

## Atualizar e recuperar · #23

| Componente | Compatibilidade e retorno |
| --- | --- |
| Servidor e MCP | Node 24 ESM. Atualize o servidor antes de configurar o diagnóstico do novo executor. |
| PostgreSQL | Esquema 4 com pgvector. A inicialização acrescenta o índice parcial cp_queue_fifo de forma idempotente. Planeje a janela de criação do índice em bases grandes. |
| Executor | Protocolo 1 e relatórios counter/1. O servidor aceita a versão anterior sem anúncio de protocolo. Um protocolo desconhecido não recebe trabalho. |
| Adaptador | Docker separado e arquivo aprovado, com a mesma imagem e conteúdo para comparar provas. Reutilização desligada por padrão. |

1. Faça o inventário de versão, SHA, imagens, adaptadores, fontes de evidência, pendências de publicação e reservas. Preserve os artefatos e a configuração privada fora do banco. Bloqueie temporariamente novas entradas no proxy, suspenda agendamentos e deixe trabalhos e publicações já iniciados terminarem. Confira tentativas, preserve eventos para reentrega e pare executores e réplicas antes da cópia final.
2. Copie o PostgreSQL inteiro de forma consistente com `pg_dump -Fc` ou instantâneo equivalente. Proteja e restrinja a cópia como dados de produção. Restaure em um banco vazio e isolado com extensão disponível e cliente compatível. Use `pg_restore --single-transaction --no-owner --no-acl` com destino e papéis previamente conferidos. Mantenha integrações externas bloqueadas nessa cópia.
3. Confira versões, contagens, vínculos de provas, busca, tarefas, reservas, decisões, checkpoints, revogações e acesso por projeto. Reabra duas vezes. Pendências antigas, ausência do artefato obrigatório ou ambiguidade exigem revisão. Não rebaixar uma prova do executor para importada.
4. Ative primeiro um projeto de teste. Em caso de divergência, pare novas escritas, preserve o estado para conciliação e retorne ao conjunto validado de serviço, configuração e banco. Antes de permitir escritas, confirme os três [critérios P0](../unificacao/P0.md), revalide os Checks e concilie entregas e eventos posteriores ao backup uma única vez. O ensaio com cliente antigo cobre leitura. Operação de escrita após downgrade exige validação independente.
5. Registre tempo até recuperação, janela de dados ausentes e diferenças. O ensaio descartável não estabelece objetivos de recuperação para produção.

## Paridade e aceite · #39

Por ZIP, o campo de revisão vem do manifesto. Em um deploy direto da branch, defina `CP_REVISION` com o SHA público completo do commit entregue. A partir de um checkout Git limpo desse commit, use `npm run check:deployment -- https://origem-do-counter`. A checagem compara saúde, versão, revisão declarada e bytes de 14 ativos públicos por GET, sem credenciais ou redirecionamentos. Nenhuma requisição vai ao Stripe. Confira também o SHA na origem de build, pois a revisão declarada pelo ambiente não é uma atestação do binário.

Consulte [os ensaios e limites](VALIDACAO.md). A [#39](https://github.com/Personed/Counter/issues/39) trata da revisão técnica. O [piloto com usuários](PILOTO.md), a paridade no destino real e a decisão de publicação permanecem na [#71](https://github.com/Personed/Counter/issues/71).
