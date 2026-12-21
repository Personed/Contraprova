import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createHmac } from 'node:crypto'
import Stripe from 'stripe'
import { site, rule, sample, proposeFixture } from './helpers.mjs'
const reply = (data) => Response.json(data)
test('Geração OpenAI e Anthropic com BYOK, validação, sigilo e tarifas', async (t) => {
  const seen = []
  const fetcher = async (url, options) => {
    const obj = JSON.parse(options.body)
    seen.push({ url, headers: options.headers, obj })
    const usage = { input_tokens: 1000, output_tokens: 2000 }
    if (obj.model === 'erro') return reply({ usage, output: [] })
    const text = JSON.stringify(proposeFixture)
    return url.includes('openai')
      ? reply({ output: [{ content: [{ type: 'output_text', text }] }], usage })
      : reply({ content: [{ type: 'text', text }], usage })
  }
  const { action, state, p, api } = await site(t, { fetcher })
  const key = 'apiKey-de-teste-local'
  await action('settings', { apiKey: key, inputRate: 1000, outputRate: 2000 })
  const r = await action('generate', { prompt: 'Use o contrato. secret=privado-para-teste' })
  assert.equal(r.status, 'draft')
  assert.equal(r.usage.cents, 5)
  assert.equal(seen[0].headers.authorization, 'Bearer ' + key)
  assert.equal(seen[0].obj.store, false)
  assert.ok(!seen[0].obj.input.includes('privado-para-teste'))
  assert.ok(!JSON.stringify(await state()).includes(key))
  assert.ok(!JSON.stringify(await api.store.tx((db) => db.get('project', p.w, p.id))).includes(key))
  await action('settings', { provider: 'anthropic', model: 'sonnet-test' })
  await action('generate', { prompt: 'caso de teste' }, 409)
  await action('settings', { apiKey: key })
  await action('generate', { prompt: 'Gerar outro caso' })
  assert.equal(seen.at(-1).headers['x-api-key'], key)
  await action('settings', { model: 'erro' })
  await action('generate', { prompt: 'retornar resposta ruim' }, 502)
  assert.equal((await state()).rules.length, 2)
})
test('GitHub App verifica controle, recebe webhook assinado e publica Check do runner', async (t) => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
  const secret = 'secret-local-no-provider'
  const env = { GITHUB_PRIVATE_KEY: privateKey, GITHUB_APP_ID: '111', GITHUB_WEBHOOK_SECRET: secret }
  let proof = 'missing'
  let proofStatus = 200
  const paths = []
  const checks = []
  const prs = [1, 2, 3].map((number) => ({
    number,
    title: 'Teste ' + number,
    state: 'open',
    draft: false,
    user: { login: 'teste' },
    labels: [{ name: 'agent:agente' + number }],
    head: { sha: String(number).repeat(40), repo: { id: 3 } },
    base: { sha: 'a'.repeat(40), ref: 'main' },
    changed_files: 1,
  }))
  const fetcher = async (url, options) => {
    const path = new URL(url).pathname
    if (path.endsWith('/installation'))
      return reply({
        id: 2,
        permissions: { checks: 'write', metadata: 'read', contents: 'read', pull_requests: 'read' },
        events: ['push', 'pull_request'],
      })
    if (path.endsWith('/access_tokens')) return reply({ token: 'issued' })
    if (path === '/repos/org/fixture')
      return reply({ id: 3, full_name: 'Org/fixture', default_branch: 'main' })
    if (path.endsWith('connect.txt')) {
      paths.push(path)
      if (proofStatus !== 200 && path.endsWith('/.counter/connect.txt'))
        return new Response('erro', { status: proofStatus })
      return reply({ type: 'file', encoding: 'base64', content: Buffer.from(proof).toString('base64') })
    }
    if (path.endsWith('/git/ref/heads/main'))
      return reply({ ref: 'refs/heads/main', object: { type: 'commit', sha: prs[0].base.sha } })
    if (/\/pulls\/\d+$/.test(path)) return reply(prs[Number(path.split('/').pop()) - 1])
    if (path.endsWith('/files'))
      return reply([{ filename: '.github/workflows/build.yml', patch: '+run: npm ci --ignore-scripts' }])
    if (path.endsWith('/pulls')) return reply(prs)
    if (path.includes('/check-runs')) {
      checks.push(JSON.parse(options.body))
      return reply({ id: 8 })
    }
    throw Error('Rota não esperada ' + path)
  }
  const { api, state, action, owner } = await site(t, { env, fetcher })
  await action('connect', { repo: 'org/fixture' }, 403)
  assert.deepEqual(paths, ['/repos/org/fixture/contents/.counter/connect.txt'])
  proof = (await state()).proof
  proofStatus = 503
  await action('connect', { repo: 'org/fixture' }, 502)
  assert.equal(paths.length, 2)
  proofStatus = 404
  await action('connect', { repo: 'org/fixture' })
  assert.equal(paths.at(-1), '/repos/org/fixture/contents/.contraprova/connect.txt')
  const r = await action('rule', rule)
  await action('decide', { status: 'approved', ruleId: r.id })
  const { key } = await action('key')
  const payload = {
    action: 'opened',
    installation: { id: 2 },
    repository: { id: 3, full_name: 'Org/fixture' },
    number: 1,
    pull_request: prs[0],
  }
  const headers = {
    'x-github-event': 'pull_request',
    'x-hub-signature-256':
      'sha256=' + createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex'),
  }
  await owner.request('hooks/github', payload, 401)
  await owner.request('hooks/github', payload, 200, headers)
  assert.ok((await owner.request('hooks/github', payload, 200, headers)).duplicate)
  assert.ok(await api.github.tick())
  assert.equal(checks[0]?.status, 'in_progress')
  assert.equal(checks[0]?.name, 'Counter')
  assert.match(checks[0].output.summary, /^0 alerta/)
  assert.equal((await state()).reviews[0].blockingOmitted, 0)
  const bearer = { authorization: 'Bearer ' + key }
  const job = await owner.request('runner/claim', {}, 200, bearer)
  assert.equal(job.heads.length, 3)
  assert.ok((await owner.request('runner/claim', {}, 200, bearer)).idle)
  const report = sample()
  report.commits = [job.base, ...job.heads.map((h) => h.sha)]
  report.adapter = 'd'.repeat(64)
  const submission = { id: job.id, lease: job.lease, reports: [report] }
  await owner.request('runner/complete', { ...submission, lease: 'invalid' }, 409, bearer)
  await owner.request('runner/complete', submission, 200, bearer)
  assert.ok((await owner.request('runner/complete', submission, 200, bearer)).duplicate)
  await owner.request('runner/complete', { ...submission, error: true }, 409, bearer)
  assert.equal((await state()).runs.length, 1)
  assert.ok(await api.github.tick())
  assert.equal(checks[1].conclusion, 'failure')
  assert.ok((await state()).jobs.find((j) => j.id === job.id).timing.publishMs >= 0)
  assert.equal((await state()).runs[0].pr, 1)
  await action('disconnect')
  assert.ok(!(await state()).current.github)
})
test('Stripe Checkout e portal com eventos assinados, repetidos e cancelamento', async (t) => {
  const sdk = new Stripe('sk_test_local')
  const secret = 'whsec_local'
  const env = {
    APP_URL: 'https://local.example',
    STRIPE_SECRET_KEY: 'sk_test_local',
    STRIPE_WEBHOOK_SECRET: secret,
    STRIPE_PRICE_PRO: 'price_pro',
  }
  const sessions = []
  const price = {
    id: 'price_pro',
    product: { id: 'prod_pro', active: true, livemode: false },
    type: 'recurring',
    billing_scheme: 'per_unit',
    livemode: false,
    currency: 'brl',
    unit_amount: 7990,
    active: true,
    recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
  }
  let checkout
  let subs = []
  const stripe = {
    webhooks: sdk.webhooks,
    customers: { create: async ({ metadata }) => ({ id: 'cus_1', livemode: false, metadata }) },
    prices: { retrieve: async () => price },
    checkout: {
      sessions: {
        create: async (b, opts) => {
          sessions.push([b, opts])
          checkout = {
            id: 'cs_test_1',
            mode: 'subscription',
            currency: 'brl',
            livemode: false,
            status: 'open',
            customer: b.customer,
            client_reference_id: b.client_reference_id,
            url: 'https://checkout.stripe.com/' + b.customer,
          }
          return checkout
        },
        retrieve: async (id) => {
          assert.equal(id, checkout.id)
          return checkout
        },
      },
    },
    billingPortal: {
      sessions: {
        create: async (b) => ({
          livemode: false,
          customer: b.customer,
          url: 'https://billing.stripe.com/' + b.customer,
        }),
      },
    },
    subscriptions: { list: async () => ({ data: subs, has_more: false }) },
  }
  const { browser } = await site(t, { stripe, env })
  const usr = browser()
  await usr.signup('cliente')
  const purchase = await usr.request('billing', { plan: 'pro' })
  assert.match(purchase.url, /checkout.stripe.com/)
  assert.deepEqual(await usr.request('billing', { plan: 'pro' }), purchase)
  assert.equal(sessions.length, 1)
  const event = {
    id: 'evt_1',
    livemode: false,
    type: 'customer.subscription.created',
    data: { object: { customer: 'cus_1' } },
  }
  const sign = () => ({
    'stripe-signature': sdk.webhooks.generateTestHeaderString({ payload: JSON.stringify(event), secret }),
  })
  await usr.request('hooks/stripe', event, 400)
  subs = [
    {
      id: 'sub1',
      customer: 'cus_1',
      currency: 'brl',
      livemode: false,
      status: 'active',
      metadata: { workspace: usr.workspace },
      items: { data: [{ price, quantity: 1 }], has_more: false },
    },
  ]
  await usr.request('hooks/stripe', event, 200, sign())
  assert.ok((await usr.request('hooks/stripe', event, 200, sign())).ignored)
  assert.equal((await usr.request('state')).workspace.plan, 'pro')
  assert.match((await usr.request('billing', { portal: true })).url, /billing.stripe.com/)
  event.id = 'evt_2'
  event.type = 'customer.subscription.deleted'
  subs = []
  await usr.request('hooks/stripe', event, 200, sign())
  assert.equal((await usr.request('state')).workspace.plan, 'free')
})
