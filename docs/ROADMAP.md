# Counter · v1.1 a v2.0

Os [marcos do GitHub](https://github.com/Personed/Counter/milestones) registram escopo e estado. Cada issue inclui dependências, entregas e critérios de aceite. Versões indicam uma ordem de entrega, sem datas prometidas. Os links das tabelas apontam para issues, inclusive pré-requisitos já concluídos. O [plano comercial anterior](unificacao/TASKS.md) é histórico.

## Critérios comuns

- Registrar a revisão, configuração dos testes, métricas e limitações. Distinguir implementação, validação isolada, piloto e publicação.
- Preservar provas antigas, isolar organizações e revalidar o escopo no servidor. Uma falha inconclusiva, cobertura parcial ou prova vencida não autoriza fechamento automático.
- Demonstrar atualização, retorno e recuperação antes de publicar. O titular decide sobre lançamento separadamente.

## Independência do Krygo

O [M4](https://github.com/Personed/Counter/milestone/5) está congelado. [#14](https://github.com/Personed/Counter/issues/14), [#15](https://github.com/Personed/Counter/issues/15), [#16](https://github.com/Personed/Counter/issues/16), [#17](https://github.com/Personed/Counter/issues/17), [#18](https://github.com/Personed/Counter/issues/18) e [#24](https://github.com/Personed/Counter/issues/24) exigem decisão explícita de retomada. O perfil opcional deverá consumir o protocolo externo versionado do Counter. O núcleo, o pacote, a instalação, o executor, os testes obrigatórios, os benchmarks e os lançamentos da v1.1 à v2.0 devem funcionar sem o compilador ou o repositório externo.

## Metas de validação

- Na v1.1, medir o tempo até a primeira prova (meta abaixo de 5 minutos) e a compreensão do diagnóstico (4 de 5 revisores em até 30 s). Documentar o ponto de partida e a amostra.
- Buscar redução de 70% no tempo de preparação em múltiplas regras, sem reduzir medições ou mudar o veredito. Comparar latência total, custo, memória e disco à parte.
- Na v2.0, publicar o corpus e os denominadores possíveis sem expor dados de clientes. Buscar menos de 2% de falsos bloqueios revisados e exigir zero fechamento indevido no ensaio. Tratar dados insuficientes como resultado inconclusivo.

Na v1.1, começar em paralelo por #19, #20 e #21. A otimização #22 usa as medidas da fila. O ensaio #23 cobre atualização e restauração. A decisão #39 consolida os cinco resultados. Consulte o [guia da v1.1](v1.1/README.md).

## [v1.1 · Instalação, revisão e operação](https://github.com/Personed/Counter/milestone/6)

| Entrega | Depende de |
| --- | --- |
| [#19](https://github.com/Personed/Counter/issues/19) Oferecer instalação guiada e configuração única por projeto | [#10](https://github.com/Personed/Counter/issues/10), [#11](https://github.com/Personed/Counter/issues/11), [#12](https://github.com/Personed/Counter/issues/12) |
| [#20](https://github.com/Personed/Counter/issues/20) Construir a revisão da entrega com decisão, matriz e comparação da correção | [#6](https://github.com/Personed/Counter/issues/6), [#12](https://github.com/Personed/Counter/issues/12), [#13](https://github.com/Personed/Counter/issues/13) |
| [#21](https://github.com/Personed/Counter/issues/21) Garantir atendimento da fila e medir o custo de cada etapa | [#3](https://github.com/Personed/Counter/issues/3), [#11](https://github.com/Personed/Counter/issues/11) |
| [#22](https://github.com/Personed/Counter/issues/22) Reduzir preparações repetidas sem perder cobertura ou detecção de instabilidade | [#21](https://github.com/Personed/Counter/issues/21) |
| [#23](https://github.com/Personed/Counter/issues/23) Ensaiar atualização, restauração e reversão das integrações | [#4](https://github.com/Personed/Counter/issues/4), [#9](https://github.com/Personed/Counter/issues/9), [#11](https://github.com/Personed/Counter/issues/11), [#19](https://github.com/Personed/Counter/issues/19), [#21](https://github.com/Personed/Counter/issues/21) |
| [#39](https://github.com/Personed/Counter/issues/39) Validar o candidato, a paridade da publicação e o piloto com adaptador externo | [#19](https://github.com/Personed/Counter/issues/19), [#20](https://github.com/Personed/Counter/issues/20), [#21](https://github.com/Personed/Counter/issues/21), [#22](https://github.com/Personed/Counter/issues/22), [#23](https://github.com/Personed/Counter/issues/23) |
| [#71](https://github.com/Personed/Counter/issues/71) Medir a compreensão com cinco revisores e decidir a publicação | [#39](https://github.com/Personed/Counter/issues/39) e [roteiro](v1.1/PILOTO.md) |

## [v1.2 · Regras estruturadas e adaptadores](https://github.com/Personed/Counter/milestone/8)

| Entrega | Depende de |
| --- | --- |
| [#40](https://github.com/Personed/Counter/issues/40) Versionar contratos de regra e o formato das medições · [Especificação](v1.2/CONTRATOS.md) | [#20](https://github.com/Personed/Counter/issues/20) |
| [#41](https://github.com/Personed/Counter/issues/41) Comparar eventos, transições de estado e restrições temporais · [Política e validação](v1.2/EVENTOS.md) | [#40](https://github.com/Personed/Counter/issues/40) |
| [#42](https://github.com/Personed/Counter/issues/42) Medir regressões de desempenho e diferenças visuais · [Perfis e validação](v1.2/DESEMPENHO-E-VISUAL.md) | [#40](https://github.com/Personed/Counter/issues/40) |
| [#43](https://github.com/Personed/Counter/issues/43) Distribuir adaptadores de referência para Node.js, Python, Go e Rust · [Kit de conformidade](../adapters/README.md) | [#40](https://github.com/Personed/Counter/issues/40), [#19](https://github.com/Personed/Counter/issues/19) |
| [#44](https://github.com/Personed/Counter/issues/44) Detectar a stack e sugerir regras a partir dos testes | [#43](https://github.com/Personed/Counter/issues/43), [#41](https://github.com/Personed/Counter/issues/41), [#42](https://github.com/Personed/Counter/issues/42) |

## [v1.3 · Dependências e cobertura de interações](https://github.com/Personed/Counter/milestone/9)

| Entrega | Depende de |
| --- | --- |
| [#45](https://github.com/Personed/Counter/issues/45) Construir o grafo de impacto por revisão · [Índice e consulta](v1.3/IMPACTO.md) | [#40](https://github.com/Personed/Counter/issues/40) |
| [#46](https://github.com/Personed/Counter/issues/46) Selecionar grupos de PRs pelo risco de interação · [Orçamento e critérios](v1.3/SELECAO.md) | [#45](https://github.com/Personed/Counter/issues/45) |
| [#47](https://github.com/Personed/Counter/issues/47) Planejar cobertura exaustiva, por pares e por trios · [Plano, custo e limites](v1.3/COBERTURA.md) | [#46](https://github.com/Personed/Counter/issues/46), [#22](https://github.com/Personed/Counter/issues/22) |
| [#48](https://github.com/Personed/Counter/issues/48) Distribuir estados entre executores e reutilizar artefatos imutáveis · [Execução e recuperação](v1.3/EXECUCAO-DISTRIBUIDA.md) | [#47](https://github.com/Personed/Counter/issues/47), [#21](https://github.com/Personed/Counter/issues/21) |

## [v1.4 · Integração, ordem de entrega e reversão](https://github.com/Personed/Counter/milestone/10)

| Entrega | Depende de |
| --- | --- |
| [#49](https://github.com/Personed/Counter/issues/49) Distinguir ordens simuladas de sequências de merge executadas · [Ensaio e evidências](v1.4/SEQUENCIAS.md) | [#47](https://github.com/Personed/Counter/issues/47), [#41](https://github.com/Personed/Counter/issues/41) |
| [#50](https://github.com/Personed/Counter/issues/50) Ensaiar reversões parciais e comparar planos de entrega · [Retiradas e limites](v1.4/REVERSOES.md) | [#49](https://github.com/Personed/Counter/issues/49) |
| [#51](https://github.com/Personed/Counter/issues/51) Integrar a fila de merge do GitHub e ações de revisão · [Fila e revisão](v1.4/FILA.md) | [#49](https://github.com/Personed/Counter/issues/49), [#46](https://github.com/Personed/Counter/issues/46) |
| [#52](https://github.com/Personed/Counter/issues/52) Levar a comparação de entregas ao editor e à CLI · [Inspeção por referência](v1.4/INSPECAO.md) | [#51](https://github.com/Personed/Counter/issues/51), [#50](https://github.com/Personed/Counter/issues/50) |

## [v1.5 · Incidentes e reprodução com estado](https://github.com/Personed/Counter/milestone/11)

| Entrega | Depende de |
| --- | --- |
| [#53](https://github.com/Personed/Counter/issues/53) Receber incidentes redigidos de OpenTelemetry, Sentry, Grafana e Datadog · [Origens, prévia e retenção](v1.5/INCIDENTES.md) | [#41](https://github.com/Personed/Counter/issues/41), [#45](https://github.com/Personed/Counter/issues/45) |
| [#54](https://github.com/Personed/Counter/issues/54) Reproduzir incidentes com estado e migrações de banco · [Autorização, ensaio e descarte](v1.5/REPRODUCAO.md) | [#53](https://github.com/Personed/Counter/issues/53), [#48](https://github.com/Personed/Counter/issues/48) |
| [#55](https://github.com/Personed/Counter/issues/55) Reproduzir concorrência, reentregas e webhooks fora de ordem · [Simulação e redução](v1.5/ENTREGAS.md) | [#54](https://github.com/Personed/Counter/issues/54), [#49](https://github.com/Personed/Counter/issues/49) |
| [#56](https://github.com/Personed/Counter/issues/56) Transformar um incidente reproduzido em regressão protegida · [Revisão, prova e reabertura](v1.5/PROTECAO.md) | [#55](https://github.com/Personed/Counter/issues/55), [#50](https://github.com/Personed/Counter/issues/50) |

## [v1.6 · Correções por agentes e memória de engenharia](https://github.com/Personed/Counter/milestone/12)

| Entrega | Depende de |
| --- | --- |
| [#57](https://github.com/Personed/Counter/issues/57) Consolidar memória de engenharia com proveniência no Brain · [Consulta e avaliação](v1.6/MEMORIA.md) | [#56](https://github.com/Personed/Counter/issues/56), [#45](https://github.com/Personed/Counter/issues/45) |
| [#58](https://github.com/Personed/Counter/issues/58) Transferir um caso mínimo entre agentes pelo MCP · [Transferência e reprodução](v1.6/TRANSFERENCIA.md) | [#57](https://github.com/Personed/Counter/issues/57) |
| [#59](https://github.com/Personed/Counter/issues/59) Propor correções em branches isoladas sob política explícita · [Autorização e reversão](v1.6/PROPOSTAS.md) | [#58](https://github.com/Personed/Counter/issues/58), [#51](https://github.com/Personed/Counter/issues/51) |
| [#60](https://github.com/Personed/Counter/issues/60) Verificar a correção de forma independente do agente autor · [Executor e evidências](v1.6/VERIFICACAO.md) | [#59](https://github.com/Personed/Counter/issues/59), [#47](https://github.com/Personed/Counter/issues/47) |

## [v1.7 · Governança, integrações e escala comercial](https://github.com/Personed/Counter/milestone/13)

| Entrega | Depende de |
| --- | --- |
| [#61](https://github.com/Personed/Counter/issues/61) Implementar login GitHub, recuperação, MFA e SSO | [#19](https://github.com/Personed/Counter/issues/19) |
| [#62](https://github.com/Personed/Counter/issues/62) Aplicar papéis, políticas e auditoria por organização | [#61](https://github.com/Personed/Counter/issues/61), [#57](https://github.com/Personed/Counter/issues/57) |
| [#63](https://github.com/Personed/Counter/issues/63) Gerenciar planos anuais, consumo, limites e faturas | [#62](https://github.com/Personed/Counter/issues/62), [#21](https://github.com/Personed/Counter/issues/21) |
| [#64](https://github.com/Personed/Counter/issues/64) Entregar alertas, status operacional e interface em dois idiomas | [#62](https://github.com/Personed/Counter/issues/62), [#53](https://github.com/Personed/Counter/issues/53) |
| [#65](https://github.com/Personed/Counter/issues/65) Oferecer executor gerenciado e instalação própria licenciada | [#48](https://github.com/Personed/Counter/issues/48), [#62](https://github.com/Personed/Counter/issues/62), [#63](https://github.com/Personed/Counter/issues/63) |

## [v2.0 · Verificação contínua entre serviços e agentes](https://github.com/Personed/Counter/milestone/14)

| Entrega | Depende de |
| --- | --- |
| [#66](https://github.com/Personed/Counter/issues/66) Relacionar contratos entre repositórios e serviços | [#45](https://github.com/Personed/Counter/issues/45), [#41](https://github.com/Personed/Counter/issues/41), [#62](https://github.com/Personed/Counter/issues/62) |
| [#67](https://github.com/Personed/Counter/issues/67) Verificar continuamente mudanças, entrega e reversão entre serviços | [#66](https://github.com/Personed/Counter/issues/66), [#65](https://github.com/Personed/Counter/issues/65), [#50](https://github.com/Personed/Counter/issues/50) |
| [#68](https://github.com/Personed/Counter/issues/68) Coordenar múltiplos agentes com verificação independente | [#67](https://github.com/Personed/Counter/issues/67), [#60](https://github.com/Personed/Counter/issues/60), [#64](https://github.com/Personed/Counter/issues/64) |
| [#69](https://github.com/Personed/Counter/issues/69) Validar a v2.0 em dez projetos e cinco linguagens | [#68](https://github.com/Personed/Counter/issues/68), [#44](https://github.com/Personed/Counter/issues/44), [#52](https://github.com/Personed/Counter/issues/52) |
