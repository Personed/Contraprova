# Contraprova

Verifique se uma entrega feita por vários agentes mantém uma regra do produto durante uma publicação gradual. O primeiro exemplo trata do débito de créditos por geração de IA.

**Para experimentar em um minuto**, ative todas as branches. O painel mostra 1.200 tokens, exatamente o esperado. Desative apenas D. O débito salta para 2.500. Selecione **Com correção** para verificar o mesmo cenário com o cálculo ajustado. Clique nos passos da seção **Ordem de ativação** para comparar os dois caminhos.

## Hospedar na Vertra Cloud

1. Em [Novo projeto](https://vertracloud.app/), escolha aplicação e envie o ZIP original. O projeto já contém os resultados da demonstração.
2. Confira JavaScript, Node.js 24, arquivo principal `server.js`, comando `npm start` e 512 MB. Não há dependências externas de produção nem etapa de compilação.
3. Em Rede, habilite a publicação web e escolha um subdomínio disponível. A aplicação escuta em `0.0.0.0` e usa `PORT` ou a porta 80.
4. Publique e confira a rota `/healthz`. O campo `ok` deve ser verdadeiro. O painel é público quando a publicação web está ligada. Ele apresenta o exemplo sintético e processa os relatórios importados no próprio navegador.
5. Opcionalmente ative o MCP conforme a seção abaixo. O servidor funciona sem banco de dados, chave de modelo ou acesso ao GitHub.

O ZIP inclui o código da CLI para o desenvolvedor. Só o painel, seus recursos, a rota de saúde e o MCP opcional são expostos pelo servidor. Preserve os dados sintéticos em `web/demo.json`. Nunca publique relatórios privados nessa pasta.

Fontes da plataforma — [Node.js](https://docs.vertracloud.app/tutorials/nodejs), [configuração](https://docs.vertracloud.app/configuration), [publicação](https://docs.vertracloud.app/how-to-host) e [planos](https://vertracloud.app/pt-br/pricing).

## Rodar localmente

Use Node.js 24 e uma versão recente do Git com suporte a `switch` e `worktree`. Extraia o pacote e abra o terminal nessa pasta. Para usar a porta 8080 no PowerShell, execute em linhas separadas.

```powershell
$env:PORT = '8080'
npm start
```

Em Linux ou macOS, use `PORT=8080 npm start`. Abra [o painel local](http://localhost:8080). O servidor escuta em todas as interfaces. Para abrir só a interface sem servidor, use `node offline.mjs` e abra o HTML gerado.

| Comando | Efeito |
| --- | --- |
| `npm test` | Roda os testes de análise, Git, servidor e lógica do painel. |
| `npm run demo` | Cria repositório temporário, mede quatro matrizes de 32 estados, verifica o resultado e atualiza o exemplo. Reinicie o servidor após atualizar. |
| `node offline.mjs` | Gera o painel autocontido com os dados atuais do exemplo. |
| `node cli.mjs --help` | Mostra os parâmetros do executor local. |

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

1. Selecione de duas a cinco branches independentes, de preferência com a mesma base. A CLI usa os commits locais, inclusive referências como `origin/feature` que já estejam disponíveis. Alterações ainda sem commit ficam de fora.
2. Defina uma entrada determinística e um número esperado com base no requisito. Exemplos incluem um evento por geração, zero débitos após cancelamento e uma tarefa registrada após duas entregas do mesmo webhook. Para um teste booleano, use 1 para verdadeiro e 0 para falso.
3. Crie um script Node fora das branches. Carregue a versão do projeto a partir de `process.cwd()`, como em `example/probe.mjs`. Imprima só o inteiro observado. Se o app não puder ser medido, encerre com erro. Não leia o nome ou o identificador da branch para calcular a resposta.
4. Rode a CLI como no exemplo, com as referências e a regra do seu projeto. Use `--repeat 2` ou mais para sinalizar variações. Os processos de uma mesma combinação compartilham a pasta temporária. Restaure o estado inicial a cada medição.
5. Reproduza a menor combinação e guarde o teste como regressão. Verifique se uma correção passa pelo mesmo critério com a mesma entrada.

**Limite de confiança.** Use somente código e testes revisados em um ambiente descartável sem segredos. A CLI local executa o teste com as permissões do processo. A pasta Git temporária separa os arquivos de trabalho e não isola rede, variáveis ou sistema operacional. Não conecte um executor com credenciais a PRs desconhecidos. A CLI não instala dependências, não inicializa submódulos e não prepara bancos. Para testes que precisam dessas etapas, use uma infraestrutura de testes apropriada. O produto atual atende melhor funções pequenas e serviços com dependências simuladas.

### Como interpretar o resultado

- Código 0 indica que todos os estados passaram. Código 1 indica divergência mensurada com base válida e matriz completa. Código 2 indica erro, base inválida ou medição inconclusiva. Um conflito textual, falha do teste e instabilidade recebem marcadores distintos.
- Um conjunto mínimo é um grupo que divergiu e cujas partes próprias passaram, inclusive a base. Pode haver vários. A análise considera inclusive os casos em que uma mudança posterior esconde uma falha anterior.
- Para cinco branches, há 32 subconjuntos contando a base. O Git combina cada subconjunto na ordem dos argumentos. As 120 sequências são simuladas consultando cada estado intermediário nessa tabela. A ferramenta não executa 120 sequências de deploy. O modelo exige que o resultado dependa apenas do conjunto ativo.
- O painel não mede migrações de banco, efeitos persistentes, tempo entre etapas, concorrência nem diferenças entre ordens de merge. Para esses casos, teste sequências reais em infraestrutura descartável.
- Um teste aprovado verifica apenas sua regra e entrada. O custo das medições cresce como 2 elevado ao número de branches. Prefira uma regra curta a uma bateria de testes demorada.

## MCP opcional

Configure `MCP_TOKEN` como variável privada do serviço com um segredo aleatório de pelo menos 32 caracteres. Reinicie, verifique `/healthz` e conecte um cliente MCP que aceite Streamable HTTP com token Bearer estático. Informe a URL HTTPS do seu subdomínio seguida de `/mcp`. Use o segredo apenas na configuração protegida do cliente, nunca em prompts ou na URL. Clientes nativos normalmente não enviam Origin. Se o seu enviar, configure `MCP_ORIGIN` com a origem exata permitida. O servidor não implementa OAuth ou CORS para clientes web de terceiros.

| Recurso | Uso |
| --- | --- |
| Prompt `provar_interacao` | Instrui o agente a construir uma medição independente e a repetir o ensaio. |
| Ferramenta `exemplo_cobranca` | Recebe `{"corrigido":false}` ou `{"corrigido":true}` e analisa os resultados sintéticos já medidos. |
| Ferramenta `analisar_matriz` | Recebe os números de `node resumo.mjs antes.json` e calcula mínimos e ordens de ativação. |

Por exemplo, `{"expected":1,"values":[1,1,1,2]}` indica que base, A e B passam, mas A+B mede 2. O índice é a soma dos pesos de cada branch ativa, sendo A=1, B=2, C=4, D=8, E=16. Use `null` quando não houver medição confiável. O servidor confia nos números do cliente. Os nomes, commits e dados de negócio permanecem no relatório local quando se usa o resumo. Avalie a sensibilidade dos números antes de enviá-los.

O MCP é opcional e fica desativado sem segredo adequado. O protótipo é para uma equipe de confiança. Não há contas, histórico persistente, integração automática com PRs, cobrança ou execução remota de código. O custo de qualquer assistente que criar o teste é separado da hospedagem.

## Critério para investir no produto

Comece com 10 entregas reais e já concluídas de aplicações de IA, em especial mudanças no streaming, contagem de créditos e retomada de tarefas. Escolha a regra antes de consultar o resultado histórico. Registre quais falhas o CI habitual detectou, quantas novas divergências foram confirmadas pelo responsável e o tempo adicional. Um critério inicial para continuar seria obter pelo menos uma falha reproduzível que o fluxo anterior deixou passar e manter a mediana do ensaio abaixo de dois minutos. São metas propostas para o piloto, não resultados observados.

Uma integração futura com GitHub Checks poderia executar a regra revisada no ambiente de CI do cliente e exibir a primeira combinação problemática na revisão. Para aplicações maiores, agrupe mudanças que usam o mesmo recurso e mostre quais combinações ficaram fora do orçamento.
