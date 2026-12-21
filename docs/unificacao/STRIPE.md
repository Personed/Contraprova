# Assinaturas em BRL · teste e operação

[Issue #25](https://github.com/Personed/Counter/issues/25) · [Planos](../../platform/common.mjs) · [Integração](../../platform/billing.mjs) · [Validação comercial](VALIDACAO.md)

## Candidato comercial de 20/12/2026

O [ensaio de `5a9eb6f`](https://github.com/Personed/Counter/issues/25#ensaio-na-main-em-20-de-dezembro-de-2026) confirmou o Checkout e a troca de plano no Portal hospedado em modo de teste. Os eventos foram consultados na API do sandbox e assinados localmente para o envio ao receptor. A conferência do banco identificou 13 eventos distintos e 13 registros de auditoria. O ciclo terminou em Free após o cancelamento efetivo.

Na [conferência comercial](https://github.com/Personed/Counter/issues/25#issuecomment-7890348345), a própria implantação validou os preços em BRL, o Portal, o destino e os arquivos públicos. A Stripe entregou dois eventos assinados de configuração do Portal. O receptor confirmou o ambiente e a assinatura e retornou HTTP 200 com `ignored: true`. Esse tipo de evento não altera cotas. Depois da verificação, o destino voltou aos dez eventos de cobrança e o comando de início voltou a `npm start`. O teste sem assinatura recebeu 400.

O navegador preservou `/#planos` e pediu o primeiro acesso. O [retorno autenticado](../../test/billing.test.mjs) foi verificado em ambiente isolado, com sessão de titular secundário, PostgreSQL descartável e Stripe simulada. A chave de leitura usada para conferir a configuração não cria sessões de Checkout ou Portal. Mantenha as compras pausadas até autorizar a operação comercial e conferir as permissões necessárias.

## Conferência complementar de 19/12/2026

Na [PR #30](https://github.com/Personed/Counter/pull/30), o teste de regressão reproduziu HTTP 200 ao recuperar uma sessão em USD para uma oferta em BRL. A [correção](https://github.com/Personed/Counter/commit/dfacec49eceff8896af671221a0278c32bcda40f) fixa a moeda em BRL e desativa a conversão automática em novos pedidos. O servidor confere a moeda da sessão e a da assinatura, além da moeda do preço. Uma sessão divergente recebe 409. Uma assinatura em outra moeda não concede acesso pago. Uma consulta incompleta, sem a moeda da assinatura ativa, recebe 503 para reentrega sem gravar a alteração.

Usamos um segundo sandbox temporário, um espaço secundário, Node 24.24.0 e PostgreSQL 17.12 com pgvector 0.8.0. O catálogo tinha três preços e uma opção adicional em USD no Pro. A conferência pelo comando `npm run stripe:check -- --local-listener` aprovou o catálogo e o portal. Arquivar o produto Developer bloqueou a oferta no verificador e no Checkout. Reativamos o produto antes de terminar.

| Etapa | Resultado observado |
| --- | --- |
| Checkout repetido | Os dois pedidos apontaram para …RMeEv em BRL, 7.990 centavos. Free manteve 30 análises. Expiramos essa sessão antes de criar a assinatura pela API |
| Assinatura e portal | Uma assinatura …wXRYW passou de Pro (2.000) para Team (5.000). Duas solicitações de portal devolveram URLs distintas |
| Pausa e renovação | Após reiniciar com a pausa ativa, nenhuma oferta apareceu e o portal continuou acessível. O primeiro ciclo acelerado gerou valor zero. Ao substituir o item por outro do mesmo preço Team, o novo ciclo gerou a fatura …Srqou de R$ 199,90 |
| Falha e recuperação | O Stripe recusou o pagamento de teste. Free (30) durante o atraso. Quitamos a mesma fatura com um método de teste aprovado e o Team recuperou 5.000 |
| Reentrega e cancelamento | O cancelamento agendado manteve o Team. A alteração de um byte no corpo recebeu 400. Dois reenvios assinados de …IBFxr foram ignorados. O cancelamento efetivo devolveu o espaço ao Free (30). A pausa impediu a recompra com 409 e preservou o portal |
| Retomada | Um novo processo leu Free e as 17 auditorias. Após retirar a pausa, dois pedidos reutilizaram …UNNUo em BRL. Expiramos a sessão e conferimos que a única assinatura estava cancelada |

A CLI encaminhou 17 eventos com HTTP 200. Uma consulta independente ao PostgreSQL confirmou 17 eventos e 17 auditorias. Os reenvios usaram a assinatura de teste do SDK. Os testes do verificador também cobriram uma origem HTTPS local com certificado de teste, catálogo real do sandbox e destino de webhook simulado.

**Limites da evidência.** O navegador não alcançou o endereço local nesta rodada. A criação da assinatura, a troca e o cancelamento foram feitos pela API de teste. O percurso hospedado abaixo pertence à [revisão anterior](https://github.com/Personed/Counter/tree/6153a8e645895bb31361d218c572e94e3c152a52). O [ensaio de 20/12](#candidato-comercial-de-20122026) cobre o percurso hospedado no candidato final. Não houve cobrança real.

## Checkout hospedado de 19/12/2026

O titular de um espaço secundário completou o Checkout hospedado e trocou o Pro pelo Team no portal de um sandbox temporário do Stripe. O cliente `…kceMG` teve uma única assinatura `…XqPK9`, cancelada ao final. Todos os objetos consultados eram de teste. O espaço inicial, administrado pelo servidor, recebeu HTTP 409 ao tentar comprar.

O ensaio usou Node 24.24.0 ESM, PostgreSQL 17 com pgvector, SDK Stripe 23.4.0 e Stripe CLI 1.57.0. O verificador consultou os três preços mensais em BRL e o portal `…sHnpg`. O portal permitia alterar o preço entre as três ofertas, atualizar o pagamento e agendar o cancelamento.

| Oferta | Final do ID | Centavos por mês | Análises por mês |
| --- | --- | ---: | ---: |
| Developer | …TcCJb | 2.990 | 500 |
| Pro | …UMbwR | 7.990 | 2.000 |
| Team | …RLAQj | 19.990 | 5.000 |

| Etapa | Evidência de teste | Plano e limite observados |
| --- | --- | --- |
| Pedido repetido | Mesma sessão aberta …VJTmT nas duas solicitações. Antes dos eventos, nenhum acesso pago | Free · 30 |
| Compra aprovada | Checkout completo, fatura …x3zmw de R$ 79,90 paga, evento …xNXkU | Pro · 2.000 |
| Troca pelo portal | Duas sessões de portal distintas, mudança confirmada pelo titular, evento …Bs4GN | Team · 5.000 |
| Renovação acelerada | Estado `trialing` seguido de `active`. A fatura de ciclo …X6rXx transferiu R$ 0,02 de ajuste para o ciclo seguinte | Team · 5.000 |
| Pagamento recusado | Fatura de ciclo …q6qfi em aberto, `card_declined`, evento …druQf e assinatura `past_due`. Segundo projeto recusado com 409 | Free · 30 |
| Recuperação | A mesma fatura passou a paga por R$ 199,92, com R$ 199,90 do Team e R$ 0,02 do saldo anterior. Eventos …fGwVH e …fPn3F | Team · 5.000 |
| Cancelamento agendado | `cancel_at_period_end=true`, assinatura ainda ativa. Reenvio de …0otPL manteve 20 eventos e 20 registros de auditoria | Team · 5.000 |
| Cancelamento efetivo | Assinatura encerrada pela API de teste, evento …q29P0. Após reabrir o servidor, o limite de um projeto continuou em vigor | Free · 30 |

**Como o ciclo foi acelerado.** A chave temporária não permitia usar Test Clocks. Mudar a âncora de cobrança gerou uma fatura de atualização zerada. Para exercitar a renovação, usamos períodos curtos de teste na mesma assinatura. No último, substituímos o item pelo mesmo preço Team, com quantidade um e sem rateio. Aguardamos o Stripe criar a fatura `subscription_cycle`, adiantamos a finalização e solicitamos o pagamento pela API de teste. O Stripe registrou a recusa e a quitação posterior. O ensaio não mediu o prazo das retentativas automáticas.

**Entregas e reinício.** A CLI encaminhou os eventos ao servidor local e obteve 20 respostas HTTP 200. Uma conexão caiu durante o reinício da API. Recuperamos o evento …0otPL pela API do sandbox e o reenviamos duas vezes com assinatura local do SDK. A primeira entrega recuperou a atualização e a outra foi ignorada. O PostgreSQL terminou com **21 eventos distintos e 21 auditorias**. Em bases descartáveis separadas, reaplicamos eventos do sandbox com o vínculo de cliente e espaço, reconsultamos o Stripe e lemos o resultado em outro processo Node. As leituras confirmaram Team ativo, Free por atraso, Team recuperado e Free após cancelamento.

O retorno HTTPS usou um endereço de exemplo. A conferência do plano ocorreu pela API do Counter. Essa rodada não verificou o destino público, o redirecionamento ao domínio definitivo nem a configuração comercial. Nenhuma cobrança real foi efetuada.

## Reproduzir em teste

1. Instale as dependências com `npm ci --ignore-scripts`. Prepare um PostgreSQL descartável com a extensão `vector` e configure o servidor conforme o [guia de instalação](../VERTRACLOUD.md). Separe banco, credenciais e domínio dos usados em produção.
2. No sandbox, crie os preços da tabela com cobrança recorrente mensal, valor fixo por unidade e quantidade um. Configure produtos, preços e portal conforme o [guia de integrações](../INTEGRACOES.md#stripe). Guarde os segredos em variáveis privadas. Use dados fictícios e [métodos de pagamento de teste](https://docs.stripe.com/testing).
3. Em ambiente público de teste, confira o destino abaixo e execute `npm run stripe:check` na mesma revisão implantada. Localmente, use a CLI autenticada no mesmo sandbox, ajuste a porta e guarde o segredo do listener em `STRIPE_WEBHOOK_SECRET` antes de iniciar o servidor.

```sh
stripe listen --forward-to http://127.0.0.1:3000/api/hooks/stripe
```

Em outro terminal com a configuração de teste, execute os comandos abaixo. O modo local verifica catálogo e portal, dispensando apenas a busca do destino público.

```sh
npm run check
npm run stripe:check -- --local-listener
npm run dev
```

4. Mantenha a conta inicial como controle. Crie um segundo titular em um espaço Free e registre um projeto. Repita o pedido antes de pagar, compare a sessão e confirme que o painel continua Free. Complete o Checkout de teste e mantenha **Planos** aberto na mesma aba. Se a entrega atrasar, confira a mensagem de confirmação e a ausência de botões de compra. Após a entrega, confira a nova cota sem recarregar. Abra o portal, saia, reabra e troque o preço. O editor do Team deve receber 403 ao solicitar compra ou portal.
5. Para [ensaiar ciclos](https://docs.stripe.com/billing/testing/test-clocks), use um cliente de teste compatível com simulação ou reproduza o ciclo acelerado descrito acima. Atribua à assinatura de teste um método que possa ser anexado e falhe ao cobrar. Após a recusa, verifique a cota e o bloqueio de novos projetos. Restaure o método aprovado e pague a fatura aberta. Agende e depois efetive o cancelamento. Confira o histórico e o estado em um novo processo.
6. Registre apenas sufixos dos IDs, ambientes, valores, contagens, plano e limites. Nunca anexe chaves, cabeçalhos de assinatura, URLs de sessões, dados pessoais ou de cartão. Encerre a assinatura e o listener e descarte os segredos temporários.

## Cupons e total zero

Em novos pedidos, o Counter usa `payment_method_collection=if_required`. Se o titular informar um código, o servidor consulta a Stripe, confere o cliente e envia `discounts[0][promotion_code]` ao criar a sessão. O redirecionamento exige o mesmo ID e um desconto positivo confirmado pela Stripe. Se o campo ficar vazio, o servidor usa `allow_promotion_codes=true` para oferecer o resgate na página hospedada.

Reenvios mantêm os parâmetros originais e a mesma chave idempotente, inclusive após falhas de comunicação. Um pedido em aberto mantém o desconto original até expirar. Uma recusa explícita da Stripe no parâmetro de descontos libera a reserva para correção. Confira a [permissão de leitura](../INTEGRACOES.md#cupons-no-checkout) antes da publicação.

1. No sandbox, crie um cupom de 100% com duração permanente, limitado ao produto Pro e a um resgate. Use um espaço Free de validação sem meio de pagamento. Gere um código de validade curta e limite o resgate ao cliente do espaço quando já estiver vinculado.
2. Escolha **Pro** no painel e informe o código antes de abrir o Checkout. Confira cliente, preço, quantidade, desconto e origem do retorno na única sessão criada pelo Counter.
3. Confirme apenas se a página mostrar R$ 0,00 agora e nas renovações, sem pedir cartão. Confira a volta a `/#planos`, a cota de 2.000 análises e a persistência após recarregar.
4. Verifique uma única sessão, uma assinatura e uma fatura de total zero. Confira a entrega dos eventos e a ausência de cobranças. Cancele a assinatura de validação sem rateio ou nova fatura e confirme a volta ao Free.

## Retorno do Checkout

O retorno de sucesso de um novo pedido inclui um identificador aleatório. O painel remove esse parâmetro do endereço, preserva `/#planos` e só acompanha um pedido pendente que corresponda ao espaço autenticado do titular. O cancelamento e o portal mantêm o endereço direto. Pedidos anteriores à mudança preservam os parâmetros originais em reenvios com a mesma chave idempotente.

Durante a espera, o painel consulta `GET /api/billing` após 1, 2, 4 e depois 8 segundos entre tentativas, sem sobrepor consultas. A rota lê o espaço no banco. Apenas o webhook pode aplicar a mudança de assinatura. A espera termina com a confirmação, ao sair da tela ou do espaço, ao encerrar a sessão ou após dois minutos. **Verificar novamente** inicia outra rodada de consultas.

## Webhook e testes automatizados

Registre o caminho exato `/api/hooks/stripe` para estes eventos do mesmo ambiente da chave. A [lista usada pelo servidor](../../platform/stripe-catalog.mjs) também alimenta a verificação de configuração.

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`
- `invoice.paid`, `invoice.payment_failed`

O servidor valida a assinatura sobre o corpo original, confere o ambiente e resolve o cliente pelo vínculo salvo. Consulta as páginas das assinaturas fora da transação e exige o espaço correto nos metadados. Só uma assinatura `active` ou `trialing` com um item de preço reconhecido e quantidade um libera a oferta. Se outra entrega alterar a revisão durante a consulta, o servidor lê o Stripe novamente. Depois de três conflitos, devolve 503 para permitir reentrega. A transação registra plano, evento e auditoria juntos. Os identificadores de eventos processados permanecem no banco para deduplicação, sem armazenar o corpo bruto.

Com `CP_TEST_POSTGRES` apontando para um banco de testes com pgvector, execute os comandos abaixo. A suíte usa respostas controladas para reproduzir atrasos, falhas de rede, rollback de auditoria, duplicatas entre réplicas, retomada em outro processo, isolamento e preservação do histórico. A CI dispensa credenciais Stripe.

```sh
node --test test/integrations.test.mjs
node --test --test-concurrency=1 test/billing*.test.mjs
npm test
npm run smoke
```

### Consulta incompleta ou ambígua

O Checkout exige uma resposta completa antes de oferecer outra sessão a um cliente já vinculado cuja reserva expirou. O webhook confere o campo `has_more` das assinaturas e dos itens antes de aplicar uma oferta. Confira o [formato de paginação](https://docs.stripe.com/api/pagination).

Se faltar o indicador de continuação, uma assinatura se repetir na leitura ou duas assinaturas do mesmo espaço estiverem simultaneamente `active` ou `trialing`, o servidor devolve 503. A cota anterior fica preservada e o evento permanece disponível para reentrega. Se a ambiguidade persistir, confira no Stripe o cliente, os vínculos do espaço e as assinaturas vigentes. Após resolver a divergência, reenvie o evento e confirme uma única atualização na auditoria.

## Operação comercial

**Conferência por implantação.** Em ambiente comercial autorizado, execute `npm run check` e depois `npm run stripe:check -- --live` com as variáveis da implantação. O segundo comando só faz leituras. Ele confere a origem HTTPS, o modo da chave, cada oferta configurada, os produtos e as opções do portal e a existência de um destino HTTPS habilitado com os eventos necessários. Compare o conjunto de ofertas com o catálogo que será publicado. O comando recusa o listener local nesse modo.

**Como conferir a implantação.** Execute o comando no diretório da revisão implantada. A chave precisa permitir a leitura dos produtos associados aos preços. O verificador faz GET sem credenciais em `/healthz`, `/` e `/console.mjs`. Exige HTTPS com validação TLS, resposta 200 sem redirecionamento, saúde positiva e conteúdo do HTML e do módulo idêntico ao dos arquivos locais. Se a CDN reescrever esses arquivos, a comparação falha. O listener local de teste dispensa essas leituras e a listagem de destinos. O servidor e o verificador usam o mesmo agente HTTPS do Node.

Confira separadamente o domínio escolhido, o SHA implantado do servidor, o retorno a `/#planos` no navegador e a correspondência entre o segredo guardado e o do destino. A listagem de destinos e os arquivos públicos não comprovam o recebimento de um evento assinado. Registre uma entrega válida, o ambiente, a revisão e o resultado sem expor segredos. Não use um pagamento real para fazer essa verificação.

### Diagnóstico opcional do receptor

Execute os comandos a partir de uma cópia de confiança que corresponda ao painel publicado. Use somente uma origem HTTPS da sua instalação. Nenhum dos dois diagnósticos cria clientes, sessões de cobrança ou assinaturas.

- `npm run stripe:check -- --public` usa apenas `APP_URL`. Depois de verificar a saúde e os arquivos públicos, envia `{}` sem assinatura a `/api/hooks/stripe`. Um **409 de configuração** indica que a integração ainda não está pronta. Confira `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET` juntas nas variáveis privadas da implantação e reinicie o servidor. Um **400 de assinatura inválida** indica que o servidor chegou à validação da assinatura. O teste não consulta a conta Stripe.
- `npm run stripe:check -- --probe` usa as credenciais de teste. Para conferir uma implantação comercial autorizada, use `npm run stripe:check -- --live --probe`. Após as leituras habituais, o verificador testa a permissão de leitura de assinaturas com uma consulta limitada a uma oferta. Em seguida, envia ao destino registrado duas versões de um evento sintético `counter.probe`, sem cliente e sem dados de pagamento. Com a assinatura gerada pelo SDK local, o corpo alterado deve receber 400 e o original deve receber 200 com `ignored: true`. A aplicação descarta esse tipo de evento antes de consultar assinaturas ou gravar dados.

**Limite da evidência.** O diagnóstico assinado compara o segredo local com o do receptor, sem confirmar o segredo guardado pela Stripe. Para o aceite, confira uma entrega legítima do Counter no histórico do destino e registre apenas o horário, o ambiente, o sufixo do ID e o resultado HTTP. Se não houver evento adequado, mantenha a evidência pendente. Preserve as credenciais e o cabeçalho de assinatura fora de logs e das issues.

### Pausa e retomada

**Suspender novas compras.** Defina `STRIPE_CHECKOUT_PAUSED=1` em todas as réplicas e reinicie. Confira se o painel oculta as opções de compra e se uma tentativa de novo Checkout retorna 409. Sessões já emitidas continuam válidas até o vencimento de 35 minutos. Se a interrupção tiver de ser imediata, expire no Stripe as sessões abertas desta instalação. Preserve preços, chaves, portal, webhooks e assinaturas. Confira uma abertura do portal e uma entrega assinada. Para retomar, valide o catálogo, restaure `STRIPE_CHECKOUT_PAUSED=0` e reinicie as réplicas.
