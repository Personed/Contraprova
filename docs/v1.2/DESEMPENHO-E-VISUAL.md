# Regressões de desempenho e diferenças visuais

A [#42](https://github.com/Personed/Counter/issues/42) adiciona dois perfis ao [contrato de medição v2](CONTRATOS.md). O adaptador externo mede a mesma entrada sintética na base e nas combinações. A API compara cada observação com a política aprovada. O painel mostra também a diferença contra a base. Só há regressão atribuível às mudanças quando a base passa.

Em **Regras → Nova regra**, selecione **Desempenho** ou **Diferença visual** e ajuste o exemplo antes de aprovar. Cada regra fixa um ambiente e seu orçamento. Configure projetos distintos se as mesmas mudanças precisarem de executores com ambientes incompatíveis. Use identificadores de classes de máquina e versões, sem nomes de pessoas ou de hosts privados.

## Desempenho

Exemplo com limite de 10 ms no p95, incluindo o próprio limite. A entrada informa ao adaptador qual rotina executar. O orçamento fica na política.

```json
{
  "name": "Tempo da busca",
  "unit": "ms",
  "input": { "kind": "latency", "iterations": 21 },
  "contract": { "version": 2, "type": "performance" },
  "expected": {
    "environment": { "platform": "linux-x64", "runtime": "node-24.0.0", "machine": "ci-2cpu" },
    "warmup": 1,
    "minSamples": 20,
    "percentile": 95,
    "budgetMs": 10,
    "maxSpreadPct": 20
  }
}
```

Cada chamada do adaptador devolve uma série em `value.runs`. Exemplo de `value` com 500 ms de aquecimento e 20 medições. O custo é 700 ms. O p50 e o p95 ficam em 10 ms, o p99 em 11 ms e a dispersão em 20%.

```json
{
  "environment": { "platform": "linux-x64", "runtime": "node-24.0.0", "machine": "ci-2cpu" },
  "runs": [[500, 11, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 9]]
}
```

- Use relógio monotônico, a mesma carga e a mesma classe de máquina. Informe durações positivas até 300.000 ms com resolução de um microssegundo. Configure de 0 a 32 aquecimentos e pelo menos 5 amostras úteis, até 128 valores por série contando o aquecimento.
- A cada repetição, o Counter remove os primeiros `warmup` valores, ordena os demais e usa a posição `ceil(n × p / 100)` a partir de 1. Mostra o maior p50, p95 e p99 entre as séries. Em séries curtas, p95 e p99 podem coincidir com o máximo. Dimensione a amostra de acordo com o percentil.
- A dispersão é `100 × (máximo − mínimo) / p50`. Vale o pior resultado entre cada série e o conjunto das amostras úteis. O limite inteiro de 0 a 100 é inclusivo. A decisão usa microssegundos inteiros antes de arredondar para a tela.
- Cada série deve atingir `minSamples`. Uma série mais longa não compensa outra curta. Se as séries discordarem sobre a violação do orçamento ou a dispersão exceder o limite, o resultado é inconclusivo. Uma regressão estável exige que todas ultrapassem o orçamento.
- O custo soma as durações, incluindo o aquecimento. A inicialização do contêiner e a preparação do Git ficam fora dessa soma. Os campos de custo financeiro da execução continuam separados.

## Diferença visual

A regra guarda uma pequena região de interesse ou uma imagem reduzida de até 256 pixels RGB444. O adaptador deve fixar a área e a forma de amostragem na entrada, conferir o navegador, esperar as fontes, estabilizar animações e usar conteúdo sintético. Use o SHA-256 do manifesto ordenado de fontes com as respectivas versões e hashes. O valor abaixo é ilustrativo.

```json
{
  "name": "Posição do botão",
  "unit": "px",
  "input": { "kind": "layout", "crop": [0, 0, 3, 2] },
  "contract": { "version": 2, "type": "visual" },
  "expected": {
    "environment": {
      "platform": "linux-x64",
      "browser": "chromium-140.0.7339.16",
      "scale": 1,
      "fonts": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    },
    "width": 3,
    "height": 2,
    "masks": [{ "x": 2, "y": 1, "width": 1, "height": 1 }],
    "reference": "fff000000fff000000",
    "threshold": 1,
    "maxChanged": 0,
    "minSamples": 2
  }
}
```

A origem é o canto superior esquerdo, com coordenadas a partir de zero. Para cada pixel opaco de uma captura sRGB, guarde os quatro bits mais altos de cada canal R, G e B, em hexadecimal minúsculo. Percorra cada linha da esquerda para a direita, de cima para baixo. O exemplo a seguir é o `value` de uma chamada após mover a coluna branca uma posição à direita.

```json
{
  "environment": {
    "platform": "linux-x64",
    "browser": "chromium-140.0.7339.16",
    "scale": 1,
    "fonts": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "pixels": "000fff000000fff000",
  "durationsMs": [5]
}
```

- Fixe a versão completa do navegador e uma escala entre 0,5 e 4. Uma diferença de plataforma, navegador, escala ou fontes impede a comparação.
- Use até 16 retângulos inteiros dentro da imagem. Zere os pixels mascarados na referência antes de enviar a regra. A API rejeita uma referência que conserve esses pixels. O executor e a importação aplicam as máscaras às observações antes de persistir ou reexportar. As sobreposições contam uma única vez.
- Um pixel muda se qualquer canal diferir mais que `threshold` (0 a 14). A contagem deve ser no máximo `maxChanged`, sempre menor que a área comparável. O exemplo altera 4 de 5 pixels na região de 2 × 2 iniciada em (0, 0).
- Exija de 2 a 5 capturas e configure `CP_REPEAT` de acordo. A cada chamada, devolva uma duração em ms. Só se conserva um quadro quando todas as repetições coincidem após as máscaras. A tolerância se aplica à referência. Quadros diferentes entre si indicam instabilidade mesmo que a contagem seja igual. O painel mostra referência, observação, mapa da diferença e custo das capturas.
- A referência e as máscaras integram a revisão da regra. Nova aprovação cria uma revisão distinta quando os parâmetros mudam. A referência anterior acompanha a regra arquivada e os respectivos relatórios enquanto o histórico existir, sem expiração independente. O produto não armazena um PNG externo nem atualiza a referência a partir de uma falha. A regra aprovada é visível aos leitores autorizados do projeto, inclusive pelo MCP.

## Execução e limites

O [adaptador v2](CONTRATOS.md) lê `version`, `ruleRevision` e `input` da entrada padrão e imprime `JSON.stringify({ version, ruleRevision, value })`. Ele declara o ambiente que realmente mediu. A API valida os dados e recalcula o resultado, mas não atesta o hardware, o navegador nem o relógio. Use um adaptador confiável, externo às branches. O executor Docker permanece isolado e sem rede. A imagem padrão de Node não inclui um navegador. Para captura no adaptador, prepare uma imagem compatível com o isolamento e fixe seu identificador.

O executor anuncia `profiles: ["events", "performance", "visual"]`. Um lote aguarda suporte a todos os perfis sem consumir tentativas. A saída por chamada tem limite de 4.096 bytes. Cada valor agregado continua limitado a 1.024 bytes de JSON canônico e cada política a 2.048 bytes. Dimensione as séries e a região para o número de repetições. Excesso gera `output_limit`, sem truncamento. O relatório inclui `repeat` (padrão 1) e exatamente esse número de séries ou durações por valor.

| Diagnóstico | Efeito |
| --- | --- |
| `environment_mismatch` | Conferir as versões e a plataforma da medição |
| `insufficient_samples` | Aumentar amostras úteis ou capturas |
| `unstable` | Estabilizar a carga ou o quadro e repetir |
| Base inconclusiva ou divergente | Revisar a base antes de atribuir uma regressão |
| Subconjunto inconclusivo | Manter a minimalidade pendente quando depender dele |

Uma linha inconclusiva bloqueia o Check no escopo aplicável e impede usar a matriz para encerrar um caso. Onde houver dados válidos, o relatório preserva os valores sanitizados para recálculo. Se o executor descartar repetições conflitantes, o custo correspondente fica indisponível. O laboratório local usa o mesmo cálculo.

A comparação visual opera sobre a grade enviada. Mudanças menores que a resolução ou a quantização podem passar despercebidas. Selecione recortes das áreas críticas. Para desempenho, ajuste o orçamento com medições de referência no ambiente alvo. Os números sintéticos dos testes demonstram o critério de decisão.

## Reproduzir e reverter

Com Node 24 e Git, execute a suíte focada e a completa. O teste de Chrome usa arquivos temporários e quatro capturas reais de uma página CSS local. Na CI usa o Chrome do runner Linux. Fora da CI, defina `CP_TEST_CHROME` com o caminho do executável para incluí-lo. A CI também executa o lote sintético no Docker.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-name-pattern='#42' test/profiles.test.mjs test/profile-browser.test.mjs test/platform.test.mjs
npm test
npm run smoke
```

Para conferir a revisão no painel com Playwright e Chromium instalados, rode `npm run check:browser`. Use `COUNTER_CHROMIUM` para indicar um executável local. O ensaio abre a comparação com acesso de leitura em 390 × 844 e 1440 × 844, aguarda as fontes e verifica os três quadros. A diferença vertical entre os topos deve ser de no máximo 1 px mesmo quando a legenda ocupa duas linhas.

Para reverter, pause novos agendamentos, conclua ou cancele trabalhos afetados e arquive as regras desses perfis. Retome apenas com políticas revisadas. Mantenha um leitor compatível para o histórico. Não há migração de banco. Antes de restaurar binários anteriores, teste a restauração em ambiente isolado e preserve as provas posteriores.
