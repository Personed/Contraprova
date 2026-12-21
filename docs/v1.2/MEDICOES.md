# Medir latência e mudanças visuais

Em **Regras → Nova regra**, escolha **Latência** ou **Diferença visual**. Os exemplos do editor são sintéticos. Ajuste a referência para o ambiente real antes de aprovar. A [especificação v2](CONTRATOS.md) descreve o envelope comum. O executor repassa ao adaptador somente `version`, `ruleRevision` e `input`. Os limites de aprovação ficam fora do adaptador.

Cada revisão define um ambiente. Crie regras distintas para plataformas ou orçamentos diferentes. Configure o adaptador para identificar o ambiente em que realmente executou e manter os parâmetros de coleta sincronizados com a regra. Uma troca de ambiente gera `environment_mismatch`. A reserva requer que o executor anuncie cada perfil. Um worker antigo deixa o lote para um worker compatível.

## Latência

Exemplo do campo `expected` de uma regra com `contract: {"version":2,"type":"latency"}`.

```json
{
  "environment": "linux-x64-node24-1cpu",
  "warmup": 2,
  "samples": 20,
  "p50Us": 1000,
  "p95Us": 1100,
  "maxSpreadPct": 20
}
```

Use um identificador de até 56 caracteres ASCII com versão da plataforma, arquitetura, runtime e classe de recursos. Letras, números, ponto, hífen e sublinhado são aceitos. Comece por letra ou número. Isole trabalhos concorrentes. Use um relógio monotônico e a mesma operação e entrada na base e nos candidatos. Cada processo devolve uma série em `value`, por exemplo

```json
{
  "environment": "linux-x64-node24-1cpu",
  "series": [[5000, 3000, 900, 920, 910, 920, 950, 930, 910, 930, 960, 910, 950, 930, 960, 920, 940, 940, 910, 920, 940, 980]]
}
```

- Colete de 1 a 10 aquecimentos e de 20 a 100 amostras por série, na ordem de execução. Cada duração é um inteiro de 1 a 9.999.999 µs. A contagem insuficiente gera `insufficient_samples`. Não descarte pontos lentos.
- Para cada repetição, retire os aquecimentos e ordene os valores. O percentil de ordem q usa a posição `ceil(q × n / 100)`, iniciada em 1. Com 20 amostras, o p95 é a 19ª. O pior p50 e o pior p95 precisam respeitar os respectivos limites inclusivos.
- Calcule a dispersão como `100 × (maior − menor) / menor`. Compare p95 com p50 em cada série e compare os extremos de cada percentil entre séries. Se uma dessas dispersões ultrapassar o limite de 0 a 100%, ou se só algumas séries passarem, a combinação fica `unstable`. O arredondamento afeta apenas a exibição.
- O custo soma os tempos informados nas séries válidas, inclusive aquecimento. O tempo de Git, de criação dos containers e das medições interrompidas fica fora dessa soma. O painel mostra as amostras úteis, a dispersão e a diferença de p95 para a base.

O executor conserva uma série por repetição na matriz. O valor inteiro da linha serializado em JSON canônico precisa caber em 1.024 bytes, somando todas as séries. Use 2 aquecimentos e 20 amostras para comportar até cinco repetições inclusive com durações de sete dígitos. Lotes maiores podem produzir `output_limit`. Nenhuma série é truncada para obter aprovação.

## Diferença visual

Exemplo do campo `expected` de uma regra com `contract: {"version":2,"type":"visual"}`. Substitua as cores pelo quadro de referência revisado.

```json
{
  "environment": {
    "platform": "linux-x64",
    "browser": "chromium-158.0.8127.0",
    "width": 400,
    "height": 200,
    "scale": 1,
    "fonts": "8909904ab6c872eb994093482a88a28eca2cd95912d7b6fecd72103b0dc07edc"
  },
  "columns": 2, "rows": 2,
  "masks": [{"x":1,"y":0,"width":1,"height":1}],
  "tolerance": 2, "maxChanged": 0,
  "pixels": "ffffff000000000000ff8800"
}
```

1. Fixe o navegador com versão, plataforma, largura e altura em CSS, escala e SHA-256 dos arquivos das fontes na ordem de carregamento. Aguarde as fontes e desative animações. Escalas aceitas incluem 1, 1,25, 1,5, 2, 3 e 4. Use dados sintéticos e fundo opaco.
2. Defina até 128 células e até oito máscaras retangulares em células. A origem é o canto superior esquerdo, com coluna e linha iniciadas em zero. Reserve pelo menos uma célula visível. A referência já deve conter zeros nas células ocultas.
3. Passe os bytes RGBA, largura e altura físicas e a configuração da grade para `sampleFrame` de [quality.mjs](../../lib/quality.mjs). A função verifica as dimensões físicas, calcula médias RGB por célula, arredonda os canais e zera as máscaras. O adaptador envia `value` com somente `environment` e `pixels`. As cores usam seis dígitos hexadecimais minúsculos por célula, linha por linha. O servidor reaplica as máscaras antes de salvar.
4. Uma célula muda se ao menos um canal exceder a tolerância absoluta de 0 a 254. A quantidade alterada pode chegar a `maxChanged`, que precisa ser menor que o total visível. As repetições devem coincidir após mascaramento. Diferenças entre repetições geram `unstable`.
5. Confira o antes e o depois em **Execuções**. O painel marca as diferenças em laranja, lista coordenadas e mostra a quantidade de capturas válidas. As áreas ignoradas aparecem com um X.

A grade detecta mudanças de posição e cor. Pequenos deslocamentos, alterações de texto ou redistribuições de cores dentro da mesma célula podem escapar. Recorte uma região menor para aumentar a precisão. A assinatura do ambiente é declarada pelo adaptador. Controle a imagem, a máquina e o acesso ao executor. O painel recebe o mosaico reduzido. Não envie capturas originais, URLs privadas, tokens ou dados pessoais.

## Aprovação, retenção e reversão

O titular aprova a regra. O orçamento ou a grade, máscaras e referência entram no hash da revisão. A referência fica na regra e em cada relatório enquanto esses registros existirem, inclusive após arquivar a regra. Nenhuma execução a atualiza automaticamente. Ao trocar navegador, fontes, orçamento ou plataforma, crie e revise uma versão. Arquive a anterior depois de comparar os resultados. Uma medição sem amostras suficientes, incompatível ou instável não confirma uma correção.

Para interromper o uso, arquive as regras dos novos perfis e drene a fila com o worker compatível. Mantenha o leitor v2 para o histórico e restaure as regras e a configuração de coleta anteriores. Antes de reverter toda a aplicação, preserve os relatórios e o backup. Versões anteriores ao suporte aos perfis não conseguem interpretar esses relatórios. Não há alteração de esquema.

## Reprodução

Com Node 24 e Git, execute a suíte determinística. A CI também repete o lote misto em Docker com as duas medições.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node --test --test-name-pattern='#42' test/quality.test.mjs test/platform.test.mjs
```

O [ensaio opcional no Chromium](../../scripts/quality-check.cjs) usa um servidor temporário, duas séries por combinação e páginas locais de 390 × 844 e 1440 × 844. Ele compara esperas de 12 e 30 ms, troca a cor de um indicador mascarado, desloca o botão, repete as capturas e confere a revisão nas duas larguras. Para reproduzir em Linux x64, instale as ferramentas em diretório temporário.

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" --no-audit --no-fund playwright@1.62.1 @sparticuz/chromium@158.0.1
export NODE_PATH="$tools/node_modules"
export COUNTER_CHROMIUM=$(cd "$tools" && node --input-type=module -e "import chrome from '@sparticuz/chromium'; console.log(await chrome.executablePath())")
node scripts/quality-check.cjs
npm run check:browser
```

O ensaio usa tempo real. Uma máquina sobrecarregada pode produzir ruído e exigir nova coleta. Não use o tempo de espera artificial como estimativa de desempenho do produto.

### Resultado do ensaio sintético em 21/12/2026

Linux x64, Node 24.24.0, Chromium 158.0.8127.0, Inter local e escala 1. O orçamento foi de 18 ms no p50 e 22 ms no p95, com dispersão máxima de 50%. Cada linha de latência usou duas séries com dois aquecimentos e vinte amostras úteis.

| Espera injetada | p50 | p95 | Dispersão máxima | Custo com aquecimento | Veredito |
| --- | ---: | ---: | ---: | ---: | --- |
| 12 ms | 12,133 ms | 12,276 ms | 1,18% | 534,515 ms | Passou |
| 30 ms | 30,161 ms | 30,274 ms | 0,43% | 1.327,758 ms | Divergiu |

Nas duas janelas, a troca de cor na célula mascarada manteve o resultado. Mover o botão da posição horizontal de 12,5% para 50% alterou 24 de 127 células visíveis. Cada estado foi capturado duas vezes. O painel apresentou os dois relatórios sem rolagem horizontal nas larguras verificadas. Os testes determinísticos também cobrem troca de plataforma, amostragem curta e oscilação de veredito.
