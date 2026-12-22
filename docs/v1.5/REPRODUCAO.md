# Reproduzir um incidente com estado

Use um [incidente do projeto](INCIDENTES.md) para confirmar uma hipótese de esquema ou de dados. O titular autoriza uma versão imutável da semente e das migrações. O executor repete o cenário duas vezes em instâncias novas de PostgreSQL 17 e verifica a volta de cada migração. O deploy e o instante de observação identificam a origem. O ensaio mede o plano declarado e não executa o código do commit nem altera Checks ou regressões protegidas.

## Habilitar o executor

1. Configure o [executor do projeto](../EXECUTOR.md) e use HTTPS para o servidor. Configure `ENCRYPTION_KEY` com 64 dígitos hexadecimais no processo web. Mantenha a chave fora da máquina de ensaio.
2. Em uma máquina isolada com Docker local para Linux, baixe uma imagem de confiança usando `docker pull pgvector/pgvector:pg17`. Confira a procedência da imagem antes de habilitar o recurso. Os executores que podem substituir um ao outro precisam do mesmo ID de imagem.
3. Em `.env.worker`, use `CP_MODE=docker` e `CP_REPLAY=1`. Inicie `npm run worker`. A opção vem desativada e é incompatível com `local-trusted`. Executores sem essa capacidade continuam atendendo à fila comum. O executor habilitado continua exigindo a configuração normal para os trabalhos de Git.

Cada pedido consome uma análise da cota do projeto, incluindo as duas repetições. Se houver uma sequência menor que preserve a falha, o executor também a mede duas vezes para [proteger o incidente](PROTECAO.md). São até quatro instâncias descartáveis em sequência, com a mesma imagem e o mesmo relógio. Atualize o servidor antes dos executores para que a API reconheça os resultados reduzidos. A fila usa a mesma reserva renovável dos demais ensaios e um ID de pedido para impedir consumo duplicado em reenvios. A repetição não usa o cache de Git. A imagem fica fixada pelo ID local na primeira reserva. Se a reserva vencer, um executor com a mesma imagem pode reiniciar o ensaio completo.

Se o projeto tiver executores com imagens diferentes, cada um recebe o trabalho mais antigo que puder reservar. Uma reprodução vinculada a outra imagem permanece na fila com a posição e o número de tentativas originais. O executor pode pegar um ensaio Git ou uma nova reprodução enquanto espera. Se restarem apenas reproduções de outra imagem, o modo contínuo volta a consultar em oito segundos e `--once` informa a incompatibilidade. Para retomar uma versão pendente, inicie um executor com o ID original antes de a fonte expirar.

## Reproduzir, corrigir e conferir

1. Em **Integrações → Incidentes → Abrir incidentes**, escolha **Preparar reprodução** no incidente. Prepare os dados fora do Counter. Substitua nomes de tabelas e colunas por aliases e remova identificadores, segredos, valores pessoais e valores raros que possam identificar alguém. Nunca use um dump real. A validação de formato não consegue detectar um dado pessoal codificado como número.
2. Cole o plano a seguir, confira a autorização e selecione **Autorizar versão**. Ao revisar o exemplo, observe que a migração cria `c3` e a consulta espera `c2`.
3. Clique em **Reproduzir** na versão desejada e confirme. Abra **Executor** e atualize o painel após o processamento. O primeiro ensaio deve indicar coluna ausente com retorno integral.
4. Prepare uma nova versão para o mesmo incidente. Troque `c3` por `c2` tanto em `up` quanto em `down` e mantenha a consulta original. Autorize e agende. As duas repetições devem confirmar a consulta e restaurar o estado inicial.
5. Abra **Diferenças por migração**. Neste exemplo duas linhas mudam na ida e duas na volta. Como controle negativo, deixe `down` vazio em uma terceira versão. A consulta continuará correta, mas a coluna adicional impedirá a aprovação.

```json
{
  "format": "counter/replay/1",
  "kind": "synthetic",
  "tables": [
    { "table": "t1", "columns": ["c1"], "rows": [[1], [2]] }
  ],
  "migrations": [
    {
      "up": [{ "op": "add", "table": "t1", "column": "c3", "value": "clock" }],
      "down": [{ "op": "drop", "table": "t1", "column": "c3" }]
    }
  ],
  "probe": { "table": "t1", "column": "c2", "expected": ["clock", "clock"] }
}
```

## Formato e limites

| Campo | Regra |
| --- | --- |
| `kind` | `synthetic` para dados inventados ou `redacted` para um instantâneo minimizado e já anonimizado. Ambos exigem autorização explícita do titular. |
| `tables` | De uma a quatro tabelas com nomes de `t1` a `t4`. Cada tabela começa com uma a 16 colunas distintas de `c1` a `c16`. |
| `rows` | Ao menos uma linha por tabela e até 128 no total. Use um valor por coluna, na mesma ordem. Aceita `null` ou inteiros entre −999999 e 999999. |
| `migrations` | De uma a oito migrações. De uma a oito operações em `up` e de zero a oito em `down`. A volta ocorre da última migração até a primeira, seguindo a ordem interna de cada lista. |
| Operações | `add` adiciona uma coluna e inicializa todas as linhas com `value`. `set` substitui todas as linhas da coluna por `value`. `drop` remove a coluna. `rename` usa `to` para o novo alias. Todas precisam de `table` e `column`. |
| `probe` | Compara uma coluna após as migrações com um valor esperado por linha, respeitando a ordem inicial. `expected` e `value` aceitam ainda `"clock"`, o instante do incidente em milissegundos Unix. |

O formato `counter/replay/1` cobre colunas inteiras anuláveis, renomeação, adição, remoção e preenchimento. SQL livre, outras expressões, entrada de arquivos, alterações de cardinalidade, índices e restrições de negócio estão fora desse formato. Para [simular concorrência, reentregas e webhooks fora de ordem](ENTREGAS.md), escolha **Simular entregas** no mesmo incidente. Cada formato usa seu próprio plano. O relógio virtual vale para as operações declaradas. O sistema operacional mantém o relógio real para impor os prazos.

## Como interpretar a evidência

A cada etapa, o PostgreSQL registra temporariamente a ordem e os nomes das colunas, os nulos e os valores de cada linha. O contador mede linhas diferentes entre o início e o fim da etapa, inclusive mudanças de esquema. Uma migração que altera e restaura um valor na mesma etapa pode ter diferença líquida zero. Cada volta precisa reproduzir o estado imediatamente anterior à ida correspondente.

O executor retorna apenas o resultado da consulta, contagens e indicadores de restauração. A API confere a versão, a reserva e a disponibilidade da fonte. Exige duas repetições iguais e confere de forma independente se um sucesso é compatível com o plano. Resultados divergentes ficam inconclusivos. Uma consulta diferente, coluna ausente ou perda de reversibilidade reprova o ensaio. Timeout e falhas de infraestrutura não geram aprovação. As diferenças registradas incluem as operações e os aliases, sem os valores de entrada.

## Isolamento, descarte e reversão

- O servidor cifra a fonte com vínculo ao projeto, ao ID e à revisão. Há até 20 versões ativas por projeto. Depois da autorização, a listagem exibe metadados. Guarde o modelo seguro localmente para preparar uma correção.
- Somente o executor habilitado e autenticado do projeto recebe a fonte durante a reserva. Ele deve ser confiável. O segredo do executor fica fora do container. Nenhuma credencial ou conexão do banco da aplicação é usada pelo cenário.
- Cada repetição cria um container novo com rede desativada, raiz somente leitura, armazenamento em memória, uma CPU, 384 MiB e até 64 processos. Não há montagem do clone, do adaptador ou do socket do Docker. O PostgreSQL aceita apenas o usuário local pelo socket privado. O executor envia o SQL gerado por entrada padrão. O prazo por instrução é de cinco segundos, com limites adicionais de 25 segundos no container e 30 segundos no processo externo.
- A transação termina em `ROLLBACK`. O Docker remove o container ao sair e o executor força a remoção em caso de timeout. Uma interrupção do daemon exige conferir os containers `counter-replay-` na máquina isolada. A disponibilidade do daemon é necessária para confirmar a limpeza.
- A autorização vence em até 24 horas ou quando o incidente expira, o que ocorrer primeiro. A API recusa fontes vencidas imediatamente. A limpeza ocorre na consulta de incidentes, na autorização, na inicialização e a cada hora. **Descartar** apaga a fonte cifrada e cancela os trabalhos pendentes. Uma tentativa já entregue pode terminar localmente até o prazo, mas não pode renovar a reserva nem publicar um novo resultado. O resumo sanitizado do trabalho e a auditoria permanecem. Backups seguem a política da instalação.
- Para reverter, suspenda os novos agendamentos, descarte as fontes pelo painel e aguarde os containers terminarem. Desative `CP_REPLAY` e atualize os executores e o servidor para a versão anterior. Não há migração do banco persistente do Counter.

## Verificação reproduzível

Use Node.js 24 na raiz do repositório com as dependências instaladas. Para incluir os testes reais, configure `CP_TEST_POSTGRES` com um PostgreSQL descartável com pgvector. O teste Docker usa a distribuição do commit atual e verifica o descarte após interromper uma consulta longa.

```sh
node --test --test-concurrency=1 test/replay.test.mjs
docker pull pgvector/pgvector:pg17
CP_TEST_DOCKER=1 node --test --test-name-pattern="Execução local · #54" test/platform.test.mjs
npm test
npm run smoke
```
