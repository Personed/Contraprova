# Plano de execução · v1.0 Comercial

[SDD](SDD.md) · [Cenários P0](P0.md) · [Validação](VALIDACAO.md) · [Milestones](https://github.com/Personed/Contraprova/milestones) · [Decisão de lançamento](https://github.com/Personed/Contraprova/issues/26)

**M0, M2 e M3 encerrados.** A [PR #27](https://github.com/Personed/Contraprova/pull/27) concluiu #1, #2 e #3 com [CI verde na main](https://github.com/Personed/Contraprova/actions/runs/50561117060). A [PR #28](https://github.com/Personed/Contraprova/pull/28) concluiu #9, #7 e #8 com [CI verde na main](https://github.com/Personed/Contraprova/actions/runs/50562702654). A [PR #29](https://github.com/Personed/Contraprova/pull/29) concluiu #10 a #13 do [M3](M3.md) com [CI verde na main](https://github.com/Personed/Contraprova/actions/runs/50565015334). Se um P0 reabrir, interromper a entrega da versão.

O escopo comercial tem **12 issues e 55 itens de checklist**, incluindo os quatro itens da decisão final. O andamento é registrado nas próprias issues. O [marco comercial](https://github.com/Personed/Contraprova/milestone/7) reúne a validação do Stripe e o aceite da versão. Os três marcos técnicos mantêm as respectivas implementações. A porcentagem do marco comercial, isoladamente, não representa o avanço dos três.

## Ordem de execução

| Marco | Issues | Itens | Quando encerrar |
|---|---:|---:|---|
| [M0 · P0 — Integridade das provas e dos Checks](https://github.com/Personed/Contraprova/milestone/1) | 3 | 18 | As três garantias foram demonstradas contra os defeitos originais, com testes positivos, negativos e concorrentes |
| [M2 · Brain embutido no PostgreSQL](https://github.com/Personed/Contraprova/milestone/3) | 3 | 12 | O mesmo PostgreSQL atende memória e coordenação com rollback, busca textual e vetorial |
| [M3 · MCP unificado e identidade por projeto](https://github.com/Personed/Contraprova/milestone/4) | 4 | 16 | Um Bearer por projeto permite as operações autorizadas no único endpoint MCP |
| [v1.0 Comercial](https://github.com/Personed/Contraprova/milestone/7) | 2 | 9 | Stripe BRL validado e os quatro requisitos aprovados na [#26](https://github.com/Personed/Contraprova/issues/26) |

```mermaid
flowchart TD
    A["#1 Cobertura"] --> B["#2 Origem"]
    B --> P["M0 encerrado"]
    C["#3 Validade dos Checks"] --> P
    P --> D["M2 encerrado"]
    D --> E["M3 · MCP por projeto"]
    P --> F["#25 Stripe BRL"]
    E --> G["#26 Aceite dos quatro requisitos"]
    F --> G
    P --> G
```

### M0 · Integridade antes de qualquer funcionalidade

| Issue | Pré-requisito | Itens |
|---|---|---:|
| [#1 · Exigir que a prova de correção cubra a regressão original](https://github.com/Personed/Contraprova/issues/1) | Pode começar | 6 |
| [#2 · Preservar a exigência de prova do executor após importações](https://github.com/Personed/Contraprova/issues/2) | [#1](https://github.com/Personed/Contraprova/issues/1) | 6 |
| [#3 · Invalidar Checks quando a base, os PRs ou a política mudarem](https://github.com/Personed/Contraprova/issues/3) | Pode começar | 6 |

Implementar #1 e #2 com ativação conjunta. Exigir as propriedades formais e os ensaios do [roteiro P0](P0.md). Nenhum resultado inconclusivo libera o marco.

### M2 · Brain embutido

| Issue | Pré-requisito | Itens |
|---|---|---:|
| [#9 · Embutir o Brain no PostgreSQL com pgvector e tsvector](https://github.com/Personed/Contraprova/issues/9) | M0 fechado | 4 |
| [#7 · Renovar e liberar reservas em transações locais do PostgreSQL](https://github.com/Personed/Contraprova/issues/7) | [#9](https://github.com/Personed/Contraprova/issues/9) | 4 |
| [#8 · Reservar tarefas e salvar checkpoints de forma atômica no PostgreSQL](https://github.com/Personed/Contraprova/issues/8) | [#7](https://github.com/Personed/Contraprova/issues/7) e [#9](https://github.com/Personed/Contraprova/issues/9) | 4 |

A #9 cria o esquema e a camada de acesso. A #7 estabelece a validade da reserva e a #8 a utiliza para atribuição e checkpoints. Trabalhar somente em Node 24 ESM e no PostgreSQL do Contraprova.

### M3 · MCP unificado

| Issue | Pré-requisito | Itens |
|---|---|---:|
| [#10 · Autorizar o MCP com token Bearer por projeto no Contraprova](https://github.com/Personed/Contraprova/issues/10) | M0 e M2 fechados | 4 |
| [#11 · Vincular decisões, checkpoints e provas em uma única transação PostgreSQL](https://github.com/Personed/Contraprova/issues/11) | [#10](https://github.com/Personed/Contraprova/issues/10), [#9](https://github.com/Personed/Contraprova/issues/9) e [#8](https://github.com/Personed/Contraprova/issues/8) | 4 |
| [#12 · Consultar o PostgreSQL diretamente pelo endpoint MCP unificado](https://github.com/Personed/Contraprova/issues/12) | [#10](https://github.com/Personed/Contraprova/issues/10) e [#11](https://github.com/Personed/Contraprova/issues/11) | 4 |
| [#13 · Registrar decisões, tarefas, reservas e checkpoints pelo MCP](https://github.com/Personed/Contraprova/issues/13) | [#7](https://github.com/Personed/Contraprova/issues/7), [#8](https://github.com/Personed/Contraprova/issues/8), [#10](https://github.com/Personed/Contraprova/issues/10), [#11](https://github.com/Personed/Contraprova/issues/11), [#12](https://github.com/Personed/Contraprova/issues/12) | 4 |

A #11 liga decisões e provas por transação local. A #12 lê as tabelas diretamente e a #13 expõe a coordenação. As melhorias de revisão do M1 ficam fora do MCP inicial.

### Aceite comercial

| Issue | Pré-requisito | Itens |
|---|---|---:|
| [#25 · Validar a assinatura em BRL no Stripe de ponta a ponta](https://github.com/Personed/Contraprova/issues/25) | M0 fechado | 5 |
| [#26 · Decidir o lançamento da v1.0 Comercial com quatro critérios de aceite](https://github.com/Personed/Contraprova/issues/26) | M0, M2 e M3 fechados e [#25](https://github.com/Personed/Contraprova/issues/25) validada | 4 |

A #25 reúne o [ensaio no Stripe de teste](STRIPE.md) e a [conferência da configuração comercial](https://github.com/Personed/Contraprova/issues/25#issuecomment-7890348345) do candidato `5a9eb6f`. A #26 exige o mesmo candidato para as quatro evidências do [roteiro de validação](VALIDACAO.md). Fechar o escopo não autoriza publicação nem cobrança.

## Fora da versão

As 14 issues abaixo ficam em P2. Nenhuma é pré-requisito direto ou indireto da #26. Preservar o histórico técnico para reavaliar o trabalho após o lançamento.

### [M1 · Pós-v1 — Regras, regressões e revisão de PRs](https://github.com/Personed/Contraprova/milestone/2)

- [#4 · Manter regressões protegidas tratáveis ao substituir uma regra](https://github.com/Personed/Contraprova/issues/4)
- [#5 · Distinguir o resultado individual, as interações e o risco do lote no Check](https://github.com/Personed/Contraprova/issues/5)
- [#6 · Mostrar mínimos inconclusivos e localizar todas as provas elegíveis](https://github.com/Personed/Contraprova/issues/6)

### [M4 · CONGELADO — Krygo após a v1 comercial](https://github.com/Personed/Contraprova/milestone/5)

**Congelamento formal.** Exigir uma nova decisão explícita depois da v1 comercial para retomar o M4. O adaptador do Contraprova isolado em Docker é o único executor da v1. Excluir Krygo do build, das imagens, das dependências, das medições e da CI obrigatória.

- [#14 · Oferecer diagnóstico de replay do Krygo em JSON versionado](https://github.com/Personed/Contraprova/issues/14)
- [#15 · Compilar e executar cenários Krygo em ambiente isolado](https://github.com/Personed/Contraprova/issues/15)
- [#16 · Indexar declarações e testes .kg no contexto do projeto](https://github.com/Personed/Contraprova/issues/16)
- [#17 · Detectar remoção e enfraquecimento de testes embutidos em Krygo](https://github.com/Personed/Contraprova/issues/17)
- [#18 · Vincular o primeiro efeito divergente à matriz e proteger as gravações](https://github.com/Personed/Contraprova/issues/18)

### [M5 · Pós-v1 — Experiência e piloto ampliado](https://github.com/Personed/Contraprova/milestone/6)

- [#19 · Oferecer instalação guiada e configuração única por projeto](https://github.com/Personed/Contraprova/issues/19)
- [#20 · Construir a revisão da entrega com decisão, matriz e comparação da correção](https://github.com/Personed/Contraprova/issues/20)
- [#21 · Garantir atendimento da fila e medir o custo de cada etapa](https://github.com/Personed/Contraprova/issues/21)
- [#22 · Reduzir preparações repetidas sem perder cobertura ou detecção de instabilidade](https://github.com/Personed/Contraprova/issues/22)
- [#23 · Ensaiar atualização, restauração e reversão das integrações](https://github.com/Personed/Contraprova/issues/23)
- [#24 · Avaliar o piloto ampliado com Krygo após a retomada do M4](https://github.com/Personed/Contraprova/issues/24)

A #24 decide se o piloto posterior merece ampliação. A única decisão sobre a primeira versão comercial é a #26.

## Como registrar a conclusão

- Trabalhar na issue que contém a lista de tarefas. Vincular o PR e a revisão testada. Marcar cada item somente com sua evidência.
- Para os P0, anexar a falha na revisão de origem, o controle positivo e negativo após a correção e o resultado de CI. Registrar os limites do que o teste demonstra.
- Para persistência e integração, testar migração, concorrência, repetição e recuperação no PostgreSQL real. Anexar resultados sem tokens nem dados pessoais.
- Encerrar cada marco técnico somente depois de todas as suas issues e da validação correspondente. Na #26, registrar a decisão final do titular para o candidato verificado.
