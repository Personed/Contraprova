# Ensaiar reversões parciais

Uma entrega pode passar na versão completa e falhar ao retirar uma das mudanças. No exemplo do Counter, D consolida os eventos e mascara uma cobrança duplicada em C. Retirar D sozinho faz a cobrança subir de 1.200 para 2.500 tokens.

## Reproduzir no Git

Na raiz do Counter, com Node.js 24 e Git, use um diretório novo e nomes de saída livres. O repositório de exemplo é sintético. As letras seguem a ordem dos argumentos no fim do comando. A corresponde a `stream`, B a `router`, C a `ledger`, D a `batch` e E a `model`.

```sh
node example/create.mjs demo-reversao
node cli.mjs --repo demo-reversao --base main --probe example/probe.mjs --expected 1200 --unit tokens --order ABDCE --rollback D --rollback DC --rollback CD --out original.json stream router ledger batch model
```

A entrega A → B → D → C → E mantém 1.200 em cada etapa. O comando termina com código 1, pois a matriz e dois planos contêm divergências. Substitua C pela correção e repita o ensaio. O segundo comando termina com código 0.

```sh
node cli.mjs --repo demo-reversao --base main --probe example/probe.mjs --expected 1200 --unit tokens --order ABDCE --rollback D --rollback DC --rollback CD --out corrigido.json stream router ledger-fix batch model
```

| Retirada | Mudanças que devem ficar | Tokens após cada retirada com C original | Tokens com C corrigido |
| --- | --- | --- | --- |
| D | A+B+C+E | **2.500** | 1.200 |
| D → C | A+B+E | **2.500** → 1.200 | 1.200 → 1.200 |
| C → D | A+B+E | 1.200 → 1.200 | 1.200 → 1.200 |

Em **Laboratório**, importe cada JSON e abra **Planos de reversão**. Selecione o objetivo **Retirar C+D**. Retirar C primeiro atende a esse objetivo sem expor a cobrança incorreta. Se C precisar permanecer, escolha **Retirar D**. Com a regra original, nenhum dos caminhos medidos atende a esse objetivo sem falhar. Corrija C e ensaie a retirada novamente.

O exemplo incluído no laboratório também mede a entrega A → B → C → D → E. Essa entrega já falha na entrada de C. Mesmo que as retiradas passem, o plano completo segue reprovado.

## Escolher planos e limites

- Repita `--order` para comparar entregas e `--rollback` para comparar retiradas. Cada retirada contém uma ou mais letras maiúsculas distintas da entrega. O Counter ensaia cada combinação de entrega e retirada solicitada. Com `--rollback` e sem `--order`, usa a seleção [automática de entregas](SEQUENCIAS.md). Sem `--rollback`, não há reversões.
- Use `--irreversible BD` junto com uma retirada para impedir que os merges B e D sejam revertidos. A restrição é declarada pelo operador. Um plano que chega a uma dessas mudanças para antes do comando e conserva as medições anteriores. A ferramenta não detecta migrações irreversíveis por conta própria.
- A chamada local `scanBatch` aceita `orders: ['ABDCE']`, `rollbacks: ['D', 'DC', 'CD']` e, opcionalmente, `irreversible: 'B'`. Uma tarefa distribuída de estado único não tem o histórico necessário.
- O custo adicional de cada plano é de até uma medição por letra retirada, multiplicada pelas repetições da regra. O tempo de comparação soma a entrega e a retirada. A execução reutiliza a mesma entrega entre planos. Somar os tempos de comparação contaria essa entrega mais de uma vez.

## Como conferir cada etapa

O Counter fixa os commits de origem antes da matriz. Cada plano começa em uma árvore de trabalho descartável no commit final da entrega. Para cada letra, `git revert --no-edit -m 1` recebe o SHA do merge criado para aquela mudança. O primeiro pai representa a entrega antes do merge. Cada reversão bem-sucedida gera um novo commit, medido em uma cópia separada. O próximo revert parte desse commit. O teste local exige código confiável e um ambiente sem segredos.

Os botões de inclusão abrem a evidência do merge. Os de retirada mostram o merge alvo, o commit da reversão, a árvore, a leitura anterior, a nova medição e a previsão da matriz. Em `original.json`, `#/sequences/0/rollbacks/1/steps/0` aponta para a retirada de D no plano D → C. A máscara representa o conjunto pretendido após a etapa. Reverter um merge pode produzir conteúdo diferente de remontar esse conjunto na matriz.

| Marcador | Consequência |
| --- | --- |
| `conflict` ou `revert` | O Git encontrou um conflito ou não conseguiu aplicar a reversão. Só esse caminho para. |
| `irreversible` | O operador proibiu retirar a mudança. Nenhum revert é executado para ela. |
| `not_merged` | Pelo menos uma mudança já estava integrada e ficou sem merge independente. A atribuição por letra é ambígua e as retiradas dessa entrega ficam inconclusivas. |
| `blocked` | A entrega ou uma retirada anterior não produziu o commit necessário. |
| Erro do teste, instabilidade ou perfil incompatível | A etapa fica sem resultado confiável. Se o commit existir, o próximo revert ainda pode ser medido. |

O laboratório agrupa os planos pelo conjunto que deve permanecer. Uma recomendação exige que a base, todos os merges e todas as retiradas passem. Entre planos aprovados para o mesmo objetivo, a menor duração local vem primeiro. Uma alternativa que muda a ordem da entrega precisa ser ensaiada a partir da base. Se nenhuma opção passar, prepare uma correção direta e repita a medição.

A CLI retorna 2 para base inválida, erro ou medição ausente. Com medições completas, retorna 1 diante de qualquer divergência e 0 quando tudo passa. Uma etapa final aprovada não apaga uma falha intermediária. A matriz permanece independente para os Checks, as regressões e a cobertura.

## Evidência e reversão da funcionalidade

O relatório guarda as retiradas em `sequences[].rollbacks`. A importação valida a ordem, as máscaras, o alvo e a sequência de bloqueios e recalcula os resultados. A origem do arquivo continua sob responsabilidade de quem o forneceu. Os commits temporários são descartados. Preserve o código, os commits de entrada, o teste e o ambiente para repetir o ensaio. O limite de importação é de 50.000 bytes por relatório de projeto e 256 KiB no laboratório local.

O ensaio cobre arquivos e histórico Git. Bancos, filas, configurações externas e efeitos persistentes exigem um plano operacional próprio. Para verificar a implementação, rode os testes com conflitos, restrições, contratos estruturados e navegação.

```sh
node --test test/rollbacks.test.mjs test/events.test.mjs
npm run check:browser
```

Para manter só os ensaios de entrega, remova `--rollback` e `--irreversible` e preserve `--order`. Relatórios anteriores continuam válidos. Para voltar à versão anterior do produto, preserve os JSONs originais e restaure CLI, painel, laboratório, servidor e executor em conjunto. Versões anteriores podem rejeitar os campos de reversão. Não há migração de banco.
