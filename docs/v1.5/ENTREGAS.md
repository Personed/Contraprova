# Concorrência, reentregas e webhooks fora de ordem

Dois consumidores podem ler que um lançamento é novo e gravá-lo duas vezes. Um webhook pode chegar depois de uma versão mais recente e desfazer a atualização. Use **Simular entregas** para reproduzir os dois casos no mesmo incidente e conferir cada correção isoladamente.

## Reproduzir o exemplo do painel

1. [Habilite a reprodução](REPRODUCAO.md#habilitar-o-executor) com o servidor e o executor atualizados. O servidor requer `ENCRYPTION_KEY`. O executor usa `CP_MODE=docker`, `CP_REPLAY=1` e a imagem local `pgvector/pgvector:pg17`. Ele anuncia `deliveries: 1` automaticamente. Executores antigos continuam atendendo trabalhos compatíveis. A retomada de um ensaio exige a mesma imagem da primeira reserva.
2. Como titular, abra **Integrações → Incidentes → Abrir incidentes**. Escolha **Simular entregas** e confira o exemplo abaixo. Use dados sintéticos ou previamente anonimizados. Revise e selecione **Autorizar versão**.
3. Selecione **Reproduzir**, confirme e abra **Executor**. Confira as duas repetições, a semente, a primeira divergência e as sequências original e reduzida. Cada pedido consome uma análise, incluindo as duas repetições e a redução.
4. Prepare uma nova versão para cada linha da tabela a seguir. Mantenha o incidente, a semente e as entregas. Altere apenas as políticas indicadas.

```json
{
  "format": "counter/deliveries/1",
  "kind": "synthetic",
  "seed": 55,
  "policy": { "write": "check", "webhook": "arrival" },
  "deliveries": [
    { "service": "ledger", "target": "r1", "version": 1, "sentMs": 0, "copies": 2, "barrier": "b1" },
    { "service": "webhook", "target": "r2", "version": 1, "sentMs": 0, "delayMs": 1200 },
    { "service": "webhook", "target": "r2", "version": 2, "sentMs": 30, "fault": "after", "retryMs": 60 }
  ]
}
```

| Escrita | Webhook | Resultado esperado com a semente 55 |
| --- | --- | --- |
| `check` | `arrival` | Duas leituras encontram o lançamento ausente. A segunda gravação na etapa 4 duplica o efeito em +0 ms. A redução conserva 4 das 11 etapas. |
| `atomic` | `arrival` | O lançamento ocorre uma vez. A versão 2 chega em +30 ms e perde a confirmação. A reentrega em +90 ms é ignorada. Na etapa 11, a versão 1 sobrescreve a 2 em +1200 ms. A redução conserva 7 etapas. |
| `atomic` | `version` | Um lançamento e uma atualização para a versão 2. A cópia concorrente, a reentrega e a versão antiga são ignoradas nas duas repetições. |

Para isolar a confirmação perdida, deixe somente a terceira entrega e use `write` igual a `always` com `webhook` igual a `arrival`. O novo envio duplica o efeito em +90 ms. Troque a escrita para `atomic` e confira que a segunda tentativa foi ignorada.

## Como montar o plano

O instante de observação do incidente é o zero virtual. O executor avança entre instantes sem aguardar o tempo indicado. O tempo real só controla prazos de execução e de reserva. A identidade de uma operação é a combinação de serviço, recurso e versão. Uma cópia ou tentativa conserva essa identidade.

| Campo | Regra |
| --- | --- |
| `kind`, `seed` | Use `synthetic` ou `redacted`. A semente inteira de 0 a 4294967295 desempata ações simultâneas. |
| `deliveries` | De 1 a 12 entregas. Até 24 tentativas no total, incluindo cópias e reenvios. |
| `service`, `target`, `version` | `ledger` registra um lançamento e `webhook` atualiza um recurso. Use aliases de `r1` a `r8` e versões inteiras de 1 a 999999. Os serviços têm estados separados. |
| `sentMs`, `delayMs` | Envio e atraso em milissegundos inteiros de 0 a 60000 cada. A chegada é a soma dos dois. O atraso padrão é zero. |
| `copies`, `barrier` | De 1 a 3 cópias no total, com padrão 1. Uma barreira opcional de `b1` a `b8` exige duas ou mais cópias participantes, inclusive de entregas diferentes. Cada participante lê quando fica pronto. Todos esperam a última leitura para escrever. Sem barreira, leitura e escrita formam um bloco. |
| `fault`, `retryMs` | Falha opcional na primeira cópia. `before` interrompe a tentativa antes da leitura e só o reenvio participa da barreira. `after` perde a confirmação após a escrita e repete sem barreira. Quando há falha, informe o intervalo inteiro de 1 a 60000 ms até a única nova tentativa. |
| `policy.write` | `always` tenta gravar mesmo em reentregas. `check` decide pela leitura prévia. `atomic` impõe unicidade no PostgreSQL ao gravar. |
| `policy.webhook` | `arrival` aplica por ordem de chegada. `version` só permite que uma versão maior substitua a atual, na própria escrita. |

## Interpretar a evidência

O simulador prioriza as leituras com barreira no mesmo instante. A semente fixa a ordem relativa dos demais blocos. A primeira escrita aplicada que deveria ser ignorada recebe a marca `duplicate_write` ou `stale_webhook`. A sequência mostra o instante virtual, a entrega, a cópia, a tentativa, a ação e o efeito. A numeração das etapas começa em 1.

O redutor retira uma cópia por vez junto com a eventual nova tentativa. Recomeça em estado vazio, mantém os desempates originais e recalcula a liberação das barreiras. Só aceita a remoção se a primeira divergência mantiver motivo, entrega, cópia, tentativa e instante. Repete até que nenhuma remoção individual preserve a falha. A sequência resultante pode ter mais etapas que o mínimo global.

Em cada uma das duas repetições, o PostgreSQL executa a sequência completa e, quando há divergência, a reduzida com estado separado. A API recalcula os efeitos esperados e confere os dois relatos. Repetições distintas ficam inconclusivas. Evidências truncadas, campos extras ou relatos iguais incompatíveis com o modelo são recusados. Uma divergência confirmada reprova o ensaio.

## Limites, privacidade e reversão

- O executor intercala instruções em ordem controlada numa sessão de PostgreSQL por repetição. O teste de integração também usa duas sessões reais. A aprovação vale para o plano e a ordem ensaiados. O ensaio não executa o código da aplicação, não explora todas as ordens possíveis e não cria regressões protegidas.
- Os serviços são simulados em tabelas temporárias dentro de um container sem rede. O plano rejeita campos livres, SQL, URLs, cabeçalhos e credenciais. Os valores numéricos, tempos e aliases aparecem no relatório. Substitua identificadores reais antes da autorização, inclusive em `redacted`.
- A fonte cifrada segue o [descarte da reprodução com estado](REPRODUCAO.md#isolamento-descarte-e-reversão). O projeto admite até 20 fontes ativas entre os dois formatos. A fonte expira após 24 horas ou junto com o incidente, o que ocorrer primeiro. O resumo sanitizado permanece.
- Para reverter, suspenda os novos pedidos, descarte as fontes de entregas e aguarde o fim dos containers. Volte o servidor e os executores à versão anterior. Remover `CP_REPLAY` desativa ambos os formatos no executor. Não há migração do banco persistente.

Para tornar a divergência uma [regressão protegida](PROTECAO.md), selecione **Proteger incidente** na reprodução com falha. A confirmação da correção exige uma regra revisada e uma nova medição sobre os dois commits.

## Verificar no repositório

Use Node.js 24 com as dependências instaladas. A primeira linha executa os testes do modelo, do PostgreSQL embarcado, da fila e do painel. Para incluir as duas sessões reais, defina `CP_TEST_POSTGRES` apontando para um PostgreSQL descartável com pgvector. O teste Docker requer a imagem local e verifica o ZIP gerado a partir de `HEAD`.

```sh
node --test --test-concurrency=1 --test-name-pattern='#55' test/deliveries.test.mjs test/replay.test.mjs
CP_TEST_DOCKER=1 node --test --test-name-pattern='Execução local · #55' test/platform.test.mjs
npm test
npm run smoke
```
