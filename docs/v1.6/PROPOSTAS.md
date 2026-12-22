# Propostas de correção em branches temporárias

O titular pode autorizar um agente a **propor uma troca literal em um arquivo de aplicação**. O agente envia os trechos pelo MCP e o titular revisa a proposta no Counter. Somente uma aprovação explícita cria uma branch e um PR de rascunho no GitHub. A opção começa desativada em cada projeto.

## Antes de ativar

1. Use Node 24, PostgreSQL com pgvector, `ENCRYPTION_KEY` e um [GitHub App vinculado](../INTEGRACOES.md). Mantenha o adaptador e a verificação sob controle independente do código avaliado. Não inclua arquivos que definam resultados, regras, limites ou o executor na lista de edição.
2. Verifique as proteções do repositório e os workflows de `push` e `pull_request`. Uma branch do próprio repositório pode iniciar CI mesmo com PR em rascunho. Restrinja segredos e permissões, isole código não confiável e desabilite automações de merge para `counter/fix-*`. Reserve esse prefixo para o aplicativo.
3. Apenas para publicar e recolher propostas, o aplicativo precisa de escrita em **Contents** e **Pull requests**. A credencial temporária de publicação pede esses dois escopos para o ID de um único repositório. O agente não a recebe. Os Checks normais pedem apenas leitura de conteúdo.
4. Em **Integrações → Agentes e MCP**, emita uma credencial **Receber caso**. Em **Integrações → GitHub → Configurar propostas**, escolha o destinatário, os caminhos e os limites. Confira o repositório no título e marque o consentimento. Essa permissão vale para a credencial escolhida e para o vínculo e a base atuais.

| Limite | Comportamento |
| --- | --- |
| Arquivos | De 1 a 8 caminhos exatos sob `src/` ou `app/`. Uma troca por proposta, até 4.096 bytes em cada trecho. |
| Tentativas | De 1 a 5 por autorização. Recusa e falha de publicação consomem a tentativa. Uma proposta em andamento por projeto. |
| Custo | De 0 a 100.000 centavos de real acumulados. Zero só permite propostas de custo declarado zero. |
| Prazo | De 1 a 60 minutos, limitado pela validade do token. A aprovação também exige reserva ativa até a publicação. |

O valor informado pelo agente é uma declaração. O Counter não mede a fatura externa, não chama um modelo para escrever a proposta e não cobra pela publicação. Defina o teto real no provedor do agente. A reprodução anterior continua consumindo a cota da [transferência](TRANSFERENCIA.md).

## Propor e revisar

Transfira um caso de uma análise de PR pelo [fluxo da #58](TRANSFERENCIA.md). O destinatário deve obter `reproduced` e conservar a reserva até a publicação. A ferramenta `propose_fix_v1` aparece em `tools/list` apenas para o destinatário habilitado. Se o cliente mantém uma lista em cache, solicite a descoberta novamente.

O exemplo usa `uri`, `readCase` e `tool` do guia de transferência. O agente já deve ter acesso legítimo ao código do commit e conhecer o caminho autorizado. O MCP não fornece um leitor do repositório. Em um mínimo com vários participantes, escolha um deles pelo SHA completo. O primeiro elemento de `commits` é a base e não pode ser escolhido.

```js
const current = await readCase()
if (current.status !== 'reproduced') throw Error('Aguarde a reprodução do caso.')
const receipt = await tool('propose_fix_v1', {
  uri,
  head: current.commits[1],
  path: 'src/total.js',
  before: 'return previous + total',
  after: 'return total',
  costCents: 0,
})
```

- `pending` indica que o titular pode revisar. O recibo traz `id`, `digest` e `status`. Uma chamada idêntica com a proposta ativa devolve o mesmo identificador. Uma chamada concorrente diferente não substitui a primeira.
- Em **Integrações → GitHub**, clique em **Atualizar**. Confira o PR participante, o SHA, o arquivo, os dois trechos, o custo e o prazo. Recuse alterações que enfraqueçam a verificação ou introduzam código indevido. Use **Aprovar e abrir rascunho** para autorizar exatamente o ID e o resumo exibidos.
- O servidor verifica novamente a credencial, a reserva, a ocorrência, a revisão da regra, a geração do Check, os limites e o vínculo. Exige PR interno aberto, fora de rascunho, com o mesmo SHA e a mesma base. Uma análise manual, um fork ou um commit agregado da fila de merge não tem autorização.
- O Counter exige um blob UTF-8 regular de até 128 KiB e uma única ocorrência exata. Recusa links, executáveis, árvores truncadas, testes, arquivos ligados a regras e nomes reservados. A triagem inclui linhas completas com sinais de asserções ou de desativação de testes. As verificações por nome e texto têm limites e podem recusar código legítimo ou não reconhecer um verificador particular do projeto.
- O commit tem um único pai, o SHA do participante escolhido. O Counter cria uma referência nova `counter/fix-<id>` e abre um **rascunho destinado à branch desse participante**. O diff anexa a correção. O corpo informa os identificadores e a validade. O serviço não atualiza a referência do participante nem a base, não solicita merge e não encerra a regressão.
- Após a publicação, devolva a reserva com `release_case_v1`. Verifique a correção e os outros participantes antes de integrar qualquer mudança. A verificação independente da [#60](https://github.com/Personed/Counter/issues/60) permanece separada.

Os trechos ficam cifrados enquanto pendentes. O servidor os remove da política ao aprovar, recusar ou interromper. A atividade guarda identificadores e decisões. Uma publicação envia o arquivo resultante ao GitHub. Não envie segredos ou dados pessoais. A remoção de uma branch não apaga objetos Git, notificações ou registros externos.

## Interrupção e reversão

1. Clique em **Interromper propostas** antes de desconectar o GitHub ou retirar permissões. A troca ou revogação do token autorizado também interrompe a política. A validade é conferida no banco e independe da execução da fila de limpeza.
2. Uma chamada externa já enviada pode terminar. O serviço revalida a autorização antes de cada escrita e registra a limpeza antes de criar a referência. Ele não repete automaticamente a publicação após perda de resposta.
3. No vencimento ou na interrupção, a fila do GitHub confere o vínculo, a proteção e o SHA. Fecha apenas o rascunho correspondente e remove a branch temporária intacta. Se quiser assumir a alteração, retire o PR do modo rascunho ou preserve o commit em outra branch antes do vencimento. O serviço preserva a branch se observar outro commit, proteção ou revisão humana que retirou o modo rascunho.
4. Se o vínculo mudou, houve concorrência com uma operação remota ou a integração ficou indisponível, confirme o resultado no GitHub e no histórico de atividade. A consulta do SHA e a remoção remota são chamadas separadas. Evite editar a branch durante a limpeza. Se necessário, encerre manualmente apenas o rascunho e a referência que ainda pertençam à proposta.
5. Para reverter a versão, interrompa as políticas, deixe a fila concluir e volte à revisão anterior do servidor e do painel. O registro usa `cp_items` no PostgreSQL existente. Não há alteração de esquema. Revogue as permissões adicionais que não forem usadas por outras funções.

## Validação reproduzível

Use Node 24 e `CP_TEST_POSTGRES` apontando para um PostgreSQL descartável com a extensão `vector`. Sem essa variável, os testes de integração são pulados. O [ensaio](../../test/repairs.test.mjs) usa um servidor HTTP local, clientes MCP, o painel em JSDOM e um simulador do GitHub App. Não altera instalações reais.

```sh
node --test --test-concurrency=1 test/repairs.test.mjs
npm test
npm run smoke
```

Revise os caminhos e métodos registrados no teste, a única tentativa entre duas conexões PostgreSQL, a recusa do terceiro agente, a expiração, as alterações de geração, a resposta perdida e o cancelamento durante a criação da referência. Os testes não certificam as regras de proteção e workflows de uma instalação real.
