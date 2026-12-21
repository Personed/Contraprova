import Stripe from 'stripe'
import { globalAgent } from 'node:https'
import { requireThat as check, choice, id, may, log, now, context, Problem } from './common.mjs'
import { catalogErrors, checkOffer, enabled, events, matchPrice, mode, paused } from './stripe-catalog.mjs'

export { enabled, priceOf } from './stripe-catalog.mjs'
const closed = ['canceled', 'incomplete_expired']
const entitled = ['active', 'trialing']
const conflict = 'O estado da assinatura mudou. Tente novamente.'
const unavailable = 'Stripe temporariamente indisponível. Tente novamente.'
const invalidCode = 'Código promocional inválido ou indisponível para esta assinatura.'
const revision = (ws) => ws.billingRevision ?? 0

function normalizeCode(value = '') {
  check(typeof value === 'string' && value.length <= 128, invalidCode)
  const code = value.trim()
  check(/^[a-zA-Z0-9_-]*$/.test(code), invalidCode)
  return code.toUpperCase()
}

async function resolvePromotion(stripe, env, customer, code) {
  if (!code) return null
  const filter = { active: true, code, limit: 2 }
  let page = await stripe.promotionCodes.list(filter)
  // Códigos públicos são únicos. Um mesmo texto pode existir para vários clientes.
  if (page.has_more) {
    check(customer, invalidCode)
    page = await stripe.promotionCodes.list({ ...filter, customer })
  }
  check(Array.isArray(page.data) && page.has_more === false, unavailable, 503)
  const matches = page.data.filter(
    (row) =>
      row.active === true &&
      row.livemode === mode(env) &&
      row.code?.toUpperCase() === code &&
      row.promotion?.type === 'coupon' &&
      !row.customer_account &&
      (row.customer === null || (customer && row.customer === customer)) &&
      (row.expires_at == null || row.expires_at > Date.now() / 1000) &&
      (row.max_redemptions == null || row.times_redeemed < row.max_redemptions),
  )
  check(matches.length === 1 && typeof matches[0].id === 'string' && matches[0].id, invalidCode)
  return matches[0].id
}

function clearPending(ws, keepReturn = false) {
  ws.pendingUntil = 0
  if (!keepReturn) delete ws.pendingReturn
  delete ws.pendingSession
  delete ws.pendingPrice
  delete ws.pendingCurrency
  delete ws.pendingPromotionCodes
  delete ws.pendingPromotionId
  delete ws.pendingKey
  delete ws.pendingPlan
}

// Consultar todas as páginas sem manter um cliente de banco ocupado.
// Uma resposta parcial ou incoerente deve permitir nova tentativa.
async function subscription(stripe, env, ws) {
  let cursor
  const visited = new Set()
  const candidates = []
  for (;;) {
    const page = await stripe.subscriptions.list({
      customer: ws.customer,
      status: 'all',
      limit: 100,
      ...(cursor && { starting_after: cursor }),
    })
    // Tanto o Checkout quanto o webhook precisam distinguir uma lista
    // comprovadamente vazia de uma resposta truncada.
    check(Array.isArray(page?.data) && typeof page.has_more === 'boolean', unavailable, 503)
    for (const row of page.data) {
      check(
        row?.customer === ws.customer &&
          row.livemode === mode(env) &&
          typeof row.id === 'string' &&
          row.id &&
          !visited.has(row.id) &&
          row.status,
        unavailable,
        503,
      )
      visited.add(row.id)
      if (row.metadata?.workspace === ws.id && !closed.includes(row.status)) candidates.push(row)
    }
    if (!page.has_more) break
    check(page.data.length > 0, unavailable, 503)
    cursor = page.data.at(-1).id
  }
  // Não decidir o plano pela ordem de duas assinaturas elegíveis.
  const current = candidates.filter((row) => entitled.includes(row.status))
  check(current.length <= 1, unavailable, 503)
  return current[0] || candidates[0]
}

function planFor(env, sub) {
  if (!entitled.includes(sub?.status)) return 'free'
  // Um mesmo preço pode ter opções em outras moedas.
  check(typeof sub.currency === 'string' && /^[a-z]{3}$/.test(sub.currency), unavailable, 503)
  if (sub.currency !== 'brl') return 'free'
  const items = sub.items
  check(Array.isArray(items?.data) && typeof items.has_more === 'boolean', unavailable, 503)
  if (items.has_more || items.data.length !== 1 || items.data[0].quantity !== 1) return 'free'
  return matchPrice(env, items.data[0].price) || 'free'
}

async function saveSpace(db, ws) {
  ws.billingRevision = revision(ws) + 1
  return db.put('space', '', ws.id, ws)
}

async function owner(db, auth, w) {
  const ctx = await context(db, auth, w)
  may(ctx, 'owner')
  const { ws } = ctx
  check(!ws.selfHosted, 'A conta inicial é administrada no servidor.', 409)
  if (ws.customer) check((await db.get('customer', '', ws.customer))?.id === ws.id, 'Cliente inválido.', 409)
  return ws
}

// Use a mesma configuração de transporte do Node (inclusive NODE_USE_ENV_PROXY) na API e na conferência.
export function stripeClient(env) {
  return new Stripe(env.STRIPE_SECRET_KEY, {
    httpAgent: globalAgent,
    timeout: 13000,
    maxNetworkRetries: 1,
  })
}

export function billing(env, store, stripe = enabled(env) ? stripeClient(env) : null) {
  const ready = () =>
    check(stripe && enabled(env) && !catalogErrors(env).length, 'Confira a configuração do Stripe.', 409)
  async function start(auth, w, b) {
    ready()
    const ws = await store.tx((db) => owner(db, auth, w))
    const base = env.APP_URL + '/#planos'
    if (b.portal || ws.subscription) {
      check(ws.customer, 'Sem cadastro de cobrança.', 409)
      const session = await stripe.billingPortal.sessions.create({
        customer: ws.customer,
        return_url: base,
        ...(env.STRIPE_PORTAL_CONFIGURATION && { configuration: env.STRIPE_PORTAL_CONFIGURATION }),
      })
      check(
        session.customer === ws.customer && session.livemode === mode(env) && session.url,
        unavailable,
        503,
      )
      return { url: session.url }
    }
    check(!paused(env), 'Novas compras estão suspensas.', 409)
    const plan = choice(b.plan, ['developer', 'pro', 'team'])
    const code = normalizeCode(b.promotionCode)
    const price = await checkOffer(stripe, env, plan)
    const promotionId = await resolvePromotion(stripe, env, ws.customer, code)
    let cust = ws.customer
    if (!cust) {
      const customer = await stripe.customers.create(
        { metadata: { workspace: ws.id } },
        { idempotencyKey: 'customer-' + ws.id },
      )
      check(
        customer.id && customer.metadata?.workspace === ws.id && customer.livemode === mode(env),
        'Cliente inválido.',
        409,
      )
      cust = customer.id
    }
    // O webhook de um Checkout concluído pode chegar depois do prazo local.
    if (ws.customer && !(ws.pendingUntil > Date.now()))
      check(!(await subscription(stripe, env, ws)), 'Há uma assinatura em andamento. Consulte o portal.', 409)

    const pending = await store.tx(async (db) => {
      const row = await owner(db, auth, w)
      check(!row.subscription && (!row.customer || row.customer === cust), conflict, 409)
      if (row.pendingUntil > Date.now()) {
        check(
          row.pendingPlan === plan &&
            (!row.pendingPrice || row.pendingPrice === price.id) &&
            (!promotionId || row.pendingPromotionId === promotionId),
          'Há uma sessão em aberto. Aguarde sua expiração.',
          409,
        )
        return row
      }
      check(revision(row) === revision(ws), conflict, 409)
      const bound = await db.get('customer', '', cust)
      check(!bound || bound.id === row.id, 'Cliente já vinculado.', 409)
      row.customer = cust
      row.pendingPlan = plan
      row.pendingPrice = price.id
      row.pendingCurrency = price.currency
      row.pendingPromotionCodes = true
      if (promotionId) row.pendingPromotionId = promotionId
      else delete row.pendingPromotionId
      row.pendingKey = 'checkout-' + id()
      // Identificador público do retorno, independente da chave idempotente e da sessão Stripe.
      row.pendingReturn = id()
      row.pendingUntil = (Math.floor(Date.now() / 1000) + 2100) * 1000
      delete row.pendingSession
      await db.put('customer', '', cust, { id: ws.id })
      return saveSpace(db, row)
    })
    let session
    try {
      session = pending.pendingSession
        ? await stripe.checkout.sessions.retrieve(pending.pendingSession)
        : await stripe.checkout.sessions.create(
            {
              mode: 'subscription',
              customer: cust,
              client_reference_id: ws.id,
              line_items: [{ price: price.id, quantity: 1 }],
              success_url: pending.pendingReturn
                ? env.APP_URL + '/?checkout=' + pending.pendingReturn + '#planos'
                : base,
              cancel_url: base,
              subscription_data: { metadata: { workspace: ws.id } },
              expires_at: pending.pendingUntil / 1000,
              // Reenvios com a mesma chave precisam preservar o corpo da versão original.
              ...(pending.pendingCurrency && {
                currency: pending.pendingCurrency,
                adaptive_pricing: { enabled: false },
              }),
              // A Stripe aplica o código e só pede um meio de pagamento se houver valor devido.
              ...(pending.pendingPromotionCodes && {
                ...(pending.pendingPromotionId
                  ? { discounts: [{ promotion_code: pending.pendingPromotionId }] }
                  : { allow_promotion_codes: true }),
                payment_method_collection: 'if_required',
              }),
              // Identificador da integração registrada na Stripe, também usado nos reenvios.
              ...(pending.pendingPrice && { integration_identifier: 'contraprova_brl_jqvmhxta' }),
            },
            { idempotencyKey: pending.pendingKey },
          )
    } catch (err) {
      // Só uma recusa explícita do desconto permite liberar a reserva. Uma falha de rede
      // pode ter ocorrido após a criação, e exige reenvio com a mesma chave.
      if (
        !pending.pendingPromotionId ||
        pending.pendingSession ||
        !(err instanceof Stripe.errors.StripeInvalidRequestError) ||
        !/^discounts(?:\[|$)/.test(err.param || '')
      )
        throw err
      await store.tx(async (db) => {
        const row = await owner(db, auth, w)
        if (row.pendingKey !== pending.pendingKey || row.pendingSession || row.subscription) return
        clearPending(row)
        await saveSpace(db, row)
      })
      throw new Problem(400, invalidCode)
    }
    check(
      session.livemode === mode(env) &&
        session.customer === cust &&
        session.client_reference_id === ws.id &&
        session.mode === 'subscription' &&
        session.currency === price.currency &&
        session.id &&
        session.status === 'open' &&
        session.url,
      conflict,
      409,
    )
    if (pending.pendingPromotionId)
      check(
        session.discounts?.length === 1 &&
          session.discounts[0].promotion_code === pending.pendingPromotionId &&
          session.amount_subtotal === price.unit_amount &&
          session.total_details?.amount_discount > 0 &&
          Number.isInteger(session.amount_total) &&
          session.amount_total >= 0 &&
          session.amount_total === price.unit_amount - session.total_details.amount_discount,
        'A Stripe não confirmou o desconto. Confira o cupom antes de tentar novamente.',
        409,
      )
    await store.tx(async (db) => {
      const row = await owner(db, auth, w)
      check(
        !row.subscription &&
          row.customer === cust &&
          row.pendingKey === pending.pendingKey &&
          row.pendingUntil > Date.now() &&
          (!row.pendingSession || row.pendingSession === session.id),
        conflict,
        409,
      )
      if (!row.pendingSession) {
        row.pendingSession = session.id
        await saveSpace(db, row)
      }
    })
    return { url: session.url }
  }

  async function hook(raw, signature) {
    ready()
    let event
    try {
      event = stripe.webhooks.constructEvent(raw, signature, env.STRIPE_WEBHOOK_SECRET)
    } catch {
      throw new Problem(400, 'Assinatura inválida.')
    }
    check(
      event.livemode === mode(env) && typeof event.id === 'string' && event.id.length > 0,
      'Evento inválido.',
      400,
    )
    if (!events.includes(event.type)) return { ignored: true }
    const object = event.data?.object
    const customer = object?.customer
    if (typeof customer !== 'string' || !customer) return { ignored: true }
    if (
      event.type.startsWith('checkout.session.') &&
      (object.mode !== 'subscription' ||
        (event.type !== 'checkout.session.async_payment_failed' &&
          !['paid', 'no_payment_required'].includes(object.payment_status)))
    )
      return { ignored: true }

    // A resposta de uma leitura antiga nunca pode sobrescrever uma confirmação mais recente.
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = await store.tx(async (db) => {
        if (await db.get('stripeEvent', '', event.id)) return null
        const bound = await db.get('customer', '', customer)
        if (!bound) return null
        const ws = await db.get('space', '', bound.id)
        check(ws && ws.customer === customer && !ws.selfHosted, 'Cliente inválido.', 400)
        if (event.type.startsWith('checkout.session.') && object.client_reference_id !== ws.id) return null
        return ws
      })
      if (!before) return { ignored: true }
      const sub = await subscription(stripe, env, before)
      const plan = planFor(env, sub)
      const result = await store.tx(async (db) => {
        if (await db.get('stripeEvent', '', event.id)) return { ignored: true }
        const ws = await db.get('space', '', before.id)
        const bound = await db.get('customer', '', customer)
        check(
          ws && !ws.selfHosted && bound?.id === ws.id && ws.customer === customer,
          'Cliente inválido.',
          400,
        )
        if (revision(ws) !== revision(before)) return null
        ws.subscription = sub?.id || null
        ws.subscriptionStatus = sub?.status || 'canceled'
        ws.plan = plan
        if (sub) clearPending(ws, sub.status === 'incomplete')
        await saveSpace(db, ws)
        await db.put('stripeEvent', '', event.id, {
          at: now(),
          workspace: ws.id,
          type: event.type,
          plan,
          status: ws.subscriptionStatus,
        })
        await log(db, ws.id, 'Stripe', 'Atualizou assinatura', ws.plan + ' · ' + ws.subscriptionStatus)
        return { ok: true }
      })
      if (result) return result
    }
    throw new Problem(503, conflict)
  }
  const handle =
    (fn) =>
    async (...args) => {
      try {
        return await fn(...args)
      } catch (err) {
        if (err instanceof Stripe.errors.StripeError) throw new Problem(503, unavailable)
        throw err
      }
    }
  return { start: handle(start), hook: handle(hook) }
}
