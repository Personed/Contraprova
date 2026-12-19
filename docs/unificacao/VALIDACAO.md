# Validação, piloto e reversão

[SDD](SDD.md) · [Plano e dependências](TASKS.md) · [Detalhamento do M0](P0.md) · [Decisão de lançamento](https://github.com/Personed/Contraprova/issues/24)

Esta é a matriz de aceite para as entregas futuras. Um resultado do laboratório serve de referência. A comprovação da integração deve usar as versões que serão distribuídas, com a API, o painel, o MCP, o executor e as dependências habilitadas em homologação.

## 1. Preparar a execução

1. Registrar commits do Contraprova, Brain e Krygo, versões do runtime e do compilador, backend, digest das imagens, banco, sistema e configuração dos limites. Identificar a revisão em cada relatório.
2. Usar dois espaços de teste com projetos homônimos e dados sintéticos distintos. Preparar titular, editor revisor, leitor e dois agentes com credenciais separadas. Manter o executor em máquina de teste descartável.
3. Preparar os dois fluxos abaixo com o GitHub App de homologação. Nos testes automáticos de unidade e integração, usar respostas controladas para atrasos, falhas e atualização de PR.
4. Salvar uma cópia restaurável antes da migração. Usar marcadores fictícios identificáveis para verificar que dados restritos não aparecem nas saídas públicas.
5. Registrar o início do ensaio, primeira medição válida, detecção da divergência, aprovação da correção e consulta pelo segundo agente. Indicar a origem dos tempos e as interrupções simuladas.

## 2. Fluxo de aceite comum

| Etapa | Ação | Evidência para aceitar |
|---|---|---|
| Configuração | Associar repositório e perfil pelo painel e conectar um cliente MCP | Um projeto, uma configuração e lista de ferramentas compatível com o papel |
| Decisão | Registrar a decisão e criar um rascunho com entrada e unidade | O rascunho referencia a decisão e ainda não autoriza execução automática |
| Aprovação | Titular confere a regra e fixa a referência | Revisão imutável com revisor, data e vínculo da referência |
| Coordenação | Dois agentes solicitam a mesma tarefa e depois o segundo assume outra | Uma única reserva por tarefa e checkpoint com arquivos e revisão |
| Análise | Abrir PRs e formar lote explícito | Check identifica base, participantes, política, cobertura e revisão medida |
| Investigação | Comparar cada estado e abrir o caso | O mínimo corresponde ao cenário. Falhas da base e estados incertos aparecem separados |
| Correção | Tentar um resultado sem relação, depois executar o ajuste equivalente | Recusa do primeiro e aceite do segundo com o vínculo de prova preservado |
| Retomada | Outro agente recupera o histórico por MCP | Decisão, tarefa e prova correspondem à mesma entrega e respeitam o escopo |

### Perfil A · adaptador externo

Usar o [exemplo de débito por geração](../LABORATORIO.md) e o [procedimento do executor](../EXECUTOR.md). Medir `stream`, `router`, `ledger`, `batch` e `model` nessa ordem. A entrada tem total 1.200 tokens. Repetir com `ledger-fix` no lugar de `ledger`.

| Medida | Antes | Depois |
|---|---:|---:|
| Estados medidos | 32 | 32 |
| Estados aprovados | 30 | 32 |
| Estados divergentes | A+B+C e A+B+C+E | Nenhum |
| Mínimo confirmado | A+B+C | Nenhum |
| Débito no trio | 2.500 | 1.200 |
| Débito no conjunto completo | 1.200 | 1.200 |
| Ordens simuladas que atravessam falha | 30 de 120 | 0 de 120 |

Verificar que a combinação final verde não oculta o defeito intermediário na política estrita. Confirmar também que o projeto funciona sem instalar o compilador Krygo. As ordens representam ativações simuladas sobre uma medição por subconjunto em ordem fixa de merge. Não medir concorrência ou migrações por inferência a partir desses dados.

### Perfil B · programa Krygo

Criar uma amostra determinística com `Console` e `FileWrite`. O console informa o consumo declarado. O programa grava o débito em `debito.txt` antes de imprimir o total. A regra exige uma única cobrança do total acumulado final.

- A base emite apenas `[1200]` e cobra a última leitura. Aprovar uma gravação completa da base fora das branches avaliadas.
- A muda o fluxo para `[400,1200]`. B soma todas as leituras. Manter as duas alterações em módulos independentes.
- O ajuste substitui a soma pela última leitura válida da série acumulada crescente. Estornos ou eventos incrementais exigem regra própria.
- Confirmar o valor gravado numa execução comum em diretório descartável. Em seguida, comparar os efeitos com replay. Não depender de uma nova gravação em disco durante o replay.

| Estado | Console | Arquivo antes | Replay antes | Arquivo depois |
|---|---:|---:|---|---:|
| Base | 1.200 | 1.200 | Igual | 1.200 |
| A | 1.200 | 1.200 | Igual | 1.200 |
| B | 1.200 | 1.200 | Igual | 1.200 |
| A+B | 1.200 | 1.600 | Evento 1 de `fs.write` divergente | 1.200 |

A matriz de replay tem expectativa 1. Exigir os indicadores `[1,1,1,0]` antes e `[1,1,1,1]` depois. A prova identifica o primeiro evento e permite recuperar o resumo via MCP. Repetir com gravação truncada. Esse ensaio deve ser inconclusivo e impedir encerramento.

## 3. Critérios de regressão e resiliência

| Teste | Injeção ou ação | Resultado obrigatório | Issues |
|---|---|---|---|
| V01 | Tentar fechar A+B+C com outra mudança ou rebaixar origem por importação | Caso aberto e recusa auditável. Prova válida posterior funciona | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2) |
| V02 | Alterar base, PR ou política em andamento e atrasar uma publicação | Nenhum sucesso atribuído ao lote desatualizado. Reentrega sem custo duplicado | [#3](https://github.com/Personed/Contraprova/issues/3) |
| V03 | Arquivar regra protegida, trocar expectativa e propor sucessora | Migrar por equivalência revisada ou encerrar por decisão explícita. Manter a distinção de correção | [#4](https://github.com/Personed/Contraprova/issues/4) |
| V04 | B falha sozinho. Depois deixar um subconjunto inconclusivo e paginar 31 casos e 51 trabalhos | Escopo do Check explícito, mínimo pendente corretamente identificado e totais completos | [#5](https://github.com/Personed/Contraprova/issues/5), [#6](https://github.com/Personed/Contraprova/issues/6) |
| V05 | Cinco clientes disputam uma tarefa. Expirar e renovar reservas, concluir por outro revisor | Reserva exclusiva, geração antiga recusada e nenhum vínculo ativo após conclusão | [#7](https://github.com/Personed/Contraprova/issues/7), [#8](https://github.com/Personed/Contraprova/issues/8) |
| V06 | Parar o processo após aceite e após aplicação antes da confirmação | Eventos retomados sem repetir efeitos. Índice converge e não recua | [#9](https://github.com/Personed/Contraprova/issues/9), [#11](https://github.com/Personed/Contraprova/issues/11) |
| V07 | Trocar o projeto no corpo, revogar credencial e usar chave antiga em operação nova | Autorizações respeitadas em leitura, gravação, busca e embeddings | [#10](https://github.com/Personed/Contraprova/issues/10), [#12](https://github.com/Personed/Contraprova/issues/12), [#13](https://github.com/Personed/Contraprova/issues/13) |
| V08 | Desligar o Brain durante um ensaio e iniciar outro | Medição continua. Contexto parcial sinalizado. Sem reserva falsa ou perda de evento | [#11](https://github.com/Personed/Contraprova/issues/11), [#12](https://github.com/Personed/Contraprova/issues/12) |
| V09 | Introduzir erro de compilação, limite de recursos e versão de replay desconhecida | Etapa identificada, nenhum falso resultado funcional e cópias temporárias limpas | [#14](https://github.com/Personed/Contraprova/issues/14), [#15](https://github.com/Personed/Contraprova/issues/15), [#18](https://github.com/Personed/Contraprova/issues/18) |
| V10 | Remover teste embutido, mover declaração ou interromper o índice | Remoção detectada, movimento distinguido e cobertura incompleta sinalizada | [#16](https://github.com/Personed/Contraprova/issues/16), [#17](https://github.com/Personed/Contraprova/issues/17) |
| V11 | Consultar dados de outro espaço e procurar o marcador privado de uma gravação | Sem conteúdo bruto em eventos, painel público, logs, Check, memória ou índice | [#10](https://github.com/Personed/Contraprova/issues/10), [#18](https://github.com/Personed/Contraprova/issues/18) |
| V12 | Configurar um projeto novo, atualizar um existente e retomar pelo link do Check | Fluxo navegável por teclado e em tela estreita, com permissões corretas e vínculo estável | [#19](https://github.com/Personed/Contraprova/issues/19), [#20](https://github.com/Personed/Contraprova/issues/20) |
| V13 | Injetar fila longa, repetir medições com e sem reutilização | Nenhuma dupla reserva, cobertura equivalente e instabilidade preservada | [#21](https://github.com/Personed/Contraprova/issues/21), [#22](https://github.com/Personed/Contraprova/issues/22) |
| V14 | Interromper atualização, restaurar e repetir migração | IDs, vínculos e exigências preservados. Nenhum escritor antigo ignora os P0 | [#23](https://github.com/Personed/Contraprova/issues/23), [#24](https://github.com/Personed/Contraprova/issues/24) |

## 4. Verificações por componente

| Componente | Verificações de referência |
|---|---|
| Contraprova | `npm ci --ignore-scripts`, `npm test`, `npm run smoke` e teste Docker do [workflow](../../.github/workflows/ci.yml) em Linux. Rodar a demo e gerar o laboratório offline em cópia descartável |
| Brain | `bun install --frozen-lockfile`, `bun run typecheck`, `bun run check` e `bun test` segundo a [CI do Brain](https://github.com/Personed/shared-agent-brain/blob/397e510ba8847763b991c88a04f372a9304d3ba4/.github/workflows/ci.yml). Incluir concorrência e retomada com SQLite em disco |
| Krygo | `cargo test --locked`, testes da CLI e [CI do compilador](https://github.com/Personed/Krygo/blob/792a9e78fd7f30dac2adc9d5f3a9f30515eb2d40/.github/workflows/ci.yml) em Linux, Windows e macOS. Conferir a versão efetivamente consumida pelo executor |
| Produto integrado | Banco temporário SQLite e PostgreSQL real para migração e concorrência. Dois perfis no executor Linux em Docker, cliente MCP e navegador real. Conferir artefatos e rastreabilidade das revisões |

## 5. Desempenho e sinais de decisão

O número nominal de chamadas é `2ⁿ × regras × repetições`. Cinco mudanças, 25 regras e duas repetições permitem até 1.600 invocações válidas. O laço atual por regra pode exigir 800 montagens. Esses valores são limites calculados, não medições de duração.

- **Custo por etapa.** Cronometrar fila, montagem Git, compilação, execução, replay, publicação do Check e atraso da memória. Reportar mediana, p95, máximo quando aplicável, quantidade de amostras e ambiente.
- **Fila.** Usar mais de mil itens, dois projetos, dois executores e entradas contínuas. Incluir reservas expiradas e encerramentos concorrentes. Medir a idade do item elegível mais antigo.
- **Comparação pareada.** Variar uma, três e cinco mudanças, cache frio e aquecido, dois perfis e pelo menos cinco repetições do benchmark por cenário. Publicar amostras brutas sanitizadas. Poucas amostras não sustentam uma promessa de latência de produção.
- **Equivalência.** Comparar máscaras, valores, estados desconhecidos, conflitos, mínimos, ordens e cotas. Manter invocações independentes para detectar instabilidade. Desabilitar a reutilização se a equivalência ou o ganho não forem demonstrados.
- **Uso pela equipe.** Medir tempo até a primeira prova, até a correção e até a retomada. Contar falhas exclusivas de combinações, falsos bloqueios confirmados por revisão humana, resultados inconclusivos por causa e reaberturas por falha de evidência.

## 6. Atualização e reversão

| Situação | Ação operacional | Condição para retomar |
|---|---|---|
| Migração incompleta ou origem incerta | Pausar escritas de resolução afetadas e retomar a partir do último lote confirmado. Restaurar cópia isolada se necessário | Contagens, IDs, vínculos e exigências conferidos. Legado ambíguo em revisão |
| Brain indisponível | Manter a fila de eventos e a verificação de qualidade. Sinalizar defasagem, suspender novas reservas que dependam do Brain | Eventos reconciliados, índice na revisão esperada e nenhuma reserva duplicada |
| Perfil Krygo incompatível | Desabilitar o perfil afetado. Preservar o perfil externo e marcar trabalhos que exigem replay como inconclusivos | Compatibilidade da imagem e da gravação comprovada no perfil B |
| Check desatualizado | Suspender a publicação antiga, marcar o lote e enfileirar a revisão atual uma vez | Estado do GitHub reconciliado com a geração vigente |
| Isolamento violado | Interromper o piloto, revogar o vínculo afetado e preservar somente evidência operacional restrita | Correção revisada e matriz de isolamento repetida com êxito |

A decisão da [#24](https://github.com/Personed/Contraprova/issues/24) deve registrar revisões, ambiente, medições dos dois perfis, links das CIs, riscos, pendências, responsável pela decisão e procedimento de reversão ensaiado. Liberar apenas com os P0 corrigidos, os fluxos obrigatórios demonstrados, isolamento preservado e restauração verificada. Adiar se faltar evidência e indicar a issue que impede o avanço. A aprovação do piloto não publica uma versão automaticamente.
