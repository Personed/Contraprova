# Verificação independente de uma correção

O titular pode medir um [rascunho de correção](PROPOSTAS.md) com um segundo executor. O Check **Counter / Verificação independente** vale para o commit do rascunho. O PR continua em rascunho e o caso original permanece aberto. A integração e a [validação da correção do caso](../EXECUTOR.md#provar-a-correção-do-mesmo-caso) continuam sob responsabilidade do projeto.

## Preparar o segundo executor

1. Atualize o servidor, o painel e o executor para a mesma versão. Use Node 24, PostgreSQL com pgvector e o [GitHub App](../INTEGRACOES.md) da proposta, com acesso de leitura ao conteúdo e aos PRs e escrita em Checks. Mantenha a fila e os webhooks ativos.
2. Separe uma máquina controlada pelo projeto com Git, Docker e um clone próprio. O autor da proposta e o executor comum não devem ter acesso à máquina, às credenciais, ao adaptador ou à imagem. Revise o adaptador e os testes fora do clone. Use um adaptador autônomo que não delegue as asserções ao código da proposta.
3. Copie [o exemplo de configuração](../../.env.worker.example) para um arquivo privado `.env.worker` fora do repositório avaliado. Configure `CP_URL`, `CP_PROJECT`, `CP_REPO`, `CP_GITHUB_REPO` e os autores permitidos em `CP_AUTHORS`. Use `CP_FETCH=1` com `origin` do GitHub e acesso de leitura ou disponibilize todos os commits no clone. Inclua o novo commit do rascunho.
4. Com `CP_MODE=docker`, aponte `CP_ADAPTER` para o arquivo protegido. Use os mesmos bytes e a mesma referência de imagem da medição original em `CP_DOCKER_IMAGE` ou `CP_RUNTIME`. Prefira uma referência por digest desde a prova original. Baixe a imagem antes de emitir a chave.

Execute no diretório do executor, ajustando o caminho do arquivo de configuração.

```sh
node --env-file=.env.worker worker.mjs --verification-profile
```

Em **Integrações → GitHub → Configurar verificador**, o titular fixa os dois identificadores exibidos. `image` é o ID local da imagem Docker. `adapter` identifica os bytes do adaptador e a referência do ambiente. Copie a chave de uso exclusivo para `CP_KEY` no segundo executor. Ela só aparece na emissão. Guarde-a como segredo e mantenha as outras chaves em seus respectivos executores.

```sh
node --env-file=.env.worker worker.mjs --check
node --env-file=.env.worker worker.mjs
```

A chave `cpv_` só permite consultar o vínculo, reservar a verificação e entregar medições para esse projeto. O diagnóstico não reserva trabalho. A reserva confere os identificadores fixados. O servidor guarda o resumo da chave. O isolamento depende do controle da máquina e da chave pelo projeto. O protocolo não atesta o hardware nem detecta um operador que compartilhe a chave ou falsifique medições no próprio verificador.

## Solicitar e conferir a prova

Após publicar o rascunho, o agente pode devolver a [reserva do caso](TRANSFERENCIA.md). Mantenha ativa a política de propostas. Em **Integrações → GitHub → Verificação independente**, confira o commit e use **Verificar correção · 1 análise**. Solicitações simultâneas para a mesma proposta e chave consomem uma única análise da cota. A reserva vale até o prazo da política. Se o processo for perdido, revogue a chave, confira se ainda há tempo, emita uma nova e solicite outra análise.

O servidor recupera a geração do Check, a prova original, a base, a ordem dos commits, as versões de todas as regras aprovadas e o número de repetições. A publicação da proposta fixa o pai, a árvore, o arquivo e o resumo do conteúdo aprovado. O verificador confere os objetos Git e aceita somente a alteração desse arquivo. Mede em Docker pelo ID local, com cópia privada do adaptador, sem cache de artefatos, distribuição ou reutilização de árvores entre regras.

| Rodada | Evidência exigida |
| --- | --- |
| Controle | A regra original volta a falhar na combinação mínima. A base e os subconjuntos próprios passam. |
| Mínimo corrigido | Substituir apenas o participante escolhido pelo commit da proposta. Todos os estados passam. |
| Matriz completa | Manter a ordem original de todos os participantes com a mesma substituição. Medir todas as combinações para cada regra aprovada, inclusive as vizinhas. |

O servidor analisa os relatórios. Uma falha medida na correção ou em uma vizinha reprova a proposta. Controle inconclusivo, estado desconhecido, cobertura parcial, contrato divergente ou evidência ausente exigem revisão humana. O executor limita os relatórios em conjunto a menos de 1.699.000 bytes. Rascunhos anteriores sem a origem e a árvore registradas exigem revisão humana. Para obter uma prova nova, gere outra proposta a partir de um caso válido.

Use **Atualizar resultado** e confira o Check do rascunho. A entrega com `--once` só confirma o envio. Antes e depois de publicar sucesso, o serviço relê a base, os PRs, o commit, o diff e a referência no GitHub. Se houver divergência ou perda de confirmação, tenta substituir o resultado por revisão obrigatória. O GitHub e o PostgreSQL não compartilham uma transação. Um sucesso pode ficar visível até a compensação. Se o aplicativo perder acesso, confira o SHA e o estado do Check no GitHub antes de integrar a mudança.

Em **Últimas verificações**, o titular pode conferir até dez recibos recentes do vínculo, incluindo revisão, commits, árvore, regras, ambiente, resumos dos relatórios disponíveis e resultado publicado. A invalidação posterior é registrada separadamente. O Check e o histórico não exibem código, entradas, valores medidos ou segredos. Alterar a base, os participantes, as regras ou a branch do rascunho pode invalidar a prova. Revise de novo qualquer revisão alterada.

## Testar e reverter

Use Node 24 e `CP_TEST_POSTGRES` apontando para um PostgreSQL descartável com `vector` habilitado. Sem a variável, os testes de integração são pulados. Os [testes da verificação](../../test/verification.test.mjs) usam PostgreSQL, HTTP local, painel em JSDOM e GitHub simulado. O [teste do executor](../../test/platform.test.mjs) cria commits reais e, com Docker habilitado, mede a falha e a correção com um servidor HTTP local. Nenhum deles precisa de chaves de produção.

```sh
node --test --test-concurrency=1 --test-name-pattern="#60" test/verification.test.mjs test/platform.test.mjs
docker pull node:24-alpine
CP_TEST_DOCKER=1 node --test --test-name-pattern="#60" test/platform.test.mjs
npm test
npm run smoke
```

Na revisão, confira a rejeição do falso conserto e da regressão lateral, a adulteração de teste, a mudança de HEAD durante o sucesso e a perda da resposta do GitHub. O controle positivo com dois participantes e duas regras mede 12 estados e gera quatro resumos de relatório. O simulador não valida as permissões de uma instalação real.

Para reverter, use **Revogar verificador**, pare o segundo executor e retire a chave do ambiente. Confira a invalidação no GitHub. Para voltar à versão anterior, use também **Interromper propostas**, aguarde a [limpeza dos rascunhos](PROPOSTAS.md) e restaure servidor, painel e executor juntos. Os registros ficam em `cp_items` no PostgreSQL existente. Não há migração de esquema.
