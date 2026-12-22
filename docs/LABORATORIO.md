# Laboratório e linha de comando

Na raiz do projeto, com Node.js 24 e Git instalados, abra o laboratório em `/lab` ou gere um HTML local com `node offline.mjs`. O HTML funciona sem conexão e lê relatórios no navegador. Para persistir dados em equipe, importe o JSON em **Execuções** no painel principal.

## Reproduzir a falha em Git

Em um diretório novo, rode o primeiro comando uma vez. Cada execução da CLI usa combinações de commits em cópias temporárias. O teste `example/probe.mjs` está fora das branches comparadas.

```shell
node example/create.mjs demo-git
node cli.mjs --repo demo-git --base main --probe example/probe.mjs --expected 1200 --unit tokens --rule "Débito por geração" --out antes.json stream router ledger batch model
node cli.mjs --repo demo-git --base main --probe example/probe.mjs --expected 1200 --unit tokens --rule "Débito por geração" --out depois.json stream router ledger-fix batch model
```

O primeiro ensaio termina com código 1 de propósito, porque duas combinações divergem. O segundo retorna 0. A CLI nunca substitui um arquivo de saída existente. Para repetir, escolha novos nomes. Importe cada JSON no painel ou execute `node resumo.mjs antes.json` para obter só os números.

| Mudança | Efeito no exemplo |
| --- | --- |
| A · stream | Envia leituras acumuladas de 400, 900 e 1.200 tokens. |
| B · router | Repassa leituras parciais e finais para a cobrança. |
| C · ledger | Trata cada leitura como um valor adicional. |
| D · batch | Consolida as leituras por geração e entrega apenas a última ao cálculo. |
| E · model | Anexa o nome do modelo. Não interfere nos valores. |

A cobrança deve considerar uma vez o total final de cada geração. Com A, B e C, o código desconta 400 + 900 + 1.200. D oculta o defeito quando está presente. A falha acontece em ABC e ABCE. A mudança E é irrelevante para esta entrada. Na correção, C guarda o maior acumulado recebido por geração e desconta só o acréscimo de 400, 500 e 300. Isso pressupõe totais cumulativos e crescentes. Eventos incrementais, estornos e correções de consumo exigem contratos próprios.

Dos 120 caminhos de ativação, 30 alcançam o defeito porque D entra depois de A, B e C. Ativar D antes de concluir esse trio evita o excesso medido. Depender de D deixa a regressão pronta para voltar caso a consolidação seja desligada. O ajuste durável corrige C. O botão **Trocar D por rastreamento** substitui a consolidação por uma mudança neutra e revela a falha até na versão completa.

## Testar um projeto com um agente de programação

Use o botão **Usar com IA** para copiar o prompt. O agente com acesso autorizado ao repositório propõe uma regra e escreve uma medição pequena. A CLI testa a regra. Um modelo não participa da decisão de passar ou falhar.

1. Selecione de uma a cinco branches independentes, de preferência com a mesma base. A CLI usa os commits locais, inclusive referências como `origin/feature` que já estejam disponíveis. Alterações ainda sem commit ficam de fora.
2. Defina uma entrada determinística e um número esperado com base no requisito. Exemplos incluem um evento por geração, zero débitos após cancelamento e uma tarefa registrada após duas entregas do mesmo webhook. Para um teste booleano, use 1 para verdadeiro e 0 para falso.
3. Crie um script Node fora das branches. Carregue a versão do projeto a partir de `process.cwd()`, como em `example/probe.mjs`. Imprima só o inteiro observado. Se o app não puder ser medido, encerre com erro. Não leia o nome ou o identificador da branch para calcular a resposta.
4. Rode a CLI como no exemplo, com as referências e a regra do seu projeto. Use `--repeat 2` ou mais para sinalizar variações. Os processos de uma mesma combinação compartilham a pasta temporária. Restaure o estado inicial a cada medição.
5. Reproduza a menor combinação e guarde o teste como regressão. Verifique se uma correção passa pelo mesmo critério com a mesma entrada.

**Limite de confiança.** Use somente código e testes revisados em um ambiente descartável sem segredos. A CLI local executa o teste com as permissões do processo. A pasta Git temporária separa os arquivos de trabalho e não isola rede, variáveis ou sistema operacional. Não conecte um executor com credenciais a PRs desconhecidos. A CLI não instala dependências, não inicializa submódulos e não prepara bancos. Para testes que precisam dessas etapas, use uma infraestrutura de testes apropriada. O produto atual atende melhor funções pequenas e serviços com dependências simuladas.

### Como interpretar o resultado

- Código 0 indica que todos os estados passaram. Código 1 indica divergência mensurada com base válida e matriz completa. Código 2 indica erro, base inválida ou medição inconclusiva. Um conflito textual, falha do teste e instabilidade recebem marcadores distintos.
- A decisão de abrir uma regressão usa a comparação com a base. `failed-base` preserva o problema no histórico e mantém o código 2 da CLI. Se o conjunto completo passar, o campo `comparison` do resumo indica `base-failed-final-passed`. Use a versão corrigida como nova base para testar as outras mudanças de forma independente.
- Um conjunto mínimo é um grupo que divergiu e cujas partes próprias passaram, inclusive a base. Pode haver vários. A análise considera inclusive os casos em que uma mudança posterior esconde uma falha anterior.
- Para cinco branches, há 32 subconjuntos contando a base. O Git combina cada subconjunto na ordem dos argumentos. Simular as 120 ordens pela tabela pressupõe que o resultado dependa apenas do conjunto ativo.
- Para conferir essa premissa, inclua `--order auto` ou repita `--order ABDCE --order ABCDE` no primeiro ensaio. A CLI executa os merges de cada sequência escolhida e mede novamente a base e cada etapa. Uma falha intermediária continua contando mesmo se a etapa seguinte passar. O [guia de sequências](v1.4/SEQUENCIAS.md) explica a classificação, o custo e os vínculos com a matriz.
- Para [ensaiar reversões](v1.4/REVERSOES.md), acrescente `--rollback D --rollback DC --rollback CD`. Cada plano começa na entrega completa. A CLI executa um `git revert` por letra e mede o resultado em outra cópia. Use `--irreversible D` para impedir a retirada de D. Uma etapa bloqueada deixa o plano sem aprovação e a CLI retorna 2.
- Migrações de banco, efeitos persistentes, intervalos entre entregas e concorrência ainda exigem testes próprios em infraestrutura descartável.
- Um teste aprovado verifica apenas sua regra e entrada. O custo das medições cresce como 2 elevado ao número de branches. Prefira uma regra curta a uma bateria de testes demorada.
