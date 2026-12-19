# Plano de execução da unificação

[SDD do produto](SDD.md) · [Reproduções dos P0](P0.md) · [Validação e lançamento](VALIDACAO.md) · [Milestones no GitHub](https://github.com/Personed/Contraprova/milestones)

**Comece por [#1](https://github.com/Personed/Contraprova/issues/1) e [#3](https://github.com/Personed/Contraprova/issues/3).** A [#2](https://github.com/Personed/Contraprova/issues/2) usa o modelo da [#1](https://github.com/Personed/Contraprova/issues/1). As três formam o primeiro marco obrigatório. A implementação das capacidades integradas só será ativada depois de aprovado o M0.

O plano inicial contém **6 marcos, 24 issues e 100 tarefas**. As caixas de seleção ficam nas próprias issues. Use os links para consultar o andamento. Os marcos agrupam resultados de produto. A coluna de dependências indica o que cada frente precisa para começar e permite trabalho paralelo quando os pré-requisitos já estão prontos.

| Marco | Issues | Tarefas | Resultado esperado |
|---|---:|---:|---|
| [M0 · P0 — Integridade das provas e dos Checks](https://github.com/Personed/Contraprova/milestone/1) | 3 | 15 | Uma prova incompatível não encerra um caso. Um Check desatualizado não declara sucesso. A migração preserva as garantias da origem e da cobertura. |
| [M1 · Regras, regressões e revisão de PRs](https://github.com/Personed/Contraprova/milestone/2) | 3 | 12 | O revisor identifica a parte que falhou, encontra os casos abertos e consegue validar uma correção mesmo após mudança de versão da regra. |
| [M2 · Coordenação e memória dos agentes](https://github.com/Personed/Contraprova/milestone/3) | 3 | 12 | Dois agentes disputam uma tarefa sem dupla reserva. Conclusão pelo revisor libera o vínculo e reinício recupera entregas pendentes. |
| [M3 · Projeto, identidade e MCP unificados](https://github.com/Personed/Contraprova/milestone/4) | 4 | 16 | Um cliente MCP recupera a decisão, a regra e a prova do projeto autorizado. A memória pode estar indisponível sem interromper a verificação. |
| [M4 · Krygo e replay de efeitos](https://github.com/Personed/Contraprova/milestone/5) | 5 | 20 | O executor identifica o primeiro efeito divergente do piloto, reconhece testes embutidos e preserva os quatro estados corrigidos. Uma gravação inválida fica inconclusiva. |
| [M5 · Experiência unificada e piloto de equipe](https://github.com/Personed/Contraprova/milestone/6) | 6 | 25 | Uma equipe completa os dois perfis de ponta a ponta. Há registro da restauração, do custo observado, das limitações e da decisão de lançamento. |

## Como executar

- **P0** bloqueia a confiança na aprovação. Incluir teste que reproduza o defeito antes da correção.
- **P1** entrega uma capacidade necessária ao piloto ou remove um impedimento para o uso em equipe.
- **P2** avalia uma melhoria de desempenho. O piloto exige o resultado da avaliação. A ativação da otimização depende do ganho medido.
- Todas as issues ficam no **Contraprova**. Quando o código muda em outro repositório, referenciar a issue pelo nome completo, como `Personed/Contraprova#14`. Vincular o PR, o commit e a versão compatível. Confirmar o consumo no Contraprova antes de fechar.
- Marcar cada tarefa na issue quando a evidência estiver disponível. Anotar impedimentos e mudanças de escopo. Manter aqui apenas os vínculos, dependências e critérios de saída.
- Datas e atribuições ficam abertas até a equipe assumir cada frente. Um milestone representa uma entrega verificável e pode abranger mais de uma versão técnica.

## Caminho até o piloto

```mermaid
flowchart TD
  A["M0 · Integridade"] --> B["M1 · Revisão de PRs"]
  A --> C["M2 · Coordenação"]
  A --> D["Krygo · CLI e executor"]
  B --> E["M3 · Identidade e MCP"]
  C --> E
  D --> F["M4 · Índice e replay"]
  E --> F
  E --> G["M5 · Instalação e operação"]
  F --> G
  G --> H["Aceite em dois projetos"]
```

O diagrama resume as frentes. Para iniciar uma issue, aplicar as dependências individuais das tabelas abaixo.

## M0 · P0 — Integridade das provas e dos Checks

Iniciar [#1](https://github.com/Personed/Contraprova/issues/1) e [#3](https://github.com/Personed/Contraprova/issues/3). Integrar [#2](https://github.com/Personed/Contraprova/issues/2) sobre o modelo da [#1](https://github.com/Personed/Contraprova/issues/1).

| Prioridade | Issue | Componentes | Depende de | Tarefas |
|---|---|---|---|---:|
| P0 | [#1 · Exigir que a prova de correção cubra a regressão original](https://github.com/Personed/Contraprova/issues/1) | Contraprova | Pode iniciar | 5 |
| P0 | [#2 · Preservar a exigência de prova do executor após importações](https://github.com/Personed/Contraprova/issues/2) | Contraprova | [#1](https://github.com/Personed/Contraprova/issues/1) | 5 |
| P0 | [#3 · Invalidar Checks quando a base, os PRs ou a política mudarem](https://github.com/Personed/Contraprova/issues/3) | Contraprova | Pode iniciar | 5 |

**Critério para avançar**

Uma prova incompatível não encerra um caso. Um Check desatualizado não declara sucesso. A migração preserva as garantias da origem e da cobertura.

## M1 · Regras, regressões e revisão de PRs

Fazer [#4](https://github.com/Personed/Contraprova/issues/4) e [#5](https://github.com/Personed/Contraprova/issues/5) em paralelo e juntar os fluxos na [#6](https://github.com/Personed/Contraprova/issues/6).

| Prioridade | Issue | Componentes | Depende de | Tarefas |
|---|---|---|---|---:|
| P1 | [#4 · Manter regressões protegidas tratáveis ao substituir uma regra](https://github.com/Personed/Contraprova/issues/4) | Contraprova | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2) | 4 |
| P1 | [#5 · Distinguir o resultado individual, as interações e o risco do lote no Check](https://github.com/Personed/Contraprova/issues/5) | Contraprova | [#3](https://github.com/Personed/Contraprova/issues/3) | 4 |
| P1 | [#6 · Mostrar mínimos inconclusivos e localizar todas as provas elegíveis](https://github.com/Personed/Contraprova/issues/6) | Contraprova | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#4](https://github.com/Personed/Contraprova/issues/4), [#5](https://github.com/Personed/Contraprova/issues/5) | 4 |

**Critério para avançar**

O revisor identifica a parte que falhou, encontra os casos abertos e consegue validar uma correção mesmo após mudança de versão da regra.

## M2 · Coordenação e memória dos agentes

Executar [#7](https://github.com/Personed/Contraprova/issues/7) e [#9](https://github.com/Personed/Contraprova/issues/9) em paralelo. Usar o vínculo da reserva de [#7](https://github.com/Personed/Contraprova/issues/7) em [#8](https://github.com/Personed/Contraprova/issues/8).

| Prioridade | Issue | Componentes | Depende de | Tarefas |
|---|---|---|---|---:|
| P1 | [#7 · Renovar reservas de tarefa e liberá-las na conclusão por revisor](https://github.com/Personed/Contraprova/issues/7) | Brain e Contraprova | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#3](https://github.com/Personed/Contraprova/issues/3) | 4 |
| P1 | [#8 · Criar, importar e reservar a próxima tarefa de forma atômica](https://github.com/Personed/Contraprova/issues/8) | Brain e Contraprova | [#7](https://github.com/Personed/Contraprova/issues/7) | 4 |
| P1 | [#9 · Recuperar a sincronização do Brain após falhas, reinícios e reentregas](https://github.com/Personed/Contraprova/issues/9) | Brain e Contraprova | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#3](https://github.com/Personed/Contraprova/issues/3) | 4 |

**Critério para avançar**

Dois agentes disputam uma tarefa sem dupla reserva. Conclusão pelo revisor libera o vínculo e reinício recupera entregas pendentes.

## M3 · Projeto, identidade e MCP unificados

Começar pela identidade em [#10](https://github.com/Personed/Contraprova/issues/10). Publicar contexto de leitura antes de habilitar escritas.

| Prioridade | Issue | Componentes | Depende de | Tarefas |
|---|---|---|---|---:|
| P1 | [#10 · Unificar a identidade de projeto e autorizar agentes por operação](https://github.com/Personed/Contraprova/issues/10) | Contraprova e Brain | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#3](https://github.com/Personed/Contraprova/issues/3), [#7](https://github.com/Personed/Contraprova/issues/7) | 4 |
| P1 | [#11 · Sincronizar decisões e resultados com uma fila transacional de eventos](https://github.com/Personed/Contraprova/issues/11) | Contraprova e Brain | [#3](https://github.com/Personed/Contraprova/issues/3), [#9](https://github.com/Personed/Contraprova/issues/9), [#10](https://github.com/Personed/Contraprova/issues/10) | 4 |
| P1 | [#12 · Reunir contexto, regras e evidências em uma única entrada MCP](https://github.com/Personed/Contraprova/issues/12) | Contraprova e Brain | [#6](https://github.com/Personed/Contraprova/issues/6), [#10](https://github.com/Personed/Contraprova/issues/10), [#11](https://github.com/Personed/Contraprova/issues/11) | 4 |
| P1 | [#13 · Ligar decisão, tarefa, checkpoint e proposta de regra pelo MCP](https://github.com/Personed/Contraprova/issues/13) | Contraprova e Brain | [#4](https://github.com/Personed/Contraprova/issues/4), [#8](https://github.com/Personed/Contraprova/issues/8), [#10](https://github.com/Personed/Contraprova/issues/10), [#12](https://github.com/Personed/Contraprova/issues/12) | 4 |

**Critério para avançar**

Um cliente MCP recupera a decisão, a regra e a prova do projeto autorizado. A memória pode estar indisponível sem interromper a verificação.

## M4 · Krygo e replay de efeitos

Desenvolver o contrato de replay e o ambiente isolado em paralelo. Separar o índice para auditoria da evidência de execução.

| Prioridade | Issue | Componentes | Depende de | Tarefas |
|---|---|---|---|---:|
| P1 | [#14 · Oferecer diagnóstico de replay do Krygo em JSON versionado](https://github.com/Personed/Contraprova/issues/14) | Krygo · contrato consumido pelo Contraprova | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#3](https://github.com/Personed/Contraprova/issues/3) | 4 |
| P1 | [#15 · Compilar e executar cenários Krygo em ambiente isolado](https://github.com/Personed/Contraprova/issues/15) | Contraprova · executor e Krygo | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#3](https://github.com/Personed/Contraprova/issues/3) | 4 |
| P1 | [#16 · Indexar declarações e testes .kg no contexto do projeto](https://github.com/Personed/Contraprova/issues/16) | Brain e executor do Contraprova | [#9](https://github.com/Personed/Contraprova/issues/9), [#10](https://github.com/Personed/Contraprova/issues/10), [#15](https://github.com/Personed/Contraprova/issues/15) | 4 |
| P1 | [#17 · Detectar remoção e enfraquecimento de testes embutidos em Krygo](https://github.com/Personed/Contraprova/issues/17) | Contraprova · auditoria de mudanças | [#5](https://github.com/Personed/Contraprova/issues/5), [#16](https://github.com/Personed/Contraprova/issues/16) | 4 |
| P1 | [#18 · Vincular o primeiro efeito divergente à matriz e proteger as gravações](https://github.com/Personed/Contraprova/issues/18) | Contraprova, Krygo e Brain | [#1](https://github.com/Personed/Contraprova/issues/1), [#2](https://github.com/Personed/Contraprova/issues/2), [#11](https://github.com/Personed/Contraprova/issues/11), [#14](https://github.com/Personed/Contraprova/issues/14), [#15](https://github.com/Personed/Contraprova/issues/15) | 4 |

**Critério para avançar**

O executor identifica o primeiro efeito divergente do piloto, reconhece testes embutidos e preserva os quatro estados corrigidos. Uma gravação inválida fica inconclusiva.

## M5 · Experiência unificada e piloto de equipe

Medir a fila antes de otimizar. Entregar a experiência, testar restauração e reunir os resultados na [#24](https://github.com/Personed/Contraprova/issues/24).

| Prioridade | Issue | Componentes | Depende de | Tarefas |
|---|---|---|---|---:|
| P1 | [#19 · Oferecer instalação guiada e configuração única por projeto](https://github.com/Personed/Contraprova/issues/19) | Contraprova · distribuição e painel | [#10](https://github.com/Personed/Contraprova/issues/10), [#11](https://github.com/Personed/Contraprova/issues/11), [#12](https://github.com/Personed/Contraprova/issues/12), [#15](https://github.com/Personed/Contraprova/issues/15) | 4 |
| P1 | [#20 · Construir a revisão da entrega com decisão, matriz e comparação da correção](https://github.com/Personed/Contraprova/issues/20) | Contraprova · experiência de revisão | [#6](https://github.com/Personed/Contraprova/issues/6), [#12](https://github.com/Personed/Contraprova/issues/12), [#13](https://github.com/Personed/Contraprova/issues/13), [#17](https://github.com/Personed/Contraprova/issues/17), [#18](https://github.com/Personed/Contraprova/issues/18) | 4 |
| P1 | [#21 · Garantir atendimento da fila e medir o custo de cada etapa](https://github.com/Personed/Contraprova/issues/21) | Contraprova · persistência e observabilidade | [#3](https://github.com/Personed/Contraprova/issues/3), [#11](https://github.com/Personed/Contraprova/issues/11) | 4 |
| P2 | [#22 · Reduzir preparações repetidas sem perder cobertura ou detecção de instabilidade](https://github.com/Personed/Contraprova/issues/22) | Contraprova · executor e benchmarks | [#15](https://github.com/Personed/Contraprova/issues/15), [#18](https://github.com/Personed/Contraprova/issues/18), [#21](https://github.com/Personed/Contraprova/issues/21) | 4 |
| P1 | [#23 · Ensaiar atualização, restauração e reversão das integrações](https://github.com/Personed/Contraprova/issues/23) | Contraprova e Brain · operação | [#4](https://github.com/Personed/Contraprova/issues/4), [#9](https://github.com/Personed/Contraprova/issues/9), [#11](https://github.com/Personed/Contraprova/issues/11), [#18](https://github.com/Personed/Contraprova/issues/18), [#19](https://github.com/Personed/Contraprova/issues/19), [#21](https://github.com/Personed/Contraprova/issues/21) | 4 |
| P1 | [#24 · Validar o produto unificado em dois projetos e decidir a liberação](https://github.com/Personed/Contraprova/issues/24) | Contraprova · aceite do produto integrado | [#19](https://github.com/Personed/Contraprova/issues/19), [#20](https://github.com/Personed/Contraprova/issues/20), [#21](https://github.com/Personed/Contraprova/issues/21), [#22](https://github.com/Personed/Contraprova/issues/22), [#23](https://github.com/Personed/Contraprova/issues/23) | 5 |

**Critério para avançar**

Uma equipe completa os dois perfis de ponta a ponta. Há registro da restauração, do custo observado, das limitações e da decisão de lançamento.

## Quando encerrar uma issue

1. Cumprir a lista de tarefas e demonstrar os critérios de aceite com uma reprodução positiva e uma negativa.
2. Vincular a revisão testada, os PRs e a CI aplicável. Documentar qualquer incompatibilidade ou limitação residual no componente afetado.
3. Para persistência e contratos, anexar o ensaio de atualização, repetição e recuperação. Para o painel, anexar evidência com dados sintéticos.
4. Confirmar que as dependências estão entregues e os consumidores usam versões compatíveis. Evitar o fechamento automático pela primeira parte de uma mudança distribuída.
5. Fechar o marco após comprovar seu resultado. Registrar a decisão final e as pendências residuais na [#24](https://github.com/Personed/Contraprova/issues/24).
