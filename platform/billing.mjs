import Stripe from 'stripe'
import { requireThat as check, choice, plans, may, log, now, context } from './common.mjs'
export const enabled = (e) => Boolean(e.STRIPE_SECRET_KEY && e.STRIPE_WEBHOOK_SECRET)
export const priceOf = (env, name) => env['STRIPE_PRICE_' + name.toUpperCase()]
export function billing(
  env,
  store,
  stripe = enabled(env) ? new Stripe(env.STRIPE_SECRET_KEY, { timeout: 13000, maxNetworkRetries: 1 }) : null,
) {
  const ready = () => check(stripe && enabled(env) && env.APP_URL, 'Configure o Stripe e a URL do app.', 409)
  async function start(auth, w, b) {
    ready()
    const ws = await store.tx(async (db) => {
      const ctx = await context(db, auth, w)
      may(ctx, 'owner')
      check(!ctx.ws.selfHosted, 'A conta inicial é administrada no servidor.', 409)
      return ctx.ws
    })
    const base = env.APP_URL + '/#planos'
    if (b.portal || ws.subscription) {
      check(ws.customer, 'Sem cadastro de cobrança.', 409)
      const session = await stripe.billingPortal.sessions.create({ customer: ws.customer, return_url: base })
      return { url: session.url }
    }
    const plan = choice(b.plan, ['developer', 'pro', 'team'])
    const price = priceOf(env, plan)
    check(price, 'Plano indisponível.', 409)
    const info = await stripe.prices.retrieve(price)
    check(
      info.active &&
        info.recurring?.interval === 'month' &&
        info.recurring.interval_count === 1 &&
        info.currency === 'brl' &&
        info.unit_amount === plans[plan].brl,
      'Preço do Stripe divergente da oferta exibida.',
      409,
    )
    const cust =
      ws.customer ||
      (
        await stripe.customers.create(
          { metadata: { workspace: ws.id } },
          { idempotencyKey: 'customer-' + ws.id },
        )
      ).id
    const pending = await store.tx(async (db) => {
      const row = await db.get('space', '', ws.id)
      check(
        !row.subscription && (!row.customer || row.customer === cust),
        'Reabra o portal de assinatura.',
        409,
      )
      if (row.pendingUntil > Date.now()) {
        check(row.pendingPlan === plan, 'Há uma sessão em aberto. Aguarde sua expiração.', 409)
        return row
      }
      row.customer = cust
      row.pendingPlan = plan
      row.pendingKey = 'checkout-' + ws.id + '-' + plan + '-' + Date.now()
      row.pendingUntil = (Math.floor(Date.now() / 1000) + 2100) * 1000
      await db.put('customer', '', cust, { id: ws.id })
      return db.put('space', '', ws.id, row)
    })
    const session = await stripe.checkout.sessions.create(
      {
        mode: 'subscription',
        customer: cust,
        client_reference_id: ws.id,
        line_items: [{ price, quantity: 1 }],
        success_url: base,
        cancel_url: base,
        subscription_data: { metadata: { workspace: ws.id } },
        expires_at: pending.pendingUntil / 1000,
      },
      { idempotencyKey: pending.pendingKey },
    )
    return { url: session.url }
  }
  async function hook(raw, signature) {
    ready()
    let event
    try {
      event = stripe.webhooks.constructEvent(raw, signature, env.STRIPE_WEBHOOK_SECRET)
    } catch {
      check(false, 'Assinatura inválida.', 400)
    }
    if (
      ![
        'customer.subscription.created',
        'customer.subscription.updated',
        'customer.subscription.deleted',
        'customer.subscription.paused',
        'customer.subscription.resumed',
        'checkout.session.completed',
        'invoice.paid',
        'invoice.payment_failed',
      ].includes(event.type)
    )
      return { ignored: true }
    const customer = event.data.object.customer
    if (typeof customer !== 'string') return { ignored: true }
    const bound = await store.tx(async (db) =>
      (await db.get('stripeEvent', '', event.id)) ? null : db.get('customer', '', customer),
    )
    if (!bound) return { ignored: true }
    // Reconsulta o estado canônico para eventos repetidos e fora de ordem.
    const list = await stripe.subscriptions.list({ customer, status: 'all', limit: 100 })
    const candidates = list.data.filter(
      (s) =>
        s.metadata?.workspace === bound.id && s.status !== 'canceled' && s.status !== 'incomplete_expired',
    )
    const sub = candidates.find((s) => ['active', 'trialing'].includes(s.status)) || candidates[0]
    const plan = Object.keys(plans).find(
      (k) => k !== 'free' && priceOf(env, k) && priceOf(env, k) === sub?.items?.data[0]?.price.id,
    )
    const paid = plan && ['active', 'trialing'].includes(sub?.status)
    return store.tx(async (db) => {
      if (await db.get('stripeEvent', '', event.id)) return { duplicate: true }
      const ws = await db.get('space', '', bound.id)
      check(ws && ws.customer === customer && !ws.selfHosted, 'Cliente inválido.', 400)
      ws.subscription = sub?.id || null
      ws.subscriptionStatus = sub?.status || 'canceled'
      ws.plan = paid ? plan : 'free'
      if (sub || event.type === 'customer.subscription.deleted') ws.pendingUntil = 0
      await db.put('space', '', ws.id, ws)
      await db.put('stripeEvent', '', event.id, { at: now() })
      await db.clean('stripeEvent', Date.now() - 86400000 * 60)
      await log(db, ws.id, 'Stripe', 'Atualizou assinatura', ws.plan + ' · ' + ws.subscriptionStatus)
      return { ok: true }
    })
  }
  return { start, hook }
}
