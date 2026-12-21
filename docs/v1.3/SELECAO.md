# Seleção de PRs por risco de interação

O [GitHub App](../INTEGRACOES.md) escolhe um grupo por PR alvo. O alvo sempre ocupa a primeira vaga. Por padrão, o executor mede todas as combinações **do grupo escolhido**, incluindo a base isolada. O titular também pode escolher [cobertura por pares ou trios](COBERTURA.md) em grupos de quatro ou cinco PRs. Um resultado verde cobre o grupo nas condições da política de bloqueio. Outras combinações ficam sem medição.

## Configurar o grupo

Em **Integrações → IA e políticas → Políticas de revisão**, o titular pode combinar PRs internos prontos para revisão, abertos na mesma base. Com a combinação desligada, só o alvo participa.

| Campo | Efeito |
| --- | --- |
| Orçamento | De 1 a 5 PRs, incluindo o alvo. O padrão é 5. Com 3 participantes são 8 estados por regra. Com 5, são 32. |
| Fixar PRs | Reserve até quatro vagas, deixando uma para o alvo. Informe números separados por vírgulas, como `#5, 12`. |
| Excluir PRs | Retire até 100 números da escolha de vizinhas. Cada PR continua sujeito ao próprio Check quando for o alvo. |
| Justificativa | Informe em uma linha de até 160 caracteres por que usou as listas. O texto fica visível no projeto e na auditoria correspondente. Não inclua dados sensíveis. |

As listas valem para todo o projeto. Use cada número uma única vez. A ordem digitada é indiferente. Salvar uma mudança de política invalida os grupos acompanhados e pode consumir cota. A desconexão do repositório remove essa configuração.

O titular também pode enviar o campo `selection` ao salvar `POST /api/settings`, com a sessão e o projeto habituais.

```json
{
  "selection": {
    "budget": 3,
    "pinned": [5],
    "excluded": [7, 8],
    "reason": "Medir a correção do total junto com a mudança do carrinho"
  }
}
```

Nesse exemplo, para o alvo #1, o grupo começa com #1 e #5 se a #5 estiver elegível. A vaga restante vai para a candidata de maior prioridade fora da lista de exclusão.

## Entender a ordem

O servidor lê o alvo separadamente e considera a primeira página de até 100 PRs abertos na base configurada para as vagas automáticas. Uma página cheia aparece como parcial. Nesse caso, o servidor também consulta pelo número cada PR fixado que ficou fora da página, até quatro por leitura do grupo. A posição de um PR fixado na lista não altera sua prioridade.

Forks, rascunhos, PRs fechados e PRs de outra branch base ficam de fora. Uma fixação não permite incluir o commit da base ou repetir o mesmo commit. Entre PRs de mesmo SHA, a fixação precede o desempate pelo menor número. Uma fixação indisponível libera a vaga e aparece no resumo.

Quando há disputa por vagas, cada candidata é comparada ao alvo na ordem abaixo. Em cada linha vence a maior contagem. Só em caso de empate vale a próxima linha.

| Ordem | Sinal | O que entra na contagem |
| --- | --- | --- |
| 1 | Contratos | Regras aprovadas distintas atingidas pelas duas mudanças no [grafo de impacto](IMPACTO.md). |
| 2 | Recursos | Rotas, eventos e tabelas compartilhados, identificados por tipo e nome. |
| 3 | Histórico | Execuções do executor com ambos os PRs em um mesmo conjunto mínimo de falha, nas últimas 60 execuções do projeto. Conta uma vez por execução do mesmo repositório. |
| 4 | Arquivos | Caminhos alterados em comum, incluindo o nome anterior em renomeações. |

Persistindo o empate, o menor número de PR vence. As fixadas vêm antes das vagas automáticas. Se todas couberem, as vizinhas de cada grupo entram por número e o servidor só lê os arquivos das candidatas se precisar priorizar estados para uma amostra. O mesmo conjunto de entradas, índices, histórico e política gera o mesmo resultado em qualquer ordem da lista.

O grafo combina o índice da base com o de cada SHA quando disponíveis. Assim, uma remoção pode encontrar vínculos na base e uma adição pode encontrá-los no novo SHA. Importe os índices antes do evento que inicia a análise. O painel sinaliza vínculos incertos. Se o alvo não alcançar um contrato ou recurso indexado, restam histórico e caminhos de arquivos. Zero significa que nenhum sinal foi encontrado nos dados consultados. O traço identifica uma comparação dispensada.

Em **Auditoria → Como o grupo foi escolhido**, confira as contagens, o motivo por candidata e as exclusões. O Check expõe orçamento, número de estados, critérios dos participantes e números de PR fora da matriz. A justificativa livre do titular fica no Counter. Os patches das vizinhas são descartados, sem envio ao provedor de IA. A auditoria do diff continua restrita ao alvo.

## Vigência, custo e limites

- A auditoria lê até 300 arquivos do alvo. Havendo disputa ou amostragem, a seleção consulta até 100 arquivos por candidata comparada, com até quatro requisições simultâneas. Uma página cheia de arquivos da candidata gera aviso de possível leitura parcial. Se o GitHub informar mais arquivos do alvo do que os lidos, o Check e a auditoria sinalizam que a comparação de risco é parcial. Mudanças além dessas janelas podem passar despercebidas.
- Antes de consumir cota, o serviço reconfirma o grupo quando há comparação de risco ou consulta de fixações fora da página. Uma resposta 404 na consulta direta de uma fixação indica indisponibilidade. Erros transitórios do GitHub ou divergências de base e SHA exigem nova leitura. Uma tentativa interrompida nessa etapa não abre Check nem consome cota do Counter. As consultas usam a cota de API do GitHub App.
- A geração guarda os números e SHAs considerados, o orçamento e os sinais usados. Na publicação, o servidor reconfere a composição sem reclassificar o próprio resultado. Um push na base, uma alteração de política ou uma mudança na composição pode retirar um Check anterior e gerar novo ensaio. Isso inclui uma candidata anteriormente fora do grupo que ganhou um novo commit.
- O risco orienta a escolha. A política individual ou de lote continua determinando o bloqueio. O executor mantém as verificações de autoria. Trabalhos manuais conservam os SHAs indicados pelo titular.

## Reproduzir e reverter

Com Node 24 e as dependências instaladas, execute os testes com o GitHub App simulado.

```sh
node --test test/selection.test.mjs test/checks.test.mjs test/integrations.test.mjs
```

O lote sintético de oito PRs seleciona #1, #8, #7, #6 e #2. A #8 compartilha uma regra, a #7 um evento e a #6 um arquivo. A #2 desempata por número. O ensaio de página cheia coloca o alvo fora das cem candidatas e testa a troca de commit durante a leitura. A suíte inclui mudança de base, publicação e edição no painel. A variante PostgreSQL usa `CP_TEST_POSTGRES` em uma base descartável com pgvector.

No lote de 105 PRs, a #101 fixada conserva sua vaga mesmo fora da página. A #99 compartilha um evento com o alvo e ganha a vaga restante da #2, que só compartilha um arquivo. A ordem `[1, 101, 99]` se mantém ao inverter a página. Outro cenário coloca o alvo e as quatro fixadas fora da página e confere o teto de oito estados da amostra por pares. Se uma fixada virar rascunho durante a publicação de um sucesso, o Check anterior exige nova análise e o grupo é recalculado.

### Custo da consulta ao grafo

O Counter monta o grafo da base uma vez por seleção e usa uma busca em largura com todas as origens de cada PR. Cada revisão de uma candidata tem seu próprio grafo. A busca considera até oito etapas a partir de cada arquivo e preserva a preferência por evidência estática. O servidor descarta os grafos ao fim da seleção. A consulta de caminhos individuais continua disponível em **Impacto por revisão**.

O [benchmark de seleção](../../scripts/bench-selection.mjs) mede o cálculo local. Usa oito PRs com 100 caminhos alterados por PR e um índice sintético de 500 arquivos com 5.000 referências por revisão. O armazenamento e as respostas do GitHub são simulados em memória. Uma rodada de aquecimento precede cinco medições.

| Revisão | Medições em ms | Mediana |
| --- | --- | ---: |
| [8f402d6](https://github.com/Personed/Counter/commit/8f402d666080049f8860d91a5719f1f34b089ff8) | 2968, 2899, 2892, 2992, 2935 | 2935 ms |
| Busca conjunta | 49, 37, 29, 59, 30 | 37 ms |

Em Linux com Node.js 24.24.0, as duas versões selecionaram `[1, 2, 8, 3, 7]` e produziram o mesmo resumo SHA-256 de todas as decisões e pontuações. Os tempos variam por máquina e não incluem o executor, o banco ou a rede.

Para comparar em um clone com a revisão anterior disponível, faça a leitura dos dois diretórios com o mesmo script. Confira se o campo `digest` coincide antes de comparar `medianMs`.

```sh
git worktree add --detach ../counter-base-selecao 8f402d666080049f8860d91a5719f1f34b089ff8
node scripts/bench-selection.mjs ../counter-base-selecao
node scripts/bench-selection.mjs
git worktree remove ../counter-base-selecao
node --test test/impact.test.mjs test/selection.test.mjs test/coverage.test.mjs
```

### Reversão

Para voltar ao limite anterior de uma página também para as fixações, conclua ou cancele os trabalhos em trânsito e restaure o pacote web de [`776173e`](https://github.com/Personed/Counter/commit/776173ed250e5e5147e47fa2d5343ae1c4499b44). Reanalise os PRs afetados e confira as fixações indisponíveis. O ajuste dispensa migração de banco e atualização do executor.

Para desfazer somente a otimização, restaure o pacote web da revisão `8f402d6` ou reverta a alteração da busca conjunta. A seleção e o formato dos índices são compatíveis.

Para restringir o próximo ensaio ao alvo, desligue a combinação de PRs. Para voltar ao algoritmo anterior, limpe as listas, restaure o orçamento de cinco vagas e salve. Conclua ou cancele os trabalhos em trânsito antes de restaurar o pacote web da [revisão anterior](https://github.com/Personed/Counter/commit/6c22dea8b050a0c4ebf969216ee67ac81215f9d2). Solicite nova análise dos PRs em aberto. A reversão preserva as provas e os índices, sem migração de banco nem alteração do executor.
