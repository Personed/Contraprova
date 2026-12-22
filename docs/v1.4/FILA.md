# Fila de merge e revisão no GitHub

O Check **Counter** de uma fila mede a base e o commit integrado criado pelo GitHub. Um grupo com dois PRs exige duas medições por regra, uma da base e outra do grupo. As análises dos PRs continuam disponíveis para investigar interações. Para estudar diferentes ordens ou retiradas, consulte [sequências](SEQUENCIAS.md) e [reversões](REVERSOES.md).

## Preparar uma instalação

1. Siga o [vínculo do GitHub App](../INTEGRACOES.md#github-app). Mantenha leitura de Contents, Metadata e Pull requests, escrita em Checks e os eventos Pull request e Push.
2. Atualize primeiro os [executores](../EXECUTOR.md). Configure `CP_GITHUB_REPO` e inclua todos os autores permitidos em `CP_AUTHORS`. Confira se o clone pode obter os commits temporários. Com `CP_FETCH=1` o executor confere o endereço de `origin` e busca os SHAs pelo repositório autorizado.
3. Atualize o servidor. Aprove pelo menos uma regra e vincule um executor. A fila exige uma execução completa, mesmo que a política dos PRs aceite apenas auditoria ou aprove o PR individual.
4. Selecione as permissões e os eventos da tabela. Confirme a autorização na instalação. Em **Integrações**, use o diagnóstico do GitHub App para conferir a base e os recursos habilitados. O diagnóstico verifica a configuração do aplicativo. A validação do grupo acontece quando o evento chega.
5. Em um repositório de teste, confira o Check da fila com dois PRs internos antes de torná-lo obrigatório nas regras da branch. Ativar a fila e definir os Checks obrigatórios são decisões do administrador do repositório.

| Recurso | Configuração adicional | Comportamento |
| --- | --- | --- |
| [Grupos de merge](https://docs.github.com/en/webhooks/webhook-events-and-payloads#merge_group) | Leitura de **Merge queues** e evento **Merge group** | `checks_requested` solicita a medição. O serviço também trata retirada de PR, exclusão da referência temporária e `destroyed` quando recebido. Assine **Delete** para receber exclusões como evento separado. |
| [Repetir análise](https://docs.github.com/en/rest/checks/runs) | Evento **Check run** | O botão aparece no Check concluído. A ação `counter-rerun` e o evento `rerequested` exigem autorização atual. |
| [Comentário no PR](https://docs.github.com/en/rest/issues/comments) | Escrita em **Pull requests** ou **Issues** | O app atualiza uma mensagem para o PR alvo e outra para a fila, se aplicável. Conceda escrita apenas quando quiser comentários. |

O serviço confere a assinatura, o repositório e a instalação vinculados, atualiza a leitura das permissões a cada tarefa e usa um token limitado ao repositório. A repetição exige que o aplicativo, o identificador externo, o ID do Check e o SHA correspondam ao lote atual. O autor da solicitação precisa ser uma pessoa com o mesmo ID e login devolvidos pela [consulta de permissão](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user) e acesso de escrita, manutenção ou administração. A repetição autorizada cria uma geração e consome uma análise. Uma reserva ainda em andamento permanece intacta.

Enquanto consulta a permissão, o Counter agrupa cliques do mesmo usuário no mesmo Check. Um pedido sem permissão deixa os demais revisores livres para solicitar a repetição. Se dois revisores autorizados pedirem a mesma repetição, o servidor confere a geração dentro da transação e inicia uma única análise.

## Conferir a composição

O evento contém a referência temporária `refs/heads/gh-readonly-queue/<base>/…` e os dois SHAs. O servidor lê as referências e consulta as [entradas da fila](https://docs.github.com/en/graphql/reference/pulls#mergequeueentry) por GraphQL. Ele exige uma única correspondência entre `headCommit.oid` e o SHA temporário. Considera as posições contíguas até essa entrada e guarda, na ordem, o identificador de cada entrada, número do PR, autor e revisão. Cada PR precisa estar aberto, pronto para revisão e pertencer ao repositório e à base vinculados. O último é o alvo do comentário da fila.

O protocolo do executor anuncia `mergeGroup: 1` ao reservar o trabalho. Um executor antigo recebe `incompatible` sem gastar a tentativa. O executor confere a ancestralidade no Git e autoriza todos os autores. Abre árvores descartáveis diretamente nos dois commits, sem outro merge e sem reutilização de artefatos. O servidor valida o relatório contra a reserva. A ordem de seleção por risco e a amostragem do projeto permanecem específicas dos ensaios com PRs separados.

Antes de publicar e após enviar um sucesso, o serviço relê a fila e as referências. Confere também a geração, regras, política e resultado registrado. Uma saída ou mudança invalida a reserva e agenda a retirada do Check antigo com `action_required`. Uma resposta tardia só pode atualizar o ID daquela geração. Uma nova entrada, mesmo com o mesmo SHA, exige outra medição. O identificador de entrega é guardado por 30 dias. Um novo aviso da mesma ponta provoca uma conferência que só gasta cota se a composição mudou.

Um push da referência temporária pode chegar atrasado ou depois de uma entrega perdida. Se o SHA anterior do push divergir do registrado, o serviço confere a referência e as entradas da fila, inclusive quando o GitHub recria a referência com o mesmo SHA. Se outro aviso chegar durante a leitura, o serviço descarta a resposta antiga e consulta novamente. Uma composição idêntica mantém o Check e a cota. Quando a referência aponta para outro commit, o Check perde a validade e o novo grupo aguarda o respectivo `checks_requested`.

O comentário contém o estado, o prefixo do SHA e o link do Check. A mensagem tem um marcador por instalação, repositório, projeto, PR e tipo de análise. Se o envio perder a resposta ou o GitHub devolver 404 ao editar um comentário, o serviço procura o marcador em comentários do próprio app. Só recria a mensagem depois de concluir a busca sem encontrar uma cópia do app. Em uma falha temporária de edição, tenta atualizar o mesmo ID. As anotações com arquivo e linha seguem na criação do Check, sem copiar o patch. O resumo inicial lista até oito achados. O painel guarda até 40.

## Limites e recuperação

- A consulta cobre as primeiras 100 entradas. Uma correspondência ausente ou ambígua, entradas externas ou incompletas e referências divergentes impedem a aprovação. Compare a referência temporária com a base e a leitura da fila antes de solicitar outro grupo.
- A comparação lê até 300 arquivos. Ao atingir o limite, o Counter registra uma pendência adicional porque a resposta pode estar truncada. A política de bloqueio da auditoria determina o efeito no resultado.
- Falhas de comunicação admitem até três tentativas por tarefa. A busca do comentário examina até três páginas de 100 itens. Se não puder confirmar a autoria ou terminar a leitura, confira o Check. Uma falha do comentário fica separada da medição.
- A atualização no GitHub e a confirmação no banco são operações distintas. Durante uma indisponibilidade, o estado remoto pode demorar a refletir uma retirada. Se a escrita for revogada ou as tentativas se esgotarem, interrompa o merge, revise o log e a instalação e solicite nova entrada na fila. Confirme o SHA e o estado do novo Check.
- O teste automatizado usa Git local e simula o aplicativo e as respostas REST e GraphQL. A homologação com uma fila real depende da instalação e das regras do repositório. Não há envio de diffs da fila para geração de cenários por IA.

## Reproduzir

Use Node.js 24 e Git na raiz do projeto.

```sh
npm ci --ignore-scripts
node --test --test-concurrency=1 test/merge-queue.test.mjs test/checks.test.mjs
```

Para cobrir duas réplicas, configure `CP_TEST_POSTGRES` com um banco descartável com pgvector, como no CI. O ensaio usa entregas assinadas sintéticas. Na primeira composição, duas entregas produzem um Check e um consumo. Após a troca de ponta, o relatório da reserva anterior é recusado. Ao remover e recolocar a mesma ponta, confirme um novo identificador e o Check anterior desatualizado. O ensaio também executa `worker.mjs --once` nos modos serial e distribuído, com um adaptador que só aceita os dois SHAs esperados.

Os testes também simulam a perda do primeiro de dois pushes, a reentrada durante uma consulta GraphQL e pedidos simultâneos de repetição. Para os comentários, simulam a exclusão da mensagem, uma cópia do marcador por outro app, a perda da resposta ao recriar e uma falha HTTP 503 na edição.

## Reverter

Pause novas entradas, remova os grupos de teste e aguarde o processamento de cancelamentos, retiradas e comentários. Confira os Checks no GitHub. Restaure a configuração anterior da fila e dos eventos, preservando as proteções dos PRs. Depois de esvaziar a fila do Counter, restaure o servidor e, por último, os executores. Não há alteração de esquema. O histórico de evidências pode ser mantido. A versão anterior não interpreta tarefas de grupos ainda ativos.
