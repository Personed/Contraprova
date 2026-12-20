import test from 'node:test'
import assert from 'node:assert/strict'
import { site } from './helpers.mjs'
import { checkStripe } from '../scripts/check-stripe.mjs'
import { events } from '../platform/stripe-catalog.mjs'
import { validateConfig } from '../platform/config.mjs'
const config = {
  APP_URL: 'https://app.example',
  SETUP_CODE: 'teste-config-local',
  STRIPE_SECRET_KEY: 'rk_test_local',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  STRIPE_PRICE_PRO: 'price_pro',
  STRIPE_PRICE_TEAM: 'price_team',
}
function fixture(livemode = false) {
  const portal = {
    id: 'bpc_local',
    is_default: true,
    active: true,
    livemode,
    features: {
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ['price'],
        products: [
          { product: 'prod_a', prices: ['price_pro'] },
          { product: 'prod_b', prices: ['price_team'] },
        ],
      },
    },
  }
  const endpoint = {
    id: 'we_local',
    status: 'enabled',
    url: config.APP_URL + '/api/hooks/stripe',
    livemode,
    enabled_events: [...events],
  }
  const stripe = {
    prices: {
      retrieve: async (id) => ({
        id,
        active: true,
        currency: 'brl',
        billing_scheme: 'per_unit',
        livemode,
        product: { id: id === 'price_pro' ? 'prod_a' : 'prod_b', active: true, livemode },
        unit_amount: id === 'price_pro' ? 7990 : 19990,
        type: 'recurring',
        recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
      }),
    },
    billingPortal: {
      configurations: {
        list: async (opts) => {
          assert.deepEqual(opts.expand, ['data.features.subscription_update.products'])
          return { data: [portal] }
        },
        retrieve: async (id, opts) => {
          assert.equal(id, portal.id)
          assert.deepEqual(opts.expand, ['features.subscription_update.products'])
          return portal
        },
      },
    },
    webhookEndpoints: {
      async *list() {
        yield { ...endpoint, url: 'https://outra.example/api/hooks/stripe' }
        yield endpoint
      },
    },
  }
  return { stripe, portal, endpoint }
}
test('Verificação sem escrita confere preços, portal padrão ou explícito e destino HTTPS', async (t) => {
  const { stripe, portal, endpoint } = fixture()
  assert.deepEqual(validateConfig(config), [])
  assert.ok(validateConfig({ ...config, STRIPE_PRICE_PRO: config.STRIPE_PRICE_TEAM }).length)
  const { root } = await site(t)
  const get = (url, opts) => fetch(root + new URL(url).pathname, opts)
  const lines = await checkStripe(config, [], stripe, get)
  assert.equal(lines.length, 7)
  assert.doesNotMatch(lines.join(' '), /rk_test|whsec|price_|bpc_|we_/)
  const custom = { ...config, STRIPE_PORTAL_CONFIGURATION: portal.id }
  endpoint.enabled_events.pop()
  await assert.rejects(checkStripe(custom, [], stripe), /Destino HTTPS/)
  assert.match((await checkStripe(custom, ['--local-listener'], stripe)).at(-1), /não verificado/)
  endpoint.enabled_events = ['*']
  await checkStripe(custom, [], stripe, get)
  endpoint.livemode = true
  await assert.rejects(checkStripe(custom, [], stripe), /Destino HTTPS/)
  portal.features.subscription_update.products[0].prices.push('price_unknown')
  await assert.rejects(checkStripe(custom, [], stripe), /não ofertado/)
  portal.features.subscription_update.products.shift()
  await assert.rejects(checkStripe(custom, [], stripe), /Faltam preços/)
  portal.active = false
  await assert.rejects(checkStripe(custom, [], stripe), /Portal ausente/)
})
test('#25 · a oferta depende do produto ativo no mesmo ambiente e da quantidade fixa', async () => {
  const { stripe, portal } = fixture()
  const retrieve = stripe.prices.retrieve
  for (const patch of [{ active: false }, { livemode: true }, { deleted: true }]) {
    stripe.prices.retrieve = async (id, params) => {
      assert.deepEqual(params, { expand: ['product'] })
      const p = await retrieve(id)
      return { ...p, product: { ...p.product, ...patch } }
    }
    await assert.rejects(checkStripe(config, ['--local-listener'], stripe), /Produto do Stripe/)
  }
  stripe.prices.retrieve = retrieve
  portal.features.subscription_update.default_allowed_updates.push('quantity')
  await assert.rejects(checkStripe(config, ['--local-listener'], stripe), /apenas a troca de preço/)
})

test('Modo comercial exige opção explícita, HTTPS e destino verificado', async (t) => {
  const env = { ...config, STRIPE_SECRET_KEY: 'rk_live_local' }
  await assert.rejects(checkStripe(env, [], {}), /ambiente solicitado/)
  await assert.rejects(checkStripe(config, ['--live'], {}), /ambiente solicitado/)
  await assert.rejects(checkStripe(env, ['--live', '--local-listener'], {}), /só é permitido em testes/)
  await assert.rejects(checkStripe({ ...env, APP_URL: 'http://localhost' }, ['--live'], {}), /HTTPS/)
  const { stripe, endpoint } = fixture(true)
  const { root } = await site(t)
  const paths = []
  const report = await checkStripe(env, ['--live'], stripe, async (url, opts) => {
    const { origin, pathname } = new URL(url)
    assert.equal(origin, env.APP_URL)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.headers, undefined)
    assert.equal(opts.method, 'GET')
    assert.ok(opts.signal instanceof AbortSignal)
    paths.push(pathname)
    return fetch(root + pathname, opts)
  })
  assert.deepEqual(paths.sort(), ['/', '/console.mjs', '/healthz'])
  assert.match(report.join(' '), /entrega assinada/)
  assert.doesNotMatch(report.join(' '), /rk_live|whsec|price_|bpc_|we_/)
  endpoint.status = 'disabled'
  await assert.rejects(checkStripe(env, ['--live'], stripe), /Destino HTTPS/)
})

test('#25 · HTTPS indisponível, redirecionado ou diferente do candidato não comprova a implantação', async (t) => {
  const { root } = await site(t)
  const env = { ...config, STRIPE_SECRET_KEY: 'rk_live_local' }
  const { stripe } = fixture(true)
  for (const [path, failure] of [
    ['/healthz', () => Response.json({ ok: false })],
    ['/healthz', () => new Response('html')],
    ['/healthz', () => Response.json({ ok: true }, { status: 503 })],
    ['/healthz', () => Response.json({ ok: true, extra: 'x'.repeat(1024) })],
    ['/', () => Response.redirect('https://outro.example')],
    ['/', () => new Response('Página padrão', { headers: { 'content-type': 'text/html' } })],
    [
      '/console.mjs',
      () => new Response('versão anterior', { headers: { 'content-type': 'text/javascript' } }),
    ],
    [
      '/console.mjs',
      () => {
        throw Error('detalhes privados de transporte')
      },
    ],
  ]) {
    await assert.rejects(
      checkStripe(env, ['--live'], stripe, async (url) => {
        const { pathname } = new URL(url)
        return pathname === path ? failure() : fetch(root + pathname)
      }),
      (e) => e.message.includes('HTTPS') && e.message.includes(path) && !e.message.includes('privados'),
    )
  }
  await assert.rejects(checkStripe({ ...env, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, ['--live'], stripe), /TLS/)
})
