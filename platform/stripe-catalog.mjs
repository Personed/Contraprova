import { plans, requireThat as check } from './common.mjs'

export const events = [
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'invoice.paid',
  'invoice.payment_failed',
]
export const priceOf = (env, name) => env['STRIPE_PRICE_' + name.toUpperCase()]
export const offers = (env) => Object.keys(plans).filter((k) => k !== 'free' && priceOf(env, k))
export const enabled = (env) => Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET)
export const paused = (env) => env.STRIPE_CHECKOUT_PAUSED === '1'

export function mode(env) {
  const key = env.STRIPE_SECRET_KEY || ''
  if (/^(?:[sr]k|rkcs)_test_.+/.test(key)) return false
  if (/^[sr]k_live_.+/.test(key)) return true
  return null
}

export function catalogErrors(env) {
  const errors = []
  const names = offers(env)
  if (env.STRIPE_CHECKOUT_PAUSED && !['0', '1'].includes(env.STRIPE_CHECKOUT_PAUSED))
    errors.push('Use 0 ou 1 para STRIPE_CHECKOUT_PAUSED.')
  if (!env.STRIPE_SECRET_KEY) return errors
  if (!env.APP_URL) errors.push('Configure APP_URL para os retornos do Stripe.')
  if (mode(env) === null || !/^whsec_\S+$/.test(env.STRIPE_WEBHOOK_SECRET || ''))
    errors.push('Confira as credenciais do Stripe e do webhook.')
  if (env.STRIPE_PORTAL_CONFIGURATION && !/^bpc_\w+$/.test(env.STRIPE_PORTAL_CONFIGURATION))
    errors.push('Configuração do portal inválida.')
  const prices = names.map((name) => priceOf(env, name))
  if (
    !prices.length ||
    prices.some((id) => !/^price_\w+$/.test(id)) ||
    new Set(prices).size !== prices.length
  )
    errors.push('Configure pelo menos um preço do Stripe e use um ID exclusivo por plano.')
  return errors
}

// A mesma oferta rege a abertura do Checkout e o acesso concedido pelos eventos.
export function matchPrice(env, price) {
  const plan = offers(env).find((k) => priceOf(env, k) === price?.id)
  if (
    !plan ||
    price.livemode !== mode(env) ||
    price.active !== true ||
    price.currency !== 'brl' ||
    price.type !== 'recurring' ||
    price.recurring?.interval !== 'month' ||
    price.recurring.interval_count !== 1 ||
    price.recurring.usage_type !== 'licensed' ||
    price.billing_scheme !== 'per_unit' ||
    price.transform_quantity ||
    price.unit_amount !== plans[plan].brl ||
    (price.unit_amount_decimal != null && Number(price.unit_amount_decimal) !== plans[plan].brl)
  )
    return null
  return plan
}

export async function checkOffer(stripe, env, plan) {
  const id = priceOf(env, plan)
  check(id, 'Plano indisponível.', 409)
  const info = await stripe.prices.retrieve(id, { expand: ['product'] })
  check(matchPrice(env, info) === plan, 'Preço do Stripe divergente da oferta exibida.', 409)
  const product = info.product
  check(
    product?.id && !product.deleted && product.active === true && product.livemode === info.livemode,
    'Produto do Stripe ausente, inativo ou de outro ambiente.',
    409,
  )
  return info
}
