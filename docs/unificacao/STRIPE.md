# Assinaturas em BRL · teste e operação

[Issue #25](https://github.com/Personed/Contraprova/issues/25) · [Planos](../../platform/common.mjs) · [Integração](../../platform/billing.mjs) · [Validação comercial](VALIDACAO.md)

## Resultado de 19/12/2026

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

O retorno HTTPS usou um endereço de exemplo. A conferência do plano ocorreu pela API do Contraprova. O destino público, o redirecionamento ao domínio definitivo e a configuração comercial seguem pendentes. Nenhuma cobrança real foi efetuada.

## Reproduzir em teste

1. Instale as dependências com `npm ci --ignore-scripts`. Prepare um PostgreSQL descartável com a extensão `vector` e configure o servidor conforme o [guia de instalação](../VERTRACLOUD.md). Separe banco, credenciais e domínio dos usados em produção.
2. No sandbox, crie os preços da tabela com cobrança recorrente mensal, valor fixo por unidade e quantidade um. Configure produtos, preços e portal conforme o [guia de integrações](../INTEGRACOES.md#stripe). Guarde os segredos em variáveis privadas. Use dados fictícios e [métodos de pagamento de teste](https://docs.stripe.com/testing).
3. Em ambiente público de teste, confira o destino abaixo e execute `npm run stripe:check`. Localmente, use a CLI autenticada no mesmo sandbox, ajuste a porta e guarde o segredo do listener em `STRIPE_WEBHOOK_SECRET` antes de iniciar o servidor.

```sh
stripe listen --forward-to http://127.0.0.1:3000/api/hooks/stripe
```

Em outro terminal com a configuração de teste, execute os comandos abaixo. O modo local verifica catálogo e portal, dispensando apenas a busca do destino público.

```sh
npm run check
npm run stripe:check -- --local-listener
npm run dev
```

4. Mantenha a conta inicial como controle. Crie um segundo titular em um espaço Free e registre um projeto. Repita o pedido antes de pagar, compare a sessão e confirme que o painel continua Free. Complete o Checkout, aguarde as entregas e atualize **Planos**. Abra o portal, saia, reabra e troque o preço. O editor do Team deve receber 403 ao solicitar compra ou portal.
5. Para [ensaiar ciclos](https://docs.stripe.com/billing/testing/test-clocks), use um cliente de teste compatível com simulação ou reproduza o ciclo acelerado descrito acima. Atribua à assinatura de teste um método que possa ser anexado e falhe ao cobrar. Após a recusa, verifique a cota e o bloqueio de novos projetos. Restaure o método aprovado e pague a fatura aberta. Agende e depois efetive o cancelamento. Confira o histórico e o estado em um novo processo.
6. Registre apenas sufixos dos IDs, ambientes, valores, contagens, plano e limites. Nunca anexe chaves, cabeçalhos de assinatura, URLs de sessões, dados pessoais ou de cartão. Encerre a assinatura e o listener e descarte os segredos temporários.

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

## Operação comercial

**Conferência pendente da #25.** Em ambiente comercial autorizado, execute `npm run check` e depois `npm run stripe:check -- --live` com as variáveis da implantação. O segundo comando só faz leituras. Ele confere a origem HTTPS, o modo da chave, cada oferta configurada, os produtos e as opções do portal e a existência de um destino HTTPS habilitado com os eventos necessários. Compare o conjunto de ofertas com o catálogo que será publicado. O comando recusa o listener local nesse modo.

Confirme separadamente o domínio, o certificado TLS, o retorno a `/#planos` e a correspondência entre o segredo guardado e o do destino. A listagem de destinos não comprova a assinatura nem a entrega. Registre uma entrega válida, o ambiente, a revisão e o resultado sem expor segredos. Não use um pagamento real para fazer essa verificação.

**Suspender novas compras.** Defina `STRIPE_CHECKOUT_PAUSED=1` em todas as réplicas e reinicie. Confira se o painel oculta as opções de compra e se uma tentativa de novo Checkout retorna 409. Sessões já emitidas continuam válidas até o vencimento de 35 minutos. Se a interrupção tiver de ser imediata, expire no Stripe as sessões abertas desta instalação. Preserve preços, chaves, portal, webhooks e assinaturas. Confira uma abertura do portal e uma entrega assinada. Para retomar, valide o catálogo, restaure `STRIPE_CHECKOUT_PAUSED=0` e reinicie as réplicas.
