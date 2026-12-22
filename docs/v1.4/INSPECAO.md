# Inspecionar uma entrega na CLI e no VS Code

No Check do GitHub, abra a revisão no Counter. Em **Inspecionar na CLI e no VS Code**, copie o comando da execução. O ID e o link identificam a medição exata mesmo depois de outra atualização da PR. A consulta usa os dados registrados no Counter e não dispara um Check, uma medição ou um consumo de cota.

## Consultar pela CLI

Use Node.js 24 na raiz do Counter. Configure `CP_URL` com a origem HTTPS do servidor, sem caminho, credenciais, parâmetros ou fragmento. Para testes locais também é aceito HTTP em `127.0.0.1`, `localhost` ou `[::1]`.

Em **Integrações → MCP · Agentes**, o titular pode emitir um token de leitura do projeto com validade curta. Injete-o em `CP_INSPECT_TOKEN` pelo gerenciador de segredos. Mantenha-o fora dos argumentos, do histórico do terminal e dos arquivos do repositório. Em Bash, para uma sessão interativa, digite o token no prompt oculto.

```sh
read -rs -p 'Token do projeto ' CP_INSPECT_TOKEN
export CP_INSPECT_TOKEN
node cli.mjs inspect pr:18
node cli.mjs inspect 0123456789abcdef01234567 --json
unset CP_INSPECT_TOKEN
```

Substitua as referências fictícias pelas do projeto. Use o ID para comparar duas consultas em momentos diferentes.

| Referência | Qual execução é aberta |
| --- | --- |
| ID de 24 caracteres hexadecimais ou `run:ID` | A execução indicada |
| Link completo da revisão | A execução sob `/#execucoes/PROJETO/ID` na origem configurada. O cliente confirma o projeto e o ID da resposta. |
| `pr:18` | A regra destacada pelo Check atual da PR. Se a nova geração ainda não tem medição, a consulta informa o conflito. |
| `case:ID` | A última ocorrência registrada do caso |
| `sha:SHA` | Uma única execução com esse commit entre a base e as pontas, inclusive o SHA integrado de um grupo da fila. Use 40 ou 64 caracteres hexadecimais minúsculos. Havendo várias execuções, escolha um ID. |

A CLI e o editor consultam `GET /api/inspect?ref=...` com autorização Bearer. O servidor confere o token `cpm_` e o projeto na mesma transação da leitura. A chave clássica, a chave do executor e o token global do MCP não concedem esse acesso. Uma sessão do painel com perfil de leitor também pode consultar a rota com o parâmetro `p` do projeto. O leitor mantém as restrições de escrita da conta.

## Conferir sem rede

Use **Baixar JSON** na revisão ou um relatório da CLI. Para gerar o exemplo com as ordens e retiradas, rode na raiz do repositório em um diretório sem o arquivo de saída.

```sh
node --input-type=module -e "import data from './web/demo.json' with { type: 'json' }; console.log(JSON.stringify(data[2]))" > entrega.json
node cli.mjs inspect --offline entrega.json
node cli.mjs inspect --offline entrega.json --json
```

O exemplo retorna 1. A entrega ABDCE passa. Retirar D antes de C aumenta o valor de 1.200 para 2.500 na primeira etapa. A alternativa CD preserva o objetivo e passa. Confira `#/sequences/0/rollbacks/1/steps/0` no relatório original.

O modo offline valida um relatório de até 1 MiB e recalcula os resultados localmente. Um arquivo baixado é uma cópia sob controle de quem o salvou. A revogação do acesso impede novas consultas e não apaga cópias existentes. O cliente não usa uma cópia antiga em caso de falha de rede ou expiração.

## Comparar duas entregas

Indique a entrega atual e passe a anterior em `--against`. Com `CP_URL` e `CP_INSPECT_TOKEN` configurados, compare a PR atual com o ID da medição anterior. Para repetir exatamente a mesma comparação, use dois IDs fixos.

```sh
node cli.mjs inspect pr:18 --against 0123456789abcdef01234567 --json
```

Para testar sem rede, use o arquivo `entrega.json` do exemplo anterior e gere a versão corrigida em um arquivo novo.

```sh
node --input-type=module -e "import data from './web/demo.json' with { type: 'json' }; console.log(JSON.stringify(data[3]))" > corrigido.json
node cli.mjs inspect --offline corrigido.json --against entrega.json
node cli.mjs inspect --offline corrigido.json --against entrega.json --json
```

O exemplo retorna 0 e mostra sete diferenças. Em `ABDCE/D/0`, a primeira retirada de D passou de 2.500 para 1.200. A chave `A+B+C` identifica uma combinação da matriz. Em `ABCDE/3`, o índice 3 identifica a terceira integração da sequência, cuja posição 0 é a base.

Confira se A, B e as demais posições correspondem às mesmas mudanças nos dois lados. O Counter alinha as posições pela combinação, pela ordem de entrega e pela retirada. Alterar apenas a ordem das linhas, os commits ou a duração não conta como diferença de medição. Um resultado entra na lista quando muda o valor escalar, o estado ou o motivo, ou quando uma etapa só existe de um lado.

Os dois relatórios precisam ter o mesmo tipo de medição, objetivo comparável e número de mudanças. O modo local também confere o nome da regra, a unidade, o contrato e o objetivo completo. No servidor, as duas leituras usam o mesmo acesso e projeto. Se os dois identificadores de regra ou as duas revisões forem conhecidos, eles precisam coincidir. Quando faltar a revisão da regra, confira a equivalência manualmente.

Com `--against --json`, o objeto `counter/comparison/1` contém `before` e `after` no formato de inspeção, além de `changes` com o caminho original de cada evidência e `null` no lado ausente. `sameBase` vale `null` se faltar um dos commits de base. `ruleVerified` indica se as duas revisões da regra foram informadas e coincidem. A comparação é feita sobre as medições projetadas. Valores estruturados privados ficam fora do resultado.

O código 3 indica que pelo menos uma das revisões está desatualizada. Em seguida, o código 2 indica uma base inválida ou medição incompleta em algum dos lados. Nos demais casos vale o resultado da entrega atual, 1 para divergência ou 0 para sucesso. Uma falha corrigida pode retornar 0 mesmo com diferenças. Se uma consulta falhar ou os relatórios forem incompatíveis, o comando retorna 2 com o erro de inspeção, sem resultado parcial.

## Comparar no VS Code

Use Node.js 24 e Git na raiz do Counter para gerar o instalador. Com o comando `code` disponível, instale o pacote e abra uma pasta confiável no VS Code 1.95 ou superior.

```sh
npm run editor:build
code --install-extension .data/editor/counter-review-0.1.0.vsix
```

Também é possível usar **Extensões → Instalar do VSIX**. Para preservar um pacote anterior, gere a próxima cópia em outra pasta com `npm run editor:build -- .data/editor-novo`.

Na paleta, selecione **Counter: Comparar entregas**. Escolha duas revisões do Counter ou dois relatórios locais. Informe primeiro a entrega anterior e depois a atual. A anterior aparece à esquerda e a atual à direita. Clique no lado desejado antes de abrir a revisão no painel ou preparar a reprodução.

### Inspecionar uma entrega

Os comandos de inspeção continuam disponíveis para comparar uma execução com o resultado esperado.

Para desenvolver a extensão sem instalar o VSIX, prepare uma pasta nova e abra a janela de desenvolvimento.

```sh
node scripts/editor.mjs
code --extensionDevelopmentPath="$PWD/dist/counter-vscode"
```

No PowerShell, use `code --extensionDevelopmentPath="$PWD/dist/counter-vscode"`. Para outra compilação, indique um novo diretório a `node scripts/editor.mjs` e ajuste o caminho no comando de abertura. A extensão requer VS Code 1.95 ou superior e uma pasta confiável.

1. Execute **Counter · Inspecionar entrega** na paleta. Use o mesmo ID ou link do painel. Se as variáveis de ambiente estiverem ausentes, informe a origem e o token no campo oculto da consulta. A extensão não grava o token.
2. Compare os valores esperados à esquerda e os medidos à direita. Para as sequências e retiradas, a coluna esquerda usa a previsão da matriz para o mesmo conjunto ativo. Confira os caminhos da evidência, os conflitos e as alternativas.
3. Com a comparação ativa, use **Abrir revisão no painel** ou **Ctrl+Alt+R** (**Cmd+Alt+R** no macOS). A revisão abre com a sessão do navegador. Para uma nova leitura, execute o comando de inspeção novamente.
4. Use **Conferir relatório offline** para abrir um arquivo local sem token. A extensão ignora links e comandos declarados no arquivo.
5. **Preparar reprodução** oferece a cópia de um comando da CLI para relatórios inteiros clássicos com commits, ordens e retiradas compatíveis. Confira os SHAs no clone, ajuste `--repo` e `--probe` para o repositório e o teste confiáveis e execute em ambiente isolado. A extensão não executa código do projeto. Para contratos estruturados, grupos da fila ou relatórios sem commits, use o executor apropriado ou confira a evidência offline.

## Interpretar a resposta

Para uma entrega, `--json` escreve um objeto `counter/inspection/1` na saída padrão. A resposta inclui `source`, `revision`, `reviewPath`, `freshness`, `commits`, `repeat`, `type`, `expected`, `matrix`, `sequences` e `plans`. A revisão identifica projeto, execução, regra, caso e Check quando disponíveis. As posições da evidência apontam para o relatório original. Dados estruturados ficam resumidos pelo veredito, motivo e métricas escalares. Nomes de branches, entradas, autores, eventos brutos e imagens ficam fora da projeção.

| Validade | Interpretação |
| --- | --- |
| `current` | A medição pertence à composição ativa conhecida pelo Counter no instante da consulta. O resultado da matriz e a política do Check são conceitos distintos. |
| `stale` | A composição, o vínculo ou a regra perdeu validade. O relatório anterior continua disponível para investigação. |
| `recorded` | Há uma medição histórica sem vínculo com um Check ativo. |
| `offline` | O estado remoto é desconhecido. A revisão e o link ficam nulos. |

O código de saída é 0 quando tudo passa, 1 se há divergência, 2 para base inválida, medições ausentes ou erro de consulta e 3 para revisão desatualizada. A desatualização tem precedência. Erros usam `error.code` e `error.message` no mesmo formato versionado. Os resultados da inspeção servem para revisão e não concedem aprovação de merge.

## Validar e reverter

```sh
node --test --test-concurrency=1 --test-name-pattern='#52' test/inspection.test.mjs test/merge-queue.test.mjs
```

Os testes usam dados sintéticos, Git em diretório descartável, um painel em JSDOM e os comandos da extensão com a API do editor simulada. Configure `CP_TEST_POSTGRES` para um banco descartável com pgvector para incluir autenticação, expiração, revogação e a comparação da mesma PR entre as três interfaces.

Para remover o VSIX, use `code --uninstall-extension personed.counter-review`. Se usou a janela de desenvolvimento, feche-a e remova a pasta gerada. Revogue os tokens criados para o teste. Para reverter apenas a comparação entre entregas, restaure a extensão e a CLI anteriores. A comparação não altera o servidor, o esquema do banco, o formato dos relatórios ou o protocolo do executor.
