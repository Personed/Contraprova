# Sugerir regras a partir dos testes

Em **Regras → Analisar testes → Escolher pasta**, selecione a raiz do repositório ou de um módulo. O titular e quem tem permissão de edição podem fazer essa análise. Use um navegador com seleção de diretório. Se a pasta não puder ser aberta, a criação manual continua disponível.

## Do teste à aprovação

1. Confira o caminho do teste, a linha, o manifesto e o motivo de cada sugestão. Abra **Itens para conferir** para ver conflitos. Em um monorepo, vale o manifesto da pasta ancestral mais próxima. Um manifesto incompatível nessa pasta impede que a análise herde outro da raiz.
2. Em **Revisar sugestão**, ajuste a entrada, o [contrato v2](CONTRATOS.md), o valor esperado e a unidade. Confira se o adaptador externo aceita esses campos. **Descartar** fecha a prévia sem gravar.
3. O destino inicial é **Criar regra independente**. Para propor uma troca, escolha a versão aprovada que deseja substituir. **Salvar para revisão** cria um rascunho. O executor continua usando as versões aprovadas.
4. Só o titular pode aprovar ou arquivar. Antes de aprovar uma troca, confira os casos afetados. Se a versão alvo perder a aprovação ou os casos mudarem, a API recusa a confirmação desatualizada. Arquivar o rascunho mantém a proteção atual.

## O que o navegador reconhece

| Adaptador sugerido | Manifestos | Exemplo de caminho | Exemplo de asserção |
| --- | --- | --- | --- |
| `CP_RUNTIME=node` | `package.json` | `cart.test.ts` | `expect(total(2)).toBe(1200)` |
| `CP_RUNTIME=python` | `pyproject.toml`, `pytest.ini`, `requirements.txt` | `test_cart.py` | `assert total(2) == 1200` |
| `CP_RUNTIME=go` | `go.mod` | `cart_test.go` | `if ready() != true { t.Fatal() }` |
| `CP_RUNTIME=rust` | `Cargo.toml` | `tests/cart.rs` | `assert_eq!(total(2), 1200);` |

Uma comparação simples, em uma linha, sugere igualdade exata de inteiro ou booleano. Quando há vários casos ou outras asserções, a proposta exige que o conjunto passe, com zero falhas. Um arquivo em uma pasta de testes sem nome convencional precisa declarar um caso de teste para gerar sugestão. Valores contraditórios para a mesma chamada, manifestos de linguagens diferentes no mesmo diretório e limites incompatíveis geram avisos. Nenhuma sugestão é aplicada automaticamente.

Um limite explícito como `assert p95_ms <= 120` sugere [p95 de até 120 ms](DESEMPENHO-E-VISUAL.md). Duas medições de aquecimento, pelo menos 20 amostras e dispersão máxima de 20% são parâmetros iniciais editáveis. Preencha `platform`, `runtime` e `machine` com o ambiente real para salvar esse contrato. Um tempo no título do teste não define um orçamento.

O assistente ignora comentários no fim da asserção e preserva a linha original. Por exemplo, `assert p95_ms <= 120  # ms` mantém o limite de 120 ms. Um `#` ou `//` dentro de um argumento entre aspas continua fazendo parte do argumento.

Ao encontrar uma marca explícita como `it.skip(...)`, `@pytest.mark.skip`, `t.Skip(...)` ou `#[ignore]`, o assistente envia o arquivo inteiro para **Itens para conferir**, mesmo quando há testes ativos nele. Revise esses casos manualmente. A análise usa padrões de texto e pode perder asserções complexas, literais multilinha ou condições dinâmicas que desativam um teste.

Eventos, capturas visuais e comparações JSON exigem configuração manual. A entrada inicial identifica o teste pelo caminho e, quando aplicável, pela linha. Adapte-a ao executor antes de aprovar. Os [adaptadores de referência](../../adapters/README.md) calculam preço por quantidade. Para medir outro comportamento, prepare e valide um adaptador confiável fora das branches avaliadas. O assistente mantém a configuração do executor e não executa testes nem instala dependências.

## Dados e repetição

O navegador lê localmente até 300 arquivos relevantes, com até 128 KiB por arquivo e 4 MiB no total. A análise ignora diretórios ocultos, dependências e saídas comuns de compilação. Se atingir um limite, selecione um módulo menor. Antes de salvar, confira também se os nomes dos arquivos e os valores de referência podem ser compartilhados com o projeto.

Ao salvar, o painel envia os campos da regra, o projeto, o destino escolhido e a origem declarada (`test`, `manifest`, `runtime`, `kind`, `line`). Os arquivos e a raiz local ficam no navegador. A API valida o formato da origem. Ela não verifica a existência do arquivo no Git. A origem explica a sugestão inicial mesmo que a regra tenha sido editada.

Use a mesma raiz nas próximas leituras. Cada caminho é relativo a ela. No mesmo projeto, uma nova leitura preserva a edição salva para o mesmo teste e destino. Dois envios concorrentes compartilham esse rascunho. A versão atual tem prioridade sobre uma revisão idêntica arquivada. Na ausência de uma versão atual, repetir uma proposta recusada recupera a revisão arquivada.

Se houver uma regra ativa e uma substituição pendente para o teste, **Ver regra** abre a regra ativa. Para recuperar o rascunho, escolha a mesma versão a substituir na prévia. Se houver apenas uma substituição pendente, use **Ver substituição pendente**. Nesse caso, tentar salvar uma proposta independente gera um aviso de conflito (HTTP 409) e preserva as duas versões.

## Verificação e reversão

Com Node.js 24 e as dependências do projeto instaladas, rode os testes focados e a suíte. O teste entre duas conexões usa `CP_TEST_POSTGRES` em um banco descartável com pgvector, como no CI.

```sh
node --test test/discovery.test.mjs
npm test
npm run smoke
```

Com Playwright e Chromium disponíveis, rode `npm run check:browser`. Se necessário, informe o executável em `COUNTER_CHROMIUM`. O teste abre uma pasta sintética em 390 e 1440 px, encontra dois testes, edita o valor de 1200 para 1400 e confirma um único envio ao salvar. O conteúdo dos arquivos e o nome da pasta temporária ficam fora da requisição.

Para desfazer uma decisão já aprovada, o titular pode arquivar uma regra independente ou propor uma nova versão da regra ativa com os valores anteriores e aprová-la após conferir os casos. Para retirar o assistente, restaure o pacote web da revisão anterior à [#44](https://github.com/Personed/Counter/issues/44) e confira o primeiro acesso. O recurso usa os registros existentes, sem migração de banco ou troca do executor. A reversão do pacote preserva o histórico e as decisões já tomadas.
