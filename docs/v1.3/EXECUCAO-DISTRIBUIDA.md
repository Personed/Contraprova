# Execução distribuída por estado

Um trabalho representa uma análise de um projeto. Em modo distribuído, cada reserva cobre uma combinação do [plano de cobertura](COBERTURA.md) e todas as regras que precisam medi-la. O servidor publica uma execução por regra somente após receber o conjunto previsto. Um executor sozinho pode concluir o mesmo trabalho.

## Ativar

Atualize primeiro o servidor e depois os [executores](../EXECUTOR.md). Deixe a fila anterior terminar. Em cada máquina autorizada, use o mesmo projeto e o mesmo adaptador, com o clone atualizado, a mesma imagem, versões de Git e Node, arquitetura, modo de execução e número de repetições. Confira os autores autorizados e rode `node --env-file=.env.worker worker.mjs --check` antes de iniciar os processos.

```dotenv
CP_DISTRIBUTE=1
CP_ARTIFACT_DIR=/srv/counter-cache
CP_ARTIFACT_TTL_SECONDS=3600
CP_ARTIFACT_MAX_BYTES=134217728
```

Execute `npm run worker` em cada máquina. O primeiro processo a reservar um trabalho novo escolhe entre a matriz inteira, padrão com `CP_DISTRIBUTE=0`, e estados individuais. Evite misturar modos. Um executor antigo ou com ambiente diferente recebe indicação de incompatibilidade ao tentar continuar uma partição. Um trabalho já iniciado como matriz inteira continua nesse formato.

Em **Executor → Fila e resultados**, acompanhe os estados concluídos e as preparações reutilizadas. A contagem total de estados pode crescer na segunda rodada. O tempo de preparação e o de medição somam o trabalho dos executores. Em paralelo, esses valores podem superar a duração observada no relógio.

## Reservas e recuperação

- O executor informa `protocol: 1`, `coverage: 1`, `states: 1` e a identidade do ambiente em `POST /api/runner/claim`. A primeira reserva fixa o adaptador, as repetições e a identidade de execução. Os demais processos precisam coincidir.
- O servidor mantém a entrada FIFO original por projeto. O índice do trabalho aponta para o próximo estado livre ou o primeiro vencimento. A seleção e a atualização da reserva ocorrem na mesma transação, inclusive entre duas conexões PostgreSQL.
- Cada resposta inclui o projeto, a máscara, a revisão do lote e uma reserva exclusiva. A revisão vincula o trabalho à base, aos participantes ordenados, à geração do Check, ao plano, à especificação, às regras com suas entradas e ao ambiente. Preserve `id`, `mask`, `revision` e `lease` ao renovar e concluir.
- A reserva dura 30 minutos. O processo renova no início de cada lote de regras e a cada cinco minutos. Se um nó cair, o estado volta a ficar disponível ao vencer. Um erro explícito do processo libera o estado imediatamente. O terceiro erro ou a terceira expiração do mesmo estado encerra o trabalho com erro. Uma medição inconclusiva permanece na matriz.
- O servidor aceita uma linha por regra reservada. Confere os commits, os pais, o adaptador, a regra, o contrato e a identidade da reserva. Uma entrega incompatível com a revisão recebe HTTP 409. Uma linha fora do estado recebe HTTP 422. O reenvio idêntico de uma entrega aceita recupera o estado do trabalho sem duplicar o resultado.
- A expansão de pares e trios começa depois da primeira rodada completa. Cada estado adicional inclui apenas as regras que o selecionaram. A ordem publicada segue o plano de cada regra, independentemente da ordem de entrega. As lacunas impedem que uma amostra seja aceita como prova de correção.
- **Cancelar** invalida todas as reservas e descarta fragmentos. A mudança de geração do Check também descarta o trabalho em voo. Uma medição local já iniciada pode continuar até a próxima renovação ou entrega. Para interrompê-la imediatamente, pare o processo na máquina correspondente.

Em `--once` o executor continua buscando estados livres do mesmo trabalho. Com reservas pendentes em outro nó ele pode terminar antes da consolidação. A saída 1 sinaliza ausência de aprovação ao final da participação local. A saída 2 sinaliza erro de execução ou entrega. Confira o veredito final no painel.

## Cota e repetição do pedido

O agendamento debita uma análise do espaço. Estados, renovações, expansão e recuperação não consomem novas análises. Para repetir `POST /api/job` após perder a resposta, envie o mesmo `requestId` e os mesmos dados. A chave aceita de 8 a 80 letras ASCII, dígitos, traços ou sublinhados. O painel gera a chave e a mantém nas novas tentativas do mesmo formulário. Use uma chave nova para um novo ensaio.

O registro da chave fica no projeto e é gravado junto com a cobrança e o trabalho. Reutilizá-la com outro pedido recebe HTTP 409. Clientes sem chave continuam criando um trabalho a cada envio. Para o GitHub App, a geração do Check continua controlando o agendamento único.

## Artefatos locais

Sem `CP_ARTIFACT_DIR`, o cache fica desligado. Quando habilitado, use um diretório privado do executor, fora do clone e em disco local. O diretório pode conter código privado. Processos confiáveis no mesmo host podem usar o mesmo caminho. Cada combinação de origem do servidor e projeto tem um banco SQLite separado.

A chave inclui a base, os commits ativos em ordem, a imagem local resolvida pelo Docker ou o modo local de teste, a versão do Git e do Node, o sistema, a arquitetura, o adaptador, as repetições e as opções de execução. A base isolada dispensa preparação de merge. Para os demais estados, o executor guarda um pacote dos objetos acrescentados pelo Git antes de executar o adaptador. Cada uso reconstrói uma árvore descartável e repete as medições. Nenhuma saída do teste entra no cache.

| Controle | Padrão e limite |
| --- | --- |
| `CP_ARTIFACT_TTL_SECONDS` | 3.600 segundos, de 1 a 604.800. O acesso não renova a validade |
| `CP_ARTIFACT_MAX_BYTES` | 128 MiB por projeto e origem, de 1 byte a 1 GiB. Cada pacote ocupa no máximo 16 MiB |
| `CP_REUSE_TREE` | Mantém a opção de compartilhar uma árvore somente leitura entre regras de um mesmo estado no Docker |

A expiração ocorre no acesso. Ao exceder o teto, saem primeiro os pacotes mais antigos. O limite mede os bytes dos pacotes. Reserve espaço adicional para índices, transações SQLite e árvores temporárias. O executor verifica o resumo do pacote e o índice Git na leitura. Um pacote vencido, indisponível ou corrompido leva a uma nova preparação. O cache não substitui o clone local nem dispensa a verificação dos commits e dos autores.

## Reproduzir e reverter

Com Node 24 e dependências instaladas, rode `node --test --test-name-pattern="#48" test/distribution.test.mjs test/platform.test.mjs`. Os testes usam repositórios sintéticos, simulam perda de um nó depois da reserva, comparam uma matriz serial a duas execuções concorrentes e verificam a cobrança, o isolamento e a expiração. Para disputar reservas com duas conexões, defina `CP_TEST_POSTGRES` em um banco descartável com pgvector. Para testar o pacote no Docker, baixe `node:24-alpine` e execute `CP_TEST_DOCKER=1 node --test --test-name-pattern="#48" test/platform.test.mjs`.

Para desativar, interrompa novos agendamentos e conclua ou cancele trabalhos distribuídos em curso. Pare os processos, ajuste `CP_DISTRIBUTE=0` e remova `CP_ARTIFACT_DIR`. Reinicie os executores. Depois de parar todos os processos que usam o diretório, os arquivos de cache podem ser removidos sem perder as matrizes publicadas. Para retornar à versão anterior, restaure servidor e executores juntos na revisão `71bdffa` com a fila vazia. O armazenamento continua usando os registros existentes de `cp_items`. A revisão anterior não deduplica novos pedidos por `requestId`.
