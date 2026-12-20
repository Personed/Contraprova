import { readFileSync } from 'node:fs'
import { stripeClient } from '../platform/billing.mjs'
import { plans, Problem, requireThat as check } from '../platform/common.mjs'
import { catalogErrors, checkOffer, events, mode, offers } from '../platform/stripe-catalog.mjs'

// O fragmento #planos fica no navegador. Confira o HTML e o módulo que roteia a volta.
async function checkDeployment(origin, get) {
  for (const [path, file, types] of [
    ['/healthz', null, ['application/json']],
    ['/', 'index.html', ['text/html']],
    ['/console.mjs', 'console.mjs', ['text/javascript', 'application/javascript']],
  ]) {
    const expected = file && readFileSync(new URL('../client/' + file, import.meta.url))
    const max = expected?.length ?? 1024
    const error = 'Confira o HTTPS, o estado e a versão da aplicação em ' + path + '.'
    try {
      const res = await get(origin + path, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(10000),
      })
      const mime = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (res.status !== 200 || !types.includes(mime)) {
        await res.body?.cancel()
        throw new Problem(409, error)
      }
      const chunks = []
      let length = 0
      for await (const chunk of res.body) {
        length += chunk.length
        check(length <= max, error, 409)
        chunks.push(chunk)
      }
      const body = Buffer.concat(chunks)
      check(expected ? expected.equals(body) : JSON.parse(body).ok === true, error, 409)
    } catch {
      // Nunca reproduzir a resposta do servidor nem detalhes privados da conexão.
      throw new Problem(409, error)
    }
  }
}

// Apenas consultas. O segredo da assinatura não pode ser conferido pela API de destinos.
export async function checkStripe(env, args = [], client, get = fetch) {
  check(
    args.every((a) => ['--live', '--local-listener'].includes(a)),
    'Opção desconhecida.',
  )
  const live = args.includes('--live')
  const local = args.includes('--local-listener')
  check(!live || !local, 'O listener local só é permitido em testes.')
  check(env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Ative a validação dos certificados TLS.')
  check(mode(env) === live, 'A chave não corresponde ao ambiente solicitado.')
  const errors = catalogErrors(env)
  check(!errors.length, errors.join(' '))
  let url
  try {
    url = new URL(env.APP_URL)
  } catch {}
  check(
    url?.origin === env.APP_URL &&
      (url.protocol === 'https:' ||
        (local && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
    'Confira a origem HTTPS em APP_URL.',
  )

  const stripe = client ?? stripeClient(env)
  const prices = new Map()
  const report = [live ? 'Produção · somente leitura' : 'Teste · somente leitura']
  for (const plan of offers(env)) {
    const p = await checkOffer(stripe, env, plan)
    prices.set(p.id, p.product.id)
    report.push(plans[plan].name + ' · ' + p.unit_amount + ' centavos BRL/mês · …' + p.id.slice(-5))
  }
  const configs = stripe.billingPortal.configurations
  const id = env.STRIPE_PORTAL_CONFIGURATION
  const portal = id
    ? await configs.retrieve(id, { expand: ['features.subscription_update.products'] })
    : (
        await configs.list({
          active: true,
          is_default: true,
          expand: ['data.features.subscription_update.products'],
        })
      ).data[0]
  check(
    portal?.active && portal.livemode === live && (id ? portal.id === id : portal.is_default),
    'Portal ausente, inativo ou de outro ambiente.',
  )
  const { subscription_cancel, payment_method_update, subscription_update: edit } = portal.features
  check(
    subscription_cancel?.enabled && payment_method_update?.enabled,
    'Habilite cancelamento e atualização do pagamento no portal.',
  )
  if (prices.size > 1 || edit?.enabled) {
    check(
      edit?.enabled &&
        edit.default_allowed_updates?.length === 1 &&
        edit.default_allowed_updates[0] === 'price',
      'O portal deve permitir apenas a troca de preço da assinatura.',
    )
    const seen = new Set()
    for (const entry of edit.products || []) {
      check(entry.prices?.length, 'Produto sem preços no portal.')
      for (const price of entry.prices) {
        check(
          prices.has(price) && prices.get(price) === entry.product,
          'Produto ou preço não ofertado no portal.',
        )
        seen.add(price)
      }
    }
    check(seen.size === prices.size, 'Faltam preços no portal.')
  }
  report.push('Portal ativo · …' + portal.id.slice(-5))
  if (local)
    return [...report, 'Listener local · destino público não verificado. Confirme uma entrega assinada.']
  const destination = env.APP_URL + '/api/hooks/stripe'
  for await (const ep of stripe.webhookEndpoints.list({ limit: 100 })) {
    if (ep.url !== destination || ep.livemode !== live || ep.status !== 'enabled') continue
    const subscribed = new Set(ep.enabled_events)
    if (subscribed.has('*') || events.every((type) => subscribed.has(type))) {
      await checkDeployment(env.APP_URL, get)
      return [
        ...report,
        'Destino HTTPS ativo com todos os eventos · …' + ep.id.slice(-5),
        'HTTPS · /healthz respondeu OK e o painel corresponde aos arquivos locais.',
        'Confirme a entrega assinada no servidor.',
      ]
    }
  }
  throw new Problem(409, 'Destino HTTPS do webhook ausente, desativado ou sem todos os eventos necessários.')
}

if (import.meta.main) {
  try {
    console.log((await checkStripe(process.env, process.argv.slice(2))).join('\n'))
  } catch (e) {
    console.error(
      e instanceof Problem
        ? e.message
        : 'Falha ao consultar o Stripe. Confira a conexão, as permissões e os IDs.',
    )
    process.exitCode = 1
  }
}
