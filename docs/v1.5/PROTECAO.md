# Do incidente à correção comprovada

O titular pode transformar uma [simulação de entregas](ENTREGAS.md) ou um [ensaio de migrações](REPRODUCAO.md) em uma regra do projeto. A simulação identifica um comportamento. Para comprovar a correção no código, o [executor](../EXECUTOR.md) precisa medir o projeto em três revisões Git.

## Preparar a regra

1. Em **Executor**, localize uma reprodução com a mesma falha nas duas repetições. Confira a primeira divergência e o prazo da fonte. O tempo até a reprodução vai da observação do incidente à conclusão desse ensaio, inclui a espera na fila e aparece em milissegundos.
2. Selecione **Proteger incidente**. Quando o projeto reconhece o SHA do deploy, o campo já vem preenchido e fica bloqueado. Caso contrário, identifique o commit que introduziu o defeito e informe seu SHA completo.
3. Escolha **Criar rascunho**. Pedidos repetidos para a mesma execução retornam a mesma regra. Em **Regras**, confira a origem, o commit, a versão da fonte e a entrada JSON. Prepare o adaptador antes de selecionar **Aprovar**. A aprovação disponibiliza a regra nos próximos ensaios do projeto, inclusive quando todas as regras estão selecionadas.
4. Mantenha a fonte disponível até confirmar a prova. A autorização expira em até 24 horas, limitada pelo vencimento do [incidente](INCIDENTES.md). Criar a regra não prorroga esse prazo.

## O que o adaptador recebe

A entrada `counter/incident-case/1` contém o identificador da versão autorizada em `revision`. O adaptador lê a entrada pelo canal padrão, exercita o código do checkout e devolve um inteiro com a quantidade de desvios. O esperado é zero. Se o adaptador desconhecer o caso ou faltar algum dado necessário, ele deve encerrar com erro para deixar o resultado inconclusivo.

| Origem | Entrada para a medição |
| --- | --- |
| Entregas | `seed` e `steps` com o relógio virtual, ações, tentativas, aliases e barreiras da sequência reduzida. Cada remoção de cópia preserva a primeira divergência e o executor confirma a redução duas vezes. A minimalidade é local. |
| Migrações | `probe` com os aliases de tabela e coluna. Cada item de `steps` agrupa as operações de uma ida ou volta na ordem executada. A operação contém tipo, tabela, coluna e eventual novo alias. O executor confirma a sequência original e, se conseguir reduzi-la, a sequência menor. A regra informa quantas operações ficaram. |

### Como o Counter reduz as migrações

O Counter tenta retirar migrações inteiras, operações e pares de ida e volta sobre a mesma coluna. Mantém a primeira linha divergente e o valor observado na consulta. Quando há perda na reversão, preserva a primeira etapa com perda, a diferença encontrada e o resultado de cada volta mantida. A busca é local e limitada a 256 tentativas. Ela conserva as linhas e a ordem dos passos restantes e pode deixar operações que só sairiam com uma combinação de remoções.

Por exemplo, se uma migração cria e apaga `c3` e outra sobrescreve `c2` duas vezes, a primeira migração e a escrita intermediária podem sair quando a última escrita ainda reproduz o mesmo erro em `c2`. O executor roda cada versão duas vezes em PostgreSQL isolado. A API compara as contagens e os resultados com o plano autorizado. Se o executor anterior mediu só a versão original e o plano permite redução, atualize o executor e repita o ensaio antes de criar a regra.

Os efeitos observados, as linhas do banco, os valores esperados da consulta e o conteúdo original do alerta ficam fora da entrada. O adaptador de migrações precisa de dados sintéticos locais compatíveis. Se o exemplo não reproduzir o defeito no checkout, a regra não terá uma prova de regressão. O servidor confia no executor do projeto para medir os commits e informar os pais Git.

## Medir e validar

Configure `CP_REPEAT=2` ou mais. Use a mesma configuração, repositório e adaptador durante a comparação. Selecione um único commit por ensaio e use a cobertura exaustiva.

| Etapa | Base | Commit medido | Resultado necessário |
| --- | --- | --- | --- |
| **Medir defeito** na regra aprovada | Pai do commit defeituoso | Commit registrado no rascunho | Zero na base e pelo menos um desvio na mudança |
| **Medir correção** na regressão aberta | Mesma base do ensaio anterior | Filho direto do commit defeituoso | Zero nos dois estados em um novo ensaio |
| Verificar reincidência após encerrar | Commit corrigido | Filho direto que reintroduz a falha | Nova divergência abre outro caso vinculado ao anterior |

Em **Execuções → Regressões → Validar correção**, confira os motivos das recusas. Selecione a prova elegível, compare o antes e o depois e confirme. O servidor confere novamente a fonte, a aprovação, os recibos das medições e a última ocorrência. A correção precisa ter pelo menos tantas repetições quanto a falha. Uma medição iniciada antes da última ocorrência não serve como prova. Um resultado reservado antes do encerramento não reabre o caso.

Ao agendar outra medição individual da mesma regra, base e correção no mesmo repositório e configuração, a prova anterior deixa de valer. A ordem de término dos executores não altera essa decisão. Se a tentativa mais recente ficar pendente, for cancelada, falhar ou resultar inconclusiva, obtenha uma nova medição válida. Antes de encerrar, o Counter confere os commits de ambas as execuções contra os respectivos relatórios e recibos.

Uma falha em outro commit, um ensaio com múltiplos participantes ou uma medição insuficiente ficam no histórico sem comprovar o incidente. Importação, mapeamento manual, troca de regra e descarte da regressão não encerram esse tipo de caso. Se a fonte vencer ou for descartada, a prova perde a elegibilidade e o caso continua aberto. Uma nova autorização inicia outro ciclo, sem substituir a versão histórica.

## Verificar e reverter

Use Node.js 24 com as dependências instaladas. Para incluir PostgreSQL, configure `CP_TEST_POSTGRES` para uma instância descartável com pgvector. O teste Git cria um repositório temporário, introduz escrita duplicada, corrige e reintroduz o defeito. Só o exemplo sintético usa `local-trusted`.

```sh
node --test --test-concurrency=1 test/incident-rules.test.mjs
npm test
npm run smoke
```

Para testar o ZIP do executor com Docker, use as imagens locais de Node 24 e PostgreSQL 17 indicadas abaixo. O teste executa uma migração sintética, aprova a regra reduzida, mede os commits, encerra o caso e comprova a reincidência.

```sh
docker pull node:24-alpine
docker pull pgvector/pgvector:pg17
CP_TEST_DOCKER=1 node --test --test-name-pattern="Execução local · #56" test/platform.test.mjs
```

Para suspender a proteção, interrompa os agendamentos, termine as verificações em andamento e arquive a regra. Descarte a fonte pelo painel se ela não for mais necessária. A regra e a evidência sanitizada permanecem no histórico. Antes de voltar à versão anterior do servidor, mantenha as regressões de incidentes sem alterações e bloqueie decisões sobre elas. Volte primeiro os executores e depois o servidor. A versão anterior à redução ignora tentativas posteriores da mesma correção e pode aceitar uma prova superada. Versões anteriores à proteção também deixam de conferir a fonte e o parentesco Git. Não há alteração no esquema do banco.
