import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import Stripe from 'stripe'
import { site, rule, sample } from './helpers.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { failAudit } from './brain-helpers.mjs'
import { billing } from '../platform/billing.mjs'
import { plans } from '../platform/common.mjs'
import { matchPrice, catalogErrors } from '../platform/stripe-catalog.mjs'

const config = {
  APP_URL: 'https://app.example',
  STRIPE_SECRET_KEY: 'sk_test_local',
  STRIPE_WEBHOOK_SECRET: 'whsec_local',
  STRIPE_PRICE_DEVELOPER: 'price_developer',
  STRIPE_PRICE_PRO: 'price_pro',
  STRIPE_PRICE_TEAM: 'price_team',
  STRIPE_PORTAL_CONFIGURATION: 'bpc_local',
}
const price = (plan) => ({
  id: 'price_' + plan,
  product: { id: 'prod_' + plan, active: true, livemode: false },
  active: true,
  livemode: false,
  type: 'recurring',
  currency: 'brl',
  billing_scheme: 'per_unit',
  unit_amount: plans[plan].brl,
  recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
})
const customer = 'cus_assinante'
const sdk = new Stripe(config.STRIPE_SECRET_KEY)
const signed = (event) => {
  const raw = JSON.stringify(event, null, 2) + '\n'
  const sig = sdk.webhooks.generateTestHeaderString({ payload: raw, secret: config.STRIPE_WEBHOOK_SECRET })
  return [raw, sig]
}
const event = (id, type = 'invoice.paid', object = {}) => ({
  id,
  type,
  livemode: false,
  data: { object: { customer, ...object } },
})
const offline = () => new Stripe.errors.StripeConnectionError({ message: 'erro externo confidencial' })

async function setup(t, env = {}) {
  const calls = [],
    sessions = new Map(),
    portals = []
  const stripe = {
    webhooks: sdk.webhooks,
    customers: {
      create: async ({ metadata }, opts) => {
        assert.equal(opts.idempotencyKey, 'customer-' + metadata.workspace)
        return { id: customer, metadata, livemode: false }
      },
    },
    prices: { retrieve: async (id) => price(id.slice(6)) },
    checkout: {
      sessions: {
        create: async (body, { idempotencyKey: key }) => {
          calls.push({ body, key })
          if (!sessions.has(key))
            sessions.set(key, {
              id: 'cs_test_' + key,
              url: 'https://checkout.stripe.com/' + key,
              customer: body.customer,
              client_reference_id: body.client_reference_id,
              livemode: false,
              currency: 'brl',
              status: 'open',
              mode: body.mode,
              ...(body.discounts && {
                discounts: body.discounts,
                amount_subtotal: 7990,
                amount_total: 0,
                total_details: { amount_discount: 7990 },
              }),
            })
          return sessions.get(key)
        },
        retrieve: async (id) => [...sessions.values()].find((s) => s.id === id),
      },
    },
    billingPortal: {
      sessions: {
        create: async (body) => {
          portals.push(body)
          return {
            customer: body.customer,
            livemode: false,
            url: 'https://billing.stripe.com/' + portals.length,
          }
        },
      },
    },
    subscriptions: { list: async () => ({ data: [], has_more: false }) },
  }
  const f = await site(t, { stripe, env: { ...config, ...env } })
  const user = f.browser()
  await user.signup('assinante')
  const w = user.workspace
  const sub = (status = 'active', plan = 'team') => ({
    id: 'sub_team',
    customer,
    currency: 'brl',
    livemode: false,
    status,
    metadata: { workspace: w },
    items: { data: [{ price: price(plan), quantity: 1 }], has_more: false },
  })
  const publish = (...rows) => {
    stripe.subscriptions.list = async (params) => {
      assert.equal(params.customer, customer)
      assert.equal(params.status, 'all')
      return { data: rows, has_more: false }
    }
  }
  const hook = async (ev, expected = 200, mutate = (s) => s) => {
    const [raw, sig] = signed(ev)
    const resp = await fetch(f.root + '/api/hooks/stripe', {
      method: 'POST',
      body: mutate(raw),
      headers: { 'stripe-signature': sig },
    })
    const value = await resp.json()
    assert.equal(resp.status, expected, JSON.stringify(value))
    return value
  }
  const state = () => user.request('state')
  const checkout = (status = 200, plan = 'team') => user.request('billing', { plan }, status)
  const space = () => f.api.store.tx((db) => db.get('space', '', w))
  return { ...f, user, w, stripe, sub, publish, hook, checkout, state, space, calls, sessions, portals }
}

test('Catálogo em centavos, um preço ativo por oferta e por ambiente', async (t) => {
  for (const name of ['developer', 'pro', 'team']) assert.equal(matchPrice(config, price(name)), name)
  assert.ok(catalogErrors({ ...config, STRIPE_PRICE_TEAM: 'price_pro' }).length)
  assert.ok(catalogErrors({ ...config, STRIPE_CHECKOUT_PAUSED: 'true' }).length)
  const f = await setup(t)
  const good = price('team')
  for (const patch of [
    { id: 'price_other' },
    { product: { ...good.product, active: false } },
    { product: 'prod_team' },
    { livemode: true },
    { active: false },
    { currency: 'usd' },
    { unit_amount: 1999 },
    { unit_amount_decimal: '19990.5' },
    { type: 'one_time' },
    { billing_scheme: 'tiered' },
    { transform_quantity: { divide_by: 2 } },
    ...[{ interval: 'year' }, { interval_count: 2 }, { usage_type: 'metered' }].map((p) => ({
      recurring: { ...good.recurring, ...p },
    })),
  ]) {
    f.stripe.prices.retrieve = async () => ({ ...good, ...patch })
    await f.checkout(409)
  }
  assert.equal((await f.space()).customer, undefined)
  assert.equal(f.calls.length, 0)
})

test('#25 · a moeda do preço não substitui a moeda do Checkout nem a da assinatura', async (t) => {
  const f = await setup(t)
  const { url } = await f.checkout()
  const [session] = f.sessions.values()
  session.currency = 'usd'
  await f.checkout(409)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].body.currency, 'brl')
  assert.equal(f.calls[0].body.integration_identifier, 'contraprova_brl_jqvmhxta')
  assert.equal(f.calls[0].body.adaptive_pricing.enabled, false)
  session.currency = 'brl'
  assert.deepEqual(await f.checkout(), { url })

  for (const status of ['active', 'trialing']) {
    f.publish({ ...f.sub(status), currency: 'usd' })
    assert.ok((await f.hook(event('moeda-' + status))).ok)
    assert.equal((await f.state()).workspace.plan, 'free')
  }
  f.publish(f.sub())
  await f.hook(event('brl'))
  assert.equal((await f.state()).workspace.plan, 'team')
  assert.equal((await f.space()).pendingCurrency, undefined)
  f.publish({ ...f.sub(), currency: undefined })
  await f.hook(event('parcial'), 503)
  assert.equal((await f.state()).workspace.plan, 'team')
  f.publish(f.sub('active', 'pro'))
  assert.ok((await f.hook(event('parcial'))).ok)
  assert.equal((await f.state()).workspace.plan, 'pro')
})

test('#25 · retomar pedido anterior à atualização mantém parâmetros e chave idempotente', async (t) => {
  const f = await setup(t)
  await f.checkout()
  const { body, key } = f.calls[0]
  const { currency, adaptive_pricing, allow_promotion_codes, payment_method_collection, ...legacy } = body
  legacy.success_url = legacy.cancel_url
  await f.api.store.tx(async (db) => {
    const ws = await db.get('space', '', f.w)
    delete ws.pendingSession
    delete ws.pendingCurrency
    delete ws.pendingPromotionCodes
    delete ws.pendingReturn
    await db.put('space', '', f.w, ws)
  })
  await f.checkout()
  assert.deepEqual(f.calls[1], { body: legacy, key })
  assert.equal(f.sessions.size, 1)
})

test('Checkout anterior aos cupons preserva o retorno, o corpo em BRL e a chave ao tentar de novo', async (t) => {
  const f = await setup(t)
  await f.checkout(200, 'pro')
  const { body, key } = f.calls[0]
  const { allow_promotion_codes, payment_method_collection, ...previous } = body
  await f.api.store.tx(async (db) => {
    const ws = await db.get('space', '', f.w)
    delete ws.pendingSession
    delete ws.pendingPromotionCodes
    await db.put('space', '', f.w, ws)
  })
  await f.checkout(200, 'pro')
  assert.deepEqual(f.calls[1], { body: previous, key })
  assert.equal(f.sessions.size, 1)
})

test('Cupom no Checkout mantém preço e sessão e só o webhook libera o Pro com total zero', async (t) => {
  const f = await setup(t)
  const request = {
    plan: 'pro',
    amount_total: 0,
    discounts: [{ coupon: 'cupom_injetado' }],
    allow_promotion_codes: false,
    payment_method_collection: 'always',
  }
  const first = await f.user.request('billing', request)
  assert.deepEqual(await f.checkout(200, 'pro'), first)
  assert.equal(f.calls.length, 1)
  const { body } = f.calls[0]
  assert.equal(body.allow_promotion_codes, true)
  assert.equal(body.payment_method_collection, 'if_required')
  assert.deepEqual(body.line_items, [{ price: 'price_pro', quantity: 1 }])
  assert.equal(body.currency, 'brl')
  assert.equal(body.discounts, undefined)
  assert.equal(body.amount_total, undefined)
  assert.equal(body.automatic_tax, undefined)
  assert.doesNotMatch(JSON.stringify(await f.space()), /cupom_injetado/)
  assert.equal((await f.state()).workspace.plan, 'free')

  const [session] = f.sessions.values()
  const complete = (id, payment_status) =>
    event(id, 'checkout.session.completed', {
      ...session,
      status: 'complete',
      amount_total: 0,
      payment_status,
    })
  await f.hook(complete('sem-assinatura', 'no_payment_required'))
  assert.equal((await f.state()).workspace.plan, 'free')
  f.publish(f.sub('active', 'pro'))
  assert.ok((await f.hook(complete('nao-pago', 'unpaid'))).ignored)
  assert.equal((await f.state()).workspace.plan, 'free')
  const confirmed = complete('isento', 'no_payment_required')
  assert.ok((await f.hook(confirmed)).ok)
  assert.ok((await f.hook(confirmed)).ignored)
  assert.equal((await f.state()).workspace.plan, 'pro')
  assert.equal((await f.space()).pendingPromotionCodes, undefined)
  f.publish(f.sub('canceled', 'pro'))
  await f.hook(event('fim-cupom', 'customer.subscription.deleted'))
  assert.equal((await f.state()).workspace.plan, 'free')
  assert.equal(f.sessions.size, 1)
})

test('Planos oferece um campo opcional de cupom somente quando há ofertas disponíveis', async (t) => {
  const f = await setup(t)
  const panel = async () => (await openPanel(t, f.root, f.user, config.APP_URL + '/#planos')).q
  const q = await panel()
  assert.match(q('#view').textContent, /cupom/i)
  q('[data-act="pay"][data-id="pro"]').click()
  const field = q('form[data-action="pay"] input[name="promotionCode"]')
  assert.ok(field)
  assert.equal(field.required, false)
  assert.equal(field.autocomplete, 'off')
  field.value = 'NAO-EXISTE'
  f.stripe.promotionCodes = { list: async () => ({ data: [], has_more: false }) }
  q('form[data-action="pay"] button[type="submit"]').click()
  await until(() => q('form[data-action="pay"] .form-error').textContent.includes('Código promocional'))
  assert.equal(f.calls.length, 0)
  f.env.STRIPE_CHECKOUT_PAUSED = '1'
  assert.doesNotMatch((await panel())('#view').textContent, /cupom/i)
})

const promotion = (patch = {}) => ({
  id: 'promo_pro',
  code: 'PROMO-EXEMPLO',
  active: true,
  livemode: false,
  customer: null,
  customer_account: null,
  promotion: { type: 'coupon', coupon: 'cupom_pro' },
  expires_at: null,
  max_redemptions: 1,
  times_redeemed: 0,
  ...patch,
})
const applyCode = (f, promotionCode, status = 200) =>
  f.user.request('billing', { plan: 'pro', promotionCode }, status)

test('Cupom do painel cria uma sessão com desconto, retomada idempotente e ativação por webhook', async (t) => {
  const f = await setup(t)
  await f.api.store.tx(async (db) => {
    const ws = await db.get('space', '', f.w)
    await db.put('customer', '', customer, { id: f.w })
    await db.put('space', '', f.w, { ...ws, customer, pendingUntil: 0 })
  })
  f.stripe.promotionCodes = {
    list: async ({ code, active }) => {
      assert.equal(active, true)
      const row =
        code === 'OUTRO' ? promotion({ code, id: 'promo_outro', customer }) : promotion({ customer })
      assert.equal(code, row.code)
      return { data: [promotion({ customer: 'cus_outro' }), row], has_more: false }
    },
  }
  const create = f.stripe.checkout.sessions.create
  f.stripe.checkout.sessions.create = async (...args) => {
    await create(...args)
    throw offline()
  }
  await applyCode(f, '   promo-exemplo   ', 503)
  f.stripe.checkout.sessions.create = create
  const result = await applyCode(f, 'PROMO-EXEMPLO')
  assert.deepEqual(f.calls[0], f.calls[1])
  const { body } = f.calls[0]
  assert.equal(body.allow_promotion_codes, undefined)
  assert.deepEqual(body.discounts, [{ promotion_code: 'promo_pro' }])
  assert.equal(body.payment_method_collection, 'if_required')
  assert.deepEqual(body.line_items, [{ price: 'price_pro', quantity: 1 }])
  assert.doesNotMatch(JSON.stringify([body, await f.space()]), /promo-exemplo/i)
  assert.doesNotMatch(JSON.stringify(await f.state()), /promo_pro|promo-exemplo/i)
  assert.deepEqual(await f.checkout(200, 'pro'), result)
  await applyCode(f, 'OUTRO', 409)
  assert.equal(f.sessions.size, 1)
  assert.equal((await f.state()).workspace.plan, 'free')
  f.publish(f.sub('active', 'pro'))
  const [session] = f.sessions.values()
  await f.hook(event('cupom-pago', 'checkout.session.completed', { ...session, payment_status: 'paid' }))
  assert.equal((await f.state()).workspace.plan, 'pro')
  assert.equal((await f.space()).pendingPromotionId, undefined)
})

test('Cupom inválido, ambíguo, esgotado ou de outro cliente nunca abre Checkout sem desconto', async (t) => {
  const f = await setup(t)
  const create = f.stripe.customers.create
  f.stripe.customers.create = () => assert.fail('Código inválido não deve criar um cliente')
  for (const invalid of [123, {}, 'CÓDIGO COM ESPAÇOS', 'a'.repeat(129)]) await applyCode(f, invalid, 400)
  for (const data of [
    [],
    [promotion({ active: false })],
    [promotion({ code: 'OUTRO' })],
    [promotion({ expires_at: 1 })],
    [promotion({ times_redeemed: 1 })],
    [promotion({ customer: 'cus_outro' })],
    [promotion({ customer: null, customer_account: 'acct_outro' })],
    [promotion({ livemode: true })],
    [promotion(), promotion({ id: 'promo_outro' })],
  ]) {
    f.stripe.promotionCodes = { list: async () => ({ data, has_more: false }) }
    await applyCode(f, 'PROMO-EXEMPLO', 400)
  }
  f.stripe.promotionCodes = {
    list: async () => {
      throw offline()
    },
  }
  await applyCode(f, 'PROMO-EXEMPLO', 503)
  assert.equal(f.calls.length, 0)
  assert.equal((await f.space()).pendingKey, undefined)
  f.stripe.customers.create = create
  await applyCode(f, '  ')
  assert.equal(f.calls[0].body.allow_promotion_codes, true)
  assert.equal(f.calls[0].body.discounts, undefined)
})

test('Pedido sem cupom não aceita a troca na mesma reserva e a próxima compra após expirar aceita', async (t) => {
  const f = await setup(t)
  const initial = await f.checkout(200, 'pro')
  const [original] = f.sessions.values()
  const { q } = await openPanel(t, f.root, f.user, config.APP_URL + '/#planos')
  q('[data-act="pay"][data-id="pro"]').click()
  assert.match(q('form[data-action="pay"]').textContent, /pedido em aberto/)
  assert.equal(q('input[name="promotionCode"]'), null)
  const code = promotion({ customer })
  f.stripe.promotionCodes = {
    list: async (filter) => {
      if (!filter.customer) return { data: [], has_more: true }
      assert.equal(filter.customer, customer)
      return { data: [code], has_more: false }
    },
  }
  await applyCode(f, code.code, 409)
  assert.deepEqual(await f.checkout(200, 'pro'), initial)
  assert.equal(f.sessions.size, 1)
  original.status = 'expired'
  await f.api.store.tx(async (db) => {
    const ws = await db.get('space', '', f.w)
    await db.put('space', '', f.w, { ...ws, pendingUntil: 0 })
  })
  await applyCode(f, code.code)
  assert.notEqual(f.calls[0].key, f.calls[1].key)
  assert.deepEqual(f.calls[1].body.discounts, [{ promotion_code: code.id }])
  assert.equal([...f.sessions.values()].filter((s) => s.status === 'open').length, 1)
})

test('O Checkout com cupom exige o desconto confirmado na sessão e aceita descontos parciais', async (t) => {
  const f = await setup(t)
  const code = promotion({ customer: null })
  f.stripe.promotionCodes = { list: async () => ({ data: [code], has_more: false }) }
  const create = f.stripe.checkout.sessions.create
  f.stripe.checkout.sessions.create = async (...args) => ({
    ...(await create(...args)),
    amount_total: 7990,
    total_details: { amount_discount: 0 },
  })
  await applyCode(f, code.code, 409)
  const [session] = f.sessions.values()
  f.stripe.checkout.sessions.create = create
  session.amount_total = 3995
  session.total_details = { amount_discount: 3995 }
  session.discounts = [{ promotion_code: 'promo_outro' }]
  await applyCode(f, code.code, 409)
  session.discounts = [{ promotion_code: code.id }]
  await applyCode(f, code.code)
  assert.equal(f.sessions.size, 1)
})

test('Recusa definitiva do desconto na Stripe libera nova tentativa sem perder o cliente', async (t) => {
  const f = await setup(t)
  f.stripe.promotionCodes = { list: async () => ({ data: [promotion()], has_more: false }) }
  const create = f.stripe.checkout.sessions.create
  f.stripe.checkout.sessions.create = async () => {
    throw new Stripe.errors.StripeInvalidRequestError({
      param: 'discounts[0][promotion_code]',
      message: 'detalhe confidencial',
    })
  }
  assert.doesNotMatch((await applyCode(f, 'PROMO-EXEMPLO', 400)).error, /confidencial/)
  const ws = await f.space()
  assert.equal(ws.pendingKey, undefined)
  assert.equal(ws.customer, customer)
  assert.equal(f.sessions.size, 0)
  f.stripe.checkout.sessions.create = create
  await f.checkout(200, 'pro')
  assert.equal(f.sessions.size, 1)
})

test('Checkout repetido após falha, duplo clique, sessão concluída e atraso do webhook', async (t) => {
  const f = await setup(t)
  await f.owner.request('billing', { plan: 'pro' }, 409)
  const create = f.stripe.checkout.sessions.create
  f.stripe.checkout.sessions.create = async (...args) => {
    await create(...args)
    throw offline()
  }
  assert.doesNotMatch((await f.checkout(503)).error, /confidencial/)
  f.stripe.checkout.sessions.create = create
  const [a, b] = await Promise.all([f.checkout(), f.checkout()])
  assert.deepEqual(a, b)
  assert.deepEqual(await f.checkout(), a)
  assert.equal(f.sessions.size, 1)
  assert.ok(f.calls.length >= 2)
  for (const call of f.calls) assert.deepEqual(call, f.calls[0])
  const { body } = f.calls[0]
  assert.equal(body.subscription_data.metadata.workspace, f.w)
  assert.equal(body.client_reference_id, f.w)
  assert.equal(body.cancel_url, config.APP_URL + '/#planos')
  const { pendingReturn } = await f.space()
  assert.match(pendingReturn, /^[a-f0-9]{24}$/)
  assert.equal(body.success_url, config.APP_URL + '/?checkout=' + pendingReturn + '#planos')
  assert.deepEqual(body.line_items, [{ price: 'price_team', quantity: 1 }])
  await f.checkout(409, 'pro')
  const other = f.browser()
  await other.signup('outro')
  await other.request('billing', { plan: 'team' }, 409)
  assert.equal((await f.state()).workspace.plan, 'free')
  const [session] = f.sessions.values()
  session.status = 'complete'
  await f.checkout(409)
  await f.api.store.tx(async (db) => {
    const ws = await db.get('space', '', f.w)
    await db.put('space', '', f.w, { ...ws, pendingUntil: 0 })
  })
  f.publish(f.sub())
  await f.checkout(409)
  assert.equal(f.sessions.size, 1)
  assert.equal((await f.state()).workspace.plan, 'free')
  assert.ok(
    (await f.hook(event('complete', 'checkout.session.completed', { ...session, payment_status: 'paid' })))
      .ok,
  )
  assert.equal((await f.state()).workspace.plan, 'team')
  assert.equal((await other.request('state')).workspace.plan, 'free')
})

test('#25 · voltar a /#planos com sessão autenticada exibe apenas a cota confirmada', pgOnly, async (t) => {
  const pg = await isolatedPostgres(t)
  const f = await setup(t, pg.env)
  const verify = async (url, plan, runs) => {
    const { w, q } = await openPanel(t, f.root, f.user, url)
    assert.equal(w.location.href, config.APP_URL + '/#planos')
    assert.equal(q('#workspace').value, f.w)
    assert.equal(q('#view h1').textContent, 'Planos')
    assert.equal(q('.balance strong').textContent, plan)
    assert.equal(q('.balance progress').max, runs)
  }
  await f.checkout(200, 'pro')
  const { success_url, cancel_url } = f.calls[0].body
  await verify(cancel_url, 'Free', 30)
  f.publish(f.sub('active', 'pro'))
  await verify(success_url, 'Free', 30)
  await f.hook(event('ativacao'))
  await verify(success_url, 'Pro', 2000)
  f.env.STRIPE_CHECKOUT_PAUSED = '1'
  await f.user.request('billing', { portal: true })
  const { return_url } = f.portals[0]
  f.publish(f.sub('active', 'team'))
  await verify(return_url, 'Pro', 2000)
  await f.hook(event('troca', 'customer.subscription.updated'))
  await verify(return_url, 'Team', 5000)
  await f.hook(event('troca', 'customer.subscription.updated'))
  assert.equal(await f.api.store.tx((db) => db.count('stripeEvent', '')), 2)
})

test('#25 · o webhook valida a assinatura e o modo antes de ignorar uma alteração do Portal', async () => {
  const store = { tx: () => assert.fail('Evento de configuração não deve acessar o banco.') }
  const { hook } = billing({ ...config, STRIPE_CHECKOUT_PAUSED: '1' }, store, { webhooks: sdk.webhooks })
  const update = {
    id: 'evt_config',
    type: 'billing_portal.configuration.updated',
    livemode: false,
    data: { object: { id: config.STRIPE_PORTAL_CONFIGURATION, object: 'billing_portal.configuration' } },
  }
  const [raw, signature] = signed(update)
  await assert.rejects(hook(raw + ' ', signature), { status: 400, message: 'Assinatura inválida.' })
  await assert.rejects(hook(...signed({ ...update, livemode: true })), {
    status: 400,
    message: 'Evento inválido.',
  })
  for (let attempt = 0; attempt < 2; attempt++)
    assert.deepEqual(await hook(raw, signature), { ignored: true })
})

test('Corpo original, remetente, modo, paginação e vínculo com o cliente correto', async (t) => {
  const f = await setup(t)
  await f.checkout()
  const e = event('normal')
  await f.hook(e, 400, (s) => s.trim())
  await f.hook({ ...e, livemode: true }, 400)
  assert.ok((await f.hook(event('externo', 'invoice.paid', { customer: 'cus_other' }))).ignored)
  assert.ok((await f.hook(event('desconhecido', 'customer.updated'))).ignored)
  for (const data of [{ payment_status: 'unpaid' }, { client_reference_id: f.owner.workspace }]) {
    const obj = { mode: 'subscription', client_reference_id: f.w, payment_status: 'paid', ...data }
    assert.ok((await f.hook(event('ignorado', 'checkout.session.completed', obj))).ignored)
  }
  f.publish({ ...f.sub(), customer: 'cus_other' })
  await f.hook(e, 503)
  f.publish({ ...f.sub(), livemode: true })
  await f.hook(e, 503)
  assert.equal((await f.state()).activity.filter((a) => a.actor === 'Stripe').length, 0)
  const other = { ...f.sub(), metadata: { workspace: f.owner.workspace } }
  f.publish(other)
  await f.hook(event('foreign'))
  assert.equal((await f.state()).workspace.plan, 'free')
  f.stripe.subscriptions.list = async ({ starting_after }) =>
    starting_after === 'sub_old'
      ? { data: [f.sub('active', 'developer')], has_more: false }
      : { data: [{ ...other, id: 'sub_old' }], has_more: true }
  await f.hook(e)
  assert.equal((await f.state()).workspace.plan, 'developer')
  for (const [i, item] of [
    { price: price('team'), quantity: 2 },
    { price: { ...price('team'), id: 'price_other' }, quantity: 1 },
    { price: { ...price('team'), currency: 'usd' }, quantity: 1 },
  ].entries()) {
    f.publish({ ...f.sub(), items: { data: [item], has_more: false } })
    await f.hook(event('invalid-' + i))
    assert.equal((await f.state()).workspace.plan, 'free')
  }
})

test('Pagamento assíncrono e cancelamento programado seguem o estado atual da assinatura', async (t) => {
  const f = await setup(t)
  await f.checkout()
  const [session] = f.sessions.values()
  const unpaid = { ...session, payment_status: 'unpaid' }
  f.publish(f.sub('past_due'))
  await f.hook(event('not-paid', 'checkout.session.async_payment_failed', unpaid))
  assert.equal((await f.state()).workspace.plan, 'free')
  f.publish({ ...f.sub(), cancel_at_period_end: true })
  await f.hook(
    event('paid', 'checkout.session.async_payment_succeeded', { ...session, payment_status: 'paid' }),
  )
  await f.hook(event('scheduled', 'customer.subscription.updated', { cancel_at_period_end: true }))
  await f.hook(event('stale', 'checkout.session.async_payment_failed', unpaid))
  assert.equal((await f.state()).workspace.plan, 'team')
  f.publish(f.sub('canceled'))
  await f.hook(event('canceled', 'customer.subscription.deleted'))
  assert.equal((await f.state()).workspace.plan, 'free')
})

test('Portal, limites, falha, recuperação, pausa de vendas e cancelamento preservam o histórico', async (t) => {
  const f = await setup(t)
  const { user, publish, sub, state } = f
  const change = async (id, type, status, plan, runs) => {
    publish(sub(status))
    assert.ok((await f.hook(event(id, type))).ok)
    const s = await state()
    assert.equal(s.workspace.plan, plan)
    assert.equal(s.plans[plan].runs, runs)
  }
  const { id: project } = await user.request('project', { name: 'Histórico' })
  f.env.STRIPE_CHECKOUT_PAUSED = '1'
  await f.checkout(409)
  assert.deepEqual((await state()).config.prices, [])
  f.env.STRIPE_CHECKOUT_PAUSED = '0'
  await f.checkout()
  await change('start', 'customer.subscription.created', 'trialing', 'team', 5000)
  const { code } = await user.request('invite', { role: 'editor' })
  const editor = f.browser()
  await editor.signup('editor', code)
  assert.equal((await editor.request('state')).role, 'editor')
  await editor.request('billing', null, 403)
  for (const body of [{ plan: 'team' }, { portal: true }]) await editor.request('billing', body, 403)
  const draft = await user.request('rule', { project, ...rule })
  await user.request('decide', { project, status: 'approved', ruleId: draft.id })
  const run = await user.request('import', {
    project,
    ruleId: draft.id,
    report: sample(),
    agents: ['A', 'B', 'C'],
    totalCents: 3,
    repairCents: 0,
  })
  f.env.STRIPE_CHECKOUT_PAUSED = '1'
  await change('renew', 'invoice.paid', 'active', 'team', 5000)
  await change('fail', 'invoice.payment_failed', 'past_due', 'free', 30)
  await editor.request('state', null, 403)
  await user.request('project', { name: 'Segundo' }, 409)
  const portal = () => user.request('billing', { portal: true })
  assert.notEqual((await portal()).url, (await portal()).url)
  for (const p of f.portals)
    assert.deepEqual(p, {
      customer,
      configuration: config.STRIPE_PORTAL_CONFIGURATION,
      return_url: config.APP_URL + '/#planos',
    })
  await change('recovered', 'invoice.paid', 'active', 'team', 5000)
  await editor.request('state')
  for (const status of ['paused', 'unpaid', 'incomplete']) {
    await change(status, 'customer.subscription.updated', status, 'free', 30)
  }
  await change('end', 'customer.subscription.deleted', 'canceled', 'free', 30)
  await editor.request('state', null, 403)
  const final = await state()
  assert.equal(final.workspace.hasSubscription, false)
  assert.equal(final.workspace.billing, true)
  assert.equal(final.historyTotal, 1)
  assert.equal(final.runs[0].id, run.id)
  assert.equal(final.usage, 1)
  assert.equal((await f.owner.request('state')).usage, 0)
  await f.checkout(409)
  f.env.STRIPE_CHECKOUT_PAUSED = '0'
  await f.checkout()
  assert.equal(f.sessions.size, 2)
})

test('PostgreSQL · falha de leitura ou auditoria permite reentrega sem efeito parcial', pgOnly, async (t) => {
  const pg = await isolatedPostgres(t)
  const f = await setup(t, pg.env)
  await f.checkout()
  const e = event('evt_retry')
  const saved = () =>
    f.api.store.tx(async (db) => [
      (await db.get('space', '', f.w)).plan,
      (await db.get('stripeEvent', '', e.id))?.plan,
      (await db.list('activity', f.w)).filter((a) => a.actor === 'Stripe').length,
    ])
  f.stripe.subscriptions.list = async () => {
    throw offline()
  }
  assert.doesNotMatch((await f.hook(e, 503)).error, /confidencial/)
  assert.deepEqual(await saved(), ['free', undefined, 0])
  f.publish(f.sub('active', 'pro'))
  await failAudit(pg.admin, () => f.hook(e, 500))
  assert.deepEqual(await saved(), ['free', undefined, 0])
  const replica = billing(f.env, await pg.connect(), f.stripe)
  const results = await Promise.all([f.hook(e), replica.hook(...signed(e)), f.hook(e)])
  assert.equal(results.filter((v) => v.ok).length, 1)
  assert.deepEqual(await saved(), ['pro', 'pro', 1])
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {createApi} from './platform/api.mjs'
    import {makeServer} from './server.js'
    import {once} from 'node:events'
    const api=await createApi(process.env,{noTimer:true})
    const server=makeServer({api}).listen(0,'127.0.0.1')
    await once(server,'listening')
    try {
      const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/state',{
        headers:{cookie:process.env.COOKIE,'x-workspace':process.env.WORKSPACE}
      })
      const s=await r.json()
      const e=await api.store.tx(db=>db.get('stripeEvent','','evt_retry'))
      console.log(JSON.stringify([s.workspace.plan,s.plans[s.workspace.plan].runs,s.workspace.subscription,
        s.activity.filter(a=>a.actor==='Stripe').length,e.workspace===s.workspace.id,e.plan]))
    } finally {
      server.close()
      server.closeAllConnections()
      await api.close()
    }`,
    ],
    { env: { ...f.env, COOKIE: f.user.cookie, WORKSPACE: f.w } },
  )
  assert.deepEqual(JSON.parse(stdout), ['pro', 2000, 'active', 1, true, 'pro'])
})

test(
  'PostgreSQL · duas réplicas, resposta atrasada não desfaz o cancelamento',
  { ...pgOnly, timeout: 15000 },
  async (t) => {
    const pg = await isolatedPostgres(t)
    const f = await setup(t, pg.env)
    await f.checkout()
    f.publish(f.sub())
    await f.hook(event('start'))
    const replica = billing(f.env, await pg.connect(), f.stripe)
    const reading = Promise.withResolvers(),
      release = Promise.withResolvers()
    let reads = 0
    f.stripe.subscriptions.list = async () => {
      if (++reads === 1) {
        reading.resolve()
        await release.promise
        return { data: [f.sub()], has_more: false }
      }
      return { data: [f.sub('canceled')], has_more: false }
    }
    const slow = f.hook(event('late'))
    await reading.promise
    // Outra réplica deve conseguir gravar antes de a primeira terminar de consultar o Stripe.
    const timer = setTimeout(() => release.resolve(), 5000)
    try {
      assert.ok((await replica.hook(...signed(event('end', 'customer.subscription.deleted')))).ok)
    } finally {
      clearTimeout(timer)
      release.resolve()
    }
    assert.ok((await slow).ok)
    assert.equal(reads, 3)
    assert.ok((await f.hook(event('late'))).ignored)
    assert.ok((await f.hook(event('earlier', 'customer.subscription.created', { status: 'active' }))).ok)
    const ws = await f.space()
    assert.equal(ws.subscription, null)
    assert.equal(ws.plan, 'free')
    assert.equal((await f.state()).activity.filter((a) => a.actor === 'Stripe').length, 4)
    for (const id of ['end', 'late', 'earlier']) {
      const row = await f.api.store.tx((db) => db.get('stripeEvent', '', id))
      assert.deepEqual([row.workspace, row.plan, row.status], [f.w, 'free', 'canceled'])
    }
  },
)

test('#25 · página incompleta não autoriza uma nova compra após expirar a reserva local', async (t) => {
  const f = await setup(t)
  await f.checkout()
  const expired = { ...(await f.space()), pendingUntil: 0 }
  await f.api.store.tx((db) => db.put('space', '', f.w, expired))
  f.stripe.subscriptions.list = async () => ({ data: [] })
  await f.checkout(503)
  assert.equal(f.sessions.size, 1)
  assert.deepEqual(await f.space(), expired)
  f.publish(f.sub())
  await f.checkout(409)
  assert.equal(f.sessions.size, 1)
})

for (const [name, incomplete] of [
  ['página sem indicador de continuação', () => ({ data: [] })],
  [
    'itens sem indicador de continuação',
    (sub) => ({
      data: [{ ...sub, items: { data: sub.items.data } }],
      has_more: false,
    }),
  ],
  [
    'assinatura repetida em páginas diferentes',
    (sub, cursor) => ({
      data: [cursor ? { ...sub, status: 'canceled' } : sub],
      has_more: !cursor,
    }),
  ],
  [
    'duas assinaturas ativas para o mesmo espaço',
    (sub) => ({
      data: [sub, { ...sub, id: 'sub_other' }],
      has_more: false,
    }),
  ],
]) {
  test('#25 · ' + name + ' preserva a cota e permite reentrega', async (t) => {
    const f = await setup(t)
    await f.checkout()
    f.publish(f.sub('active', 'pro'))
    await f.hook(event('ativar'))
    const before = await f.space()
    const delivery = event('reconciliar')
    f.stripe.subscriptions.list = async ({ starting_after }) => incomplete(f.sub(), starting_after)
    await f.hook(delivery, 503)
    assert.deepEqual(await f.space(), before)
    assert.equal(await f.api.store.tx((db) => db.get('stripeEvent', '', delivery.id)), null)
    assert.equal((await f.state()).activity.filter((a) => a.actor === 'Stripe').length, 1)
    f.publish(f.sub())
    assert.ok((await f.hook(delivery)).ok)
    assert.ok((await f.hook(delivery)).ignored)
    assert.equal((await f.space()).plan, 'team')
    assert.equal((await f.state()).activity.filter((a) => a.actor === 'Stripe').length, 2)
  })
}

test('Checkout com webhook atrasado atualiza o mesmo painel aberto', pgOnly, async (t) => {
  const pg = await isolatedPostgres(t)
  const f = await setup(t, pg.env)
  await f.checkout(200, 'developer')
  const { success_url } = f.calls[0].body
  const { w, q } = await openPanel(t, f.root, f.user, success_url)
  const document = w.document
  assert.equal(w.location.href, config.APP_URL + '/#planos')
  assert.match(q('#view [role=status]').textContent, /Confirmando assinatura/)
  assert.equal(q('[data-act="pay"]'), null)
  assert.equal(q('#view h1').textContent, 'Planos')
  assert.equal(q('#workspace').value, f.w)
  assert.equal(q('.balance strong').textContent, 'Free')
  assert.equal(q('.balance progress').max, 30)

  f.publish(f.sub('active', 'developer'))
  assert.equal((await f.state()).workspace.plan, 'free')
  assert.ok((await f.hook(event('evt_atraso'))).ok)
  assert.equal((await f.state()).workspace.plan, 'developer')

  // Aguardar a atualização do documento original sem disparar eventos de interface.
  const deadline = Date.now() + 20000
  while (Date.now() < deadline && q('.balance strong')?.textContent !== 'Developer') {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.equal(w.document, document)
  assert.equal(w.location.href, config.APP_URL + '/#planos')
  assert.equal(q('#workspace').value, f.w)
  assert.equal(q('.balance strong').textContent, 'Developer')
  assert.equal(q('.balance progress').max, 500)
  assert.equal(q('#view [role=status]'), null)
  assert.equal(f.calls.length, 1)
  assert.equal(q('[data-act="pay"][data-id="developer"]'), null)
  assert.ok(q('[data-act="portal"]'))
})

// Avançar apenas os temporizadores do painel, sem afetar o servidor nem a rede.
function panelTimers() {
  const timers = new Map()
  return {
    install(w) {
      w.setTimeout = (fn, ms) => {
        timers.set(fn, ms)
        return fn
      }
      w.clearTimeout = (fn) => timers.delete(fn)
    },
    async run(ms) {
      const fn = [...timers.keys()].find((fn) => timers.get(fn) === ms)
      assert.ok(fn, 'Faltou temporizador de ' + ms + ' ms')
      timers.delete(fn)
      await fn()
    },
    timers,
  }
}

test('Cancelamento e marcador de outro pedido não iniciam confirmação nem alteram a cota', async (t) => {
  const f = await setup(t)
  await f.checkout()
  const { cancel_url, success_url } = f.calls[0].body
  const status = await f.user.request('billing')
  assert.deepEqual(status, (await f.state()).workspace)
  assert.doesNotMatch(JSON.stringify(status), /cus_|cs_test_|pendingKey|pendingSession|price_/)
  await f.browser().request('billing', null, 401)
  for (const url of [cancel_url, success_url.replace(status.checkoutReturn, 'invalido')]) {
    const clock = panelTimers()
    const { q } = await openPanel(t, f.root, f.user, url, clock.install)
    assert.equal(q('.balance strong').textContent, 'Free')
    assert.ok(q('[data-act="pay"]'))
    assert.equal(q('#view [role=status]'), null)
    assert.equal(clock.timers.size, 0)
  }
})

test('Confirmação tolera falha e assinatura incompleta, para no limite e permite verificar sem recomprar', async (t) => {
  const f = await setup(t)
  await f.checkout(200, 'developer')
  const clock = panelTimers()
  const { w, q } = await openPanel(t, f.root, f.user, f.calls[0].body.success_url, clock.install)
  const request = w.fetch
  w.fetch = async () => {
    throw Error('Sem rede')
  }
  await clock.run(1000)
  w.fetch = request
  f.publish(f.sub('incomplete', 'developer'))
  await f.hook(event('incompleta', 'customer.subscription.created'))
  for (const ms of [2000, 4000, 8000, 8000]) await clock.run(ms)
  assert.match(q('#view [role=status]').textContent, /Confirmando assinatura/)
  await clock.run(120000)
  assert.equal(clock.timers.size, 0)
  assert.equal(q('.balance strong').textContent, 'Free')
  assert.equal(q('[data-act="pay"]'), null)

  f.publish(f.sub('active', 'developer'))
  await f.hook(event('paga'))
  q('[data-act="verifyCheckout"]').click()
  await clock.run(1000)
  assert.equal(q('.balance strong').textContent, 'Developer')
  assert.equal(clock.timers.size, 0)
  assert.equal(f.calls.length, 1)
})

test('Sair de Planos cancela a consulta em curso e descarta sua resposta atrasada', async (t) => {
  const f = await setup(t)
  await f.checkout()
  const clock = panelTimers()
  const { w, q } = await openPanel(t, f.root, f.user, f.calls[0].body.success_url, clock.install)
  const pending = Promise.withResolvers()
  let signal
  w.fetch = (path, opts) => {
    signal = opts.signal
    return pending.promise
  }
  const checking = clock.run(1000)
  w.location.hash = 'equipe'
  await until(() => signal.aborted)
  pending.resolve(Response.json({ id: f.w, plan: 'team' }))
  await checking
  assert.equal(q('.balance strong').textContent, 'Free')
  assert.equal(q('#view h1').textContent, 'Equipe')
  assert.equal(clock.timers.size, 0)
})
