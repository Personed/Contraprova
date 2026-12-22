# Executor de medições

O servidor web mantém regras e trabalhos. Em uma máquina de confiança separada, `worker.mjs` consulta o servidor por HTTPS. O executor recebe os hashes e os dados dos cenários aprovados. Para cada combinação selecionada, cria uma cópia Git temporária e chama o adaptador com a entrada da regra. O servidor valida os commits, refaz a análise a partir das medições e guarda a evidência.

Em **Agendar ensaio**, confira o [plano de cobertura e a estimativa de custo](v1.3/COBERTURA.md). Atualize o executor antes de habilitar pares ou trios no projeto. Com `--once`, uma amostra incompleta resulta no código de saída 1.

A [execução distribuída por estado](v1.3/EXECUCAO-DISTRIBUIDA.md) permite dividir um ensaio entre processos. Por padrão, um processo mede a matriz inteira. A distribuição e o cache local são opcionais e independentes.

Na [fila de merge do GitHub](v1.4/FILA.md), o executor precisa autorizar todos os autores e obter o commit temporário. Atualize os executores antes de ativar a fila. Cada regra mede a base e o SHA integrado pelo GitHub.

Para [verificar a proposta de um agente](v1.6/VERIFICACAO.md), configure um segundo executor em Docker com clone próprio, adaptador protegido e chave exclusiva. O titular solicita a medição no rascunho.

## Provar a correção do mesmo caso

Atualize o servidor e o executor juntos. O executor envia a impressão digital do adaptador e do modo de execução, além do pai direto de cada commit quando ele é único. Cada relatório do executor exige `adapter` com o SHA-256 em 64 caracteres hexadecimais minúsculos. Um relatório sem essa identificação ou com valor e erro simultâneos recebe HTTP 422 e pode ser reenviado enquanto a reserva estiver válida. Use a mesma imagem, o mesmo adaptador e ao menos o número de repetições da falha original. Para tornar a imagem reproduzível, fixe seu digest em `CP_DOCKER_IMAGE`.

O servidor exige a mesma base, a ordem dos participantes e uma medição posterior à última falha. Um PR pode avançar dentro do mesmo repositório. Em agendamentos por SHA, commits iguais e filhos diretos são reconhecidos. Para um rebase ou squash com correspondência um a um, o titular informa a execução aprovada em **Validar correção**, abre **Revisar commits após rebase ou squash**, confere as duas listas e registra a justificativa. A revisão não encerra o caso. Volte ao caso e vincule a prova.

Se a base avançou ou um participante foi absorvido por outro, repita a matriz na base original com as mudanças separadas. Não deduza integração pelo nome das branches. Uma matriz parcial ou instável não comprova a correção. Em importações sem commits, a correspondência exige os mesmos nomes e a mesma ordem. Essa evidência continua manual e jamais substitui a exigência de um executor.

## Testar o fluxo com o exemplo

1. Na raiz do código do Counter, rode `npm ci --ignore-scripts` e `node example/create.mjs demo-git`. Escolha uma pasta nova. O exemplo cria um repositório Git sintético. Não execute o adaptador dentro do clone principal.
2. No painel, crie um projeto e em **Regras** cadastre `Débito por geração`, entrada `{"total":1200}`, unidade `tokens`, referência `1200`. Aprove a regra.
3. Em **Executor**, gere a chave exclusiva. Copie `.env.worker.example` para `.env.worker` na máquina de testes e configure os valores da tabela. A chave é exibida uma vez. Não a coloque em argumentos de comandos, logs ou no clone dos PRs.
4. Na máquina do executor, instale Docker com suporte a containers Linux e baixe a imagem com `docker pull node:24-alpine`. Ela já inclui o utilitário `timeout`. Execute `npm run worker` na pasta do Counter. O processo continua consultando a fila. Para um único trabalho já agendado, use `npm run worker -- --once`.
5. Obtenha os hashes no terminal e copie a primeira linha como base e as cinco seguintes como mudanças no agendamento manual. Use um hash completo por linha. Depois de cada hash, você pode escrever um espaço e o nome do agente.

```sh
git -C demo-git rev-parse main stream router ledger batch model
```

6. Em **Execuções**, confira a divergência A+B+C e clique em **Proteger caso**. Agora repita com `ledger-fix` no lugar de `ledger`. Abra a execução aprovada, copie seu ID e use **Validar correção** no caso anterior.

```sh
git -C demo-git rev-parse main stream router ledger-fix batch model
```

## Variáveis da máquina

| Variável | Uso |
| --- | --- |
| `CP_URL` | Origem HTTPS do servidor. Em desenvolvimento pode ser `http://localhost:8080` |
| `CP_KEY` | Chave iniciada por `cp_` emitida no projeto |
| `CP_REPO` | Caminho absoluto do clone de teste. No exemplo é a pasta `demo-git` |
| `CP_ADAPTER` | Caminho absoluto de um arquivo ESM de confiança fora do clone. No exemplo é `example/adapter.mjs` |
| `CP_REPEAT` | 1 a 5 repetições por estado. Padrão 2 |
| `CP_DOCKER_IMAGE` | Imagem local, padrão `node:24-alpine`. Para uso contínuo, fixe uma imagem revisada por digest |
| `CP_GITHUB_REPO` | Para trabalhos de PR, nome exato do repositório autorizado no formato `proprietário/repositório` |
| `CP_DISTRIBUTE` | Use `1` em todos os executores do projeto para reservar um estado de cada vez |
| `CP_REPLAY` | Use `1` para habilitar a [reprodução de incidentes com estado](v1.5/REPRODUCAO.md). Exige Docker local e a imagem `pgvector/pgvector:pg17`. O padrão é desativado. |
| `CP_ARTIFACT_DIR` | Diretório privado fora do clone. Sem esse caminho o cache fica desligado |
| `CP_ARTIFACT_TTL_SECONDS`, `CP_ARTIFACT_MAX_BYTES` | Validade e teto dos pacotes Git por projeto e servidor. Padrões de uma hora e 128 MiB |
| `CP_AUTHORS` | Para PRs, logins confiáveis separados por vírgula. Qualquer autor do lote fora da lista interrompe o trabalho |
| `CP_FETCH` | `0` usa apenas commits já disponíveis. `1` permite buscar hashes no `origin` do GitHub conferido contra o repositório vinculado |
| `CP_MODE` | Docker por padrão. `local-trusted` executa código diretamente na máquina. Reserve esse modo para dados e código sintéticos ou totalmente revisados |

## Contrato do adaptador

O processo de teste roda na raiz da cópia de trabalho em `/workspace`. O adaptador é montado em `/adapter.mjs` e lê o JSON pela entrada padrão. Ele carrega o código a partir de `process.cwd()`. No formato original, imprime apenas um inteiro em stdout. Use uma saída diferente de zero se não for possível medir. O resultado esperado fica fora da entrada. Consulte o [adaptador de exemplo](../example/adapter.mjs).

O [contrato v2](v1.2/CONTRATOS.md) admite inteiro, booleano, JSON e [sequências de eventos](v1.2/EVENTOS.md). Ele usa uma mensagem com revisão tanto na entrada como na saída. Atualize o executor e o adaptador antes de aprovar uma regra v2.

A máquina requer Git e Node.js 24. Para PRs privados, configure o clone com acesso de leitura externo ao container e sem credenciais na URL. Mantenha a chave do executor separada. Use um adaptador autocontido e uma imagem com todas as dependências necessárias. A medição usa sistema de arquivos somente leitura, `/tmp` temporário, rede desativada, UID 1000, 384 MB, 1 CPU, até 64 processos e prazo de 18 segundos por invocação. O daemon Docker precisa enxergar os caminhos locais do clone temporário e do adaptador. Não use Docker remoto sem volumes correspondentes.

A cópia de trabalho não instala pacotes, clona submódulos ou prepara bancos. Git, preparação das cópias e busca opcional de commits ocorrem no host. Use máquina descartável sem dados alheios, atualize o Git e revise autores e código. Um container isolado não torna seguro executar código desconhecido. Não hospede o executor junto dos segredos do app web.

A reserva de trabalho tem prazo de 30 minutos com renovação ao iniciar cada regra e a cada cinco minutos durante a medição. Envios repetidos do mesmo resultado são deduplicados. Depois de três reservas expiradas, a próxima consulta encerra o trabalho com erro. Revogar a chave impede novas entregas com ela. O cancelamento invalida o resultado pendente. Interrompa a máquina se precisar parar imediatamente uma medição já iniciada. Em produção, execute o processo sob supervisão com reinício após falha de rede.

## Adaptadores de referência v2

O [guia dos quatro adaptadores](../adapters/README.md) mostra como preparar as imagens fixadas, compilar sem rede e comparar o mesmo corpus em Node.js, Python, Go e Rust. O seletor opcional fica na máquina do executor.
