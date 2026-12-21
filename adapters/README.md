# Adaptadores de referência do Counter

O executor usa o mesmo contrato externo em quatro linguagens. Os exemplos leem uma regra v2 de tipo `integer` pela entrada padrão. Recebem a versão, a revisão e a entrada `{"quantity":2}`. Multiplicam a quantidade inteira de 1 a 1.000 pelo preço em centavos de `unit-price.txt` na raiz da cópia Git. Retornam uma linha JSON com versão, revisão e valor ou erro. O executor verifica o envelope, a revisão, o formato e a repetibilidade.

## Preparar uma instalação

Use Node.js 24, Git e Docker com containers Linux. Execute os comandos a partir da raiz do repositório ou do pacote do worker em uma máquina dedicada. Mantenha a pasta do kit e a configuração fora do clone que será avaliado.

```sh
node adapters/kit.mjs prepare
node adapters/kit.mjs build
node adapters/kit.mjs test
```

Somente `prepare` usa a rede. Baixa as quatro imagens oficiais pelos identificadores SHA-256 de [runtimes.mjs](runtimes.mjs) e verifica o arquivo do pacote Rust `json` 0.12.4 antes de salvá-lo em `.build`. A compilação verifica o arquivo novamente e monta apenas o kit para leitura. Usa 2 CPUs, 1 GiB de RAM, 512 MiB temporários e 120 segundos por compilação. Os binários saem pelo stdout e ficam em `.build` na máquina de destino. O ZIP distribui os fontes.

Em `.env.worker` escolha uma linha da tabela, configure `CP_MODE=docker`, `CP_REPEAT=2` e use o caminho absoluto correspondente em `CP_ADAPTER`. Remova qualquer substituição de imagem por `CP_DOCKER_IMAGE`. Complete as variáveis de acesso do executor e rode `npm run worker -- --check` antes de consumir a fila.

| CP_RUNTIME | Instalação e caminho a partir da raiz | Atualização | Diagnóstico |
| --- | --- | --- | --- |
| node | Node 24.11.1, `adapters/adapter.mjs` | Atualize a imagem e o módulo ESM juntos | Verifique leitura do módulo, stdout JSON e ausência de logs extras |
| python | Python 3.13.9, `adapters/adapter.py` | Atualize a imagem e valide a biblioteca padrão com `-I -B` | Módulos do projeto e pacotes do usuário ficam fora do caminho de importação |
| go | Go 1.25.4, `adapters/.build/adapter-go` | Recompile na arquitetura do executor com CGO e downloads desativados | Confira memória, permissão de execução e dependências da biblioteca padrão |
| rust | Rust 1.85.0, `adapters/.build/adapter-rust` | Revise a versão e o checksum da dependência e recompile na mesma imagem | Confira o checksum, a arquitetura e a permissão do binário |

## Conferir o protocolo externo

Cada chamada recebe um único objeto JSON com três campos. O executor confere a identidade da regra. Os exemplos verificam o formato da mensagem antes de calcular. A revisão de 64 dígitos hexadecimais abaixo é sintética.

```json
{"version":2,"ruleRevision":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","input":{"quantity":2}}
```

| Entrada | Resultado do adaptador |
| --- | --- |
| Quantidade inteira de 1 a 1.000, inclusive | `value` em centavos. Com preço 600, as quantidades `2`, `2.0` e `2e0` produzem 1.200 |
| Quantidade ausente, fracionária, textual, booleana ou fora dos limites, ou arquivo de preço inválido | Uma resposta com `error` igual a `invalid_output` e a mesma revisão |
| Versão diferente do número 2, revisão fora de `[a-f0-9]{64}`, campo externo a mais ou ausente, mensagem truncada ou duas mensagens | Saída de processo 1 com stdout e stderr vazios. No executor, a falha de processo gera `probe` e deixa a medição inconclusiva |

O [corpus de protocolo](protocol-cases.mjs) fornece os textos originais pela entrada padrão. Assim, o teste preserva diferenças que uma nova serialização apagaria. As quatro imagens recebem os mesmos 22 casos, com o isolamento usado na medição. O kit verifica o código de saída, a resposta e a ausência de diagnósticos inesperados. O domínio dos exemplos é a quantidade inteira após leitura do JSON. Use chaves únicas e valores representáveis sem perda de precisão.

Na raiz do repositório, rode `node --test test/adapter-protocol.test.mjs` para verificar o adaptador Node.js sem Docker. Para conferir todas as linguagens, use as três etapas de preparação, compilação e teste do kit. Na CI, a etapa Docker extrai o ZIP do worker em um diretório temporário e executa o kit distribuído sem instalar dependências da aplicação nesse diretório.

## Validar e atualizar

O teste força um erro de compilação em cada compilador e exige `compile_error`. Falta de imagem, limite ou falha do Docker não contam como rejeição do fonte. Em seguida valida os 88 pares de linguagem e mensagem e compara 16 matrizes usando commits descartáveis e o executor real. A base de 600 centavos sempre resulta em 1.200. Cada candidato roda duas vezes por linguagem. Uma segunda linha de preço simula instabilidade de forma reproduzível pelo índice `COUNTER_REPETITION`, iniciado em zero.

| Arquivo do candidato | Valor ou erro de A | Matriz esperada |
| --- | --- | --- |
| 600 | 1200 | passed |
| 800 | 1600 | failed |
| 600 e 601 em linhas distintas | unstable | incomplete |
| x | invalid_output | incomplete |

O formato aceita uma ou duas linhas com 1 a 6 dígitos ASCII positivos, sem zeros iniciais, separadas por LF. Em produção use uma linha. Os exemplos cobrem esse domínio inteiro. Ajuste o adaptador e o corpus antes de ativar outros contratos. As medições usam Docker sem rede, diretórios somente para leitura, UID 1000, 64 processos, 1 CPU, 384 MiB de memória, 32 MiB em /tmp sem execução e 18 segundos por medição. Uma falha de processo aparece como medição inconclusiva. Preserve os logs do projeto apenas no ambiente autorizado.

Para atualizar, prepare um diretório novo, revise os identificadores e os fontes, execute as três etapas e confira os resultados do protocolo e das matrizes antes de trocar a configuração. Uma mudança de imagem ou adaptador muda sua identidade na evidência. Para reverter, pare o executor entre trabalhos e recupere o diretório e as imagens anteriores. Para voltar ao executor Node legado, remova `CP_RUNTIME`, restaure o adaptador e a imagem originais e repita o diagnóstico. Nenhuma migração de banco é necessária.
