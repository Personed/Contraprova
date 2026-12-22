import assert from 'node:assert/strict'
import test from 'node:test'
import { createHmac } from 'node:crypto'
import { site } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { catalog, format } from '../lib/impact.mjs'
import { contractOf } from '../platform/evidence.mjs'

const sentinel = 'SENTINELA_PRIVADA_53'
const clientSecret = sentinel + '_client_secret_123456789'
const deploy = 'a'.repeat(40)
const eventId = 'ab'.repeat(16)
const sources = ['opentelemetry', 'sentry', 'grafana', 'datadog']
const day = 86400000
const eventRule = {
  name: 'Entrega confirmada',
  unit: 'ms',
  input: { mode: 'synthetic' },
  contract: { version: 2, type: 'events' },
  expected: {
    clock: 'relative-ms',
    ids: 'alias',
    order: 'partial',
    steps: [{ name: 'start' }, { name: 'paid', after: [{ event: 'start', withinMs: 50 }] }],
  },
}
const attribute = (key, value) => ({ key, value: { stringValue: value } })
function payloads(at = Date.now() - 1000) {
  const sensitive = {
    user: { email: sentinel + '@example.test' },
    body: sentinel,
    url: 'https://example.test/?key=' + sentinel,
    headers: { authorization: sentinel },
    message: sentinel,
    token: sentinel,
    stacktrace: [sentinel],
  }
  const resource = {
    attributes: [
      attribute('vcs.ref.head.revision', deploy),
      attribute('deployment.environment.name', 'production'),
      attribute('service.name', sentinel),
      attribute('db.statement', sentinel),
    ],
  }
  const span = {
    traceId: eventId,
    spanId: 'cd'.repeat(8),
    name: sentinel,
    status: { code: 2, message: sentinel },
    startTimeUnixNano: String(at) + '000000',
    attributes: [
      attribute('counter.event', 'paid'),
      attribute('http.url', sentinel),
      { key: 'http.response.status_code', value: { intValue: '503' } },
    ],
  }
  return {
    opentelemetry: { resourceSpans: [{ resource, scopeSpans: [{ spans: [span] }] }] },
    logs: {
      resourceLogs: [
        {
          resource,
          scopeLogs: [
            {
              logRecords: [
                {
                  severityNumber: 17,
                  timeUnixNano: span.startTimeUnixNano,
                  traceId: eventId,
                  spanId: span.spanId,
                  body: { stringValue: sentinel },
                  attributes: [attribute('counter.event', 'paid')],
                },
              ],
            },
          ],
        },
      ],
    },
    sentry: {
      action: 'created',
      installation: { uuid: sentinel },
      data: {
        error: {
          event_id: eventId,
          project: 42,
          timestamp: at / 1000,
          release: deploy,
          environment: 'production',
          tags: [
            ['counter.event', 'paid'],
            ['user', sentinel],
          ],
          ...sensitive,
        },
      },
    },
    grafana: {
      status: 'firing',
      ...sensitive,
      alerts: [
        {
          status: 'firing',
          startsAt: new Date(at).toISOString(),
          fingerprint: '12345678abcd1234',
          labels: { git_sha: deploy, environment: 'production', counter_event: 'paid', alertname: sentinel },
          annotations: { summary: sentinel },
          ...sensitive,
        },
      ],
    },
    datadog: {
      id: '1234567891011',
      transition: 'Triggered',
      timestamp: String(at),
      git_sha: deploy,
      environment: 'production',
      event: 'paid',
      ...sensitive,
    },
  }
}
const inputs = (source) => (source === 'sentry' ? { secret: clientSecret, sentryProject: '42' } : {})
const create = (f, source, extra = {}) =>
  f.action('incident-source', { source, action: 'create', ...inputs(source), ...extra })
const list = (f, project = f.p.id) => f.owner.request('incidents?p=' + project)
const sign = (key, raw) => createHmac('sha256', key).update(raw).digest('hex')
const stamp = () => String(Math.floor(Date.now() / 1000))
function headers(channel, raw, ts = stamp()) {
  if (channel.source === 'sentry')
    return {
      'sentry-hook-resource': 'error',
      'sentry-hook-signature': sign(channel.secret || clientSecret, raw),
    }
  if (channel.source === 'grafana')
    return { 'x-counter-timestamp': ts, 'x-grafana-alerting-signature': sign(channel.key, ts + ':' + raw) }
  return { authorization: 'Bearer ' + channel.key }
}
async function send(f, channel, payload, status = 200, options = {}) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const suffix = channel.source === 'opentelemetry' ? '/v1/' + (payload.resourceLogs ? 'logs' : 'traces') : ''
  const response = await fetch(f.root + (options.path ?? channel.path + suffix), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers(channel, raw, options.ts), ...options.headers },
    body: raw,
  })
  const result = await response.json()
  assert.equal(response.status, status, channel.source + ' ' + response.status)
  assert.ok(!JSON.stringify(result).includes(sentinel))
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return result
}
async function indexed(f) {
  const files = [{ path: 'payment.js', blob: 'b'.repeat(40), facts: [['emit', 'paid', 1]] }]
  await f.action('impact', {
    index: { format, base: null, sha: deploy, files, removed: [], catalog: catalog(files) },
  })
  const rule = await f.action('rule', eventRule)
  await f.action('decide', { ruleId: rule.id, status: 'approved' })
  return rule
}
async function persisted(f) {
  return f.api.store.tx(async (db) => {
    const data = []
    for (const kind of [
      'incident',
      'incidentSource',
      'incidentLink',
      'incidentBudget',
      'activity',
      'project',
    ])
      for await (const row of db.scan(kind)) data.push(row)
    return JSON.stringify(data)
  })
}

test('#53 · quatro origens geram o mesmo envelope mínimo e a mesma hipótese da prévia', async (t) => {
  const f = await site(t)
  const rule = await indexed(f)
  const samples = payloads()
  const secrets = [sentinel, eventId, '12345678abcd1234', '1234567891011']
  for (const source of sources) {
    const channel = await create(f, source)
    assert.match(channel.path, new RegExp('^/api/hooks/incidents/' + source + '/[a-f0-9]{24}$'))
    if (source === 'sentry') {
      assert.equal(channel.key, undefined)
      assert.ok(!JSON.stringify(channel).includes(sentinel))
    } else {
      assert.match(channel.key, /^cpi_[A-Za-z0-9_-]{43}$/)
      secrets.push(channel.key)
    }
    const first = await send(f, channel, samples[source])
    const retry = await send(f, channel, samples[source])
    assert.deepEqual(first, source === 'opentelemetry' ? {} : { accepted: 1, duplicates: 0 })
    assert.deepEqual(retry, source === 'opentelemetry' ? {} : { accepted: 0, duplicates: 1 })
  }
  const page = await list(f)
  assert.equal(page.total, 4)
  const { previewIncidents } = await import('../lib/incidents.mjs')
  for (const source of sources) {
    const { id, receivedAt, expiresAt, ...signal } = page.items.find((r) => r.source === source)
    assert.match(id, /^[a-f0-9]{64}$/)
    assert.ok(Date.parse(expiresAt) > Date.parse(receivedAt))
    assert.deepEqual(signal, {
      format: 'counter/incident/1',
      source,
      signal: 'error',
      environment: 'production',
      observedAt: new Date(Number(samples.datadog.timestamp)).toISOString(),
      httpStatus: source === 'opentelemetry' ? 503 : null,
      deploy,
      hypotheses: [{ ruleId: rule.id, ruleRevision: contractOf(rule) }],
    })
    assert.deepEqual(previewIncidents(source, samples[source], page), [signal])
  }
  const snapshot = await f.state()
  assert.equal(snapshot.usage, 0)
  assert.equal(snapshot.openTotal, 0)
  assert.equal(snapshot.queueTotal, 0)
  const evidence = (await persisted(f)) + JSON.stringify([snapshot, page])
  for (const secret of secrets) assert.ok(!evidence.includes(secret), 'Dado privado escapou da projeção')
})

test('#53 · OTLP JSON filtra sinais saudáveis, diferencia logs e spans e deduplica dentro do lote', async (t) => {
  const f = await site(t)
  const otel = await create(f, 'opentelemetry')
  const { logs, opentelemetry: traces } = payloads()
  const spans = traces.resourceSpans[0].scopeSpans[0].spans
  spans.push({ ...spans[0] }, { ...spans[0], spanId: '1'.repeat(16), status: { code: 1 }, attributes: [] })
  const records = logs.resourceLogs[0].scopeLogs[0].logRecords
  records.push({ ...records[0], severityNumber: 9, spanId: '2'.repeat(16) })
  assert.deepEqual(await send(f, otel, traces), {})
  assert.deepEqual(await send(f, otel, logs), {})
  assert.deepEqual(await send(f, otel, logs), {})
  const page = await list(f)
  assert.equal(page.total, 2)
  assert.equal(new Set(page.items.map((item) => item.id)).size, 2)
  assert.ok(page.items.every((item) => !item.deploy && !item.hypotheses.length))
  await send(f, otel, logs, 400, { path: otel.path + '/v1/traces' })
  await send(f, otel, traces, 415, { headers: { 'content-type': 'application/x-protobuf' } })
  await send(f, otel, traces, 415, { headers: { 'content-encoding': 'gzip' } })
})

test('#53 · assinatura sobre bytes originais, origem, instalação e projeto são obrigatórios', async (t) => {
  const f = await site(t)
  const samples = payloads()
  const sentry = await create(f, 'sentry')
  const grafana = await create(f, 'grafana')
  const dd = await create(f, 'datadog')
  const otel = await create(f, 'opentelemetry')
  const other = await f.owner.request('project', { name: 'Segundo' })
  const outsider = await create(f, 'datadog', { project: other.id })
  for (const channel of [sentry, grafana]) {
    const raw = JSON.stringify(samples[channel.source])
    await send(f, channel, raw + ' ', 401, { headers: headers(channel, raw) })
  }
  await send(f, grafana, samples.grafana, 401, { ts: String(Number(stamp()) - 601) })
  await send(f, sentry, samples.sentry, 401, { headers: { 'sentry-hook-resource': 'issue' } })
  samples.sentry.data.error.project = 99
  await send(f, sentry, samples.sentry, 401)
  await send(f, dd, samples.datadog, 401, { path: outsider.path })
  await send(f, dd, samples.datadog, 401, { path: dd.path.replace('/datadog/', '/grafana/') })
  await send(f, dd, samples.datadog, 401, { headers: { authorization: 'Bearer ' + otel.key } })
  await send(f, dd, samples.datadog, 401, { headers: { authorization: '', cookie: f.owner.cookie } })
  await send(f, dd, samples.datadog, 400, { path: dd.path + '?project=' + other.id })
  await send(f, dd, samples.datadog, 400, { headers: { 'x-workspace': f.owner.workspace } })
  await send(f, dd, samples.datadog, 400, { headers: { 'x-project': other.id } })
  assert.equal((await list(f)).total, 0)
  assert.equal((await list(f, other.id)).total, 0)
  await indexed(f)
  await send(f, dd, samples.datadog)
  await send(f, outsider, samples.datadog)
  const [a] = (await list(f)).items
  const [b] = (await list(f, other.id)).items
  assert.notEqual(a.id, b.id)
  assert.equal(a.deploy, deploy)
  assert.equal(b.deploy, null)
  assert.deepEqual(b.hypotheses, [])
})

test('#53 · só o titular configura origens e a troca revoga a chave sem reiniciar a deduplicação', async (t) => {
  const f = await site(t)
  const dd = await create(f, 'datadog')
  const sample = payloads().datadog
  await send(f, dd, sample)
  const change = { action: 'rotate', revision: dd.revision, source: dd.source, project: f.p.id }
  const visitor = f.browser()
  await visitor.signup('visita')
  await visitor.request('incidents?p=' + f.p.id, null, 404)
  for (const role of ['viewer', 'editor']) {
    const actor = f.browser()
    await actor.signup('conta-' + role, (await f.action('invite', { role })).code)
    await actor.request('incident-source', change, 403)
    const page = await actor.request('incidents?p=' + f.p.id)
    assert.equal(page.total, 1)
    assert.ok(!JSON.stringify(page).includes(dd.path))
    assert.ok(!JSON.stringify(page).includes(dd.revision))
  }
  await f.action('incident-source', { action: 'create', source: 'datadog' }, 409)
  const next = await f.action('incident-source', change)
  assert.equal(next.path, dd.path)
  assert.notEqual(next.key, dd.key)
  await f.action('incident-source', change, 409)
  await send(f, dd, sample, 401)
  assert.deepEqual(await send(f, next, sample), { accepted: 0, duplicates: 1 })
  await f.action('incident-source', { ...change, action: 'revoke', revision: next.revision })
  await send(f, next, sample, 401)
  assert.equal((await list(f)).total, 1)
  assert.deepEqual((await list(f)).sources, [])
})

test('#53 · Sentry cifra o segredo e impede reutilizar a mesma instalação entre projetos', async (t) => {
  const f = await site(t)
  const other = await f.owner.request('project', { name: 'Outro' })
  const sentry = await create(f, 'sentry')
  await f.action(
    'incident-source',
    { action: 'create', source: 'sentry', ...inputs('sentry'), project: other.id },
    409,
  )
  const secret = clientSecret + '_new'
  const replacement = await f.action('incident-source', {
    action: 'rotate',
    source: 'sentry',
    revision: sentry.revision,
    secret,
    sentryProject: '42',
  })
  await send(f, sentry, payloads().sentry, 401)
  await send(f, { ...replacement, secret }, payloads().sentry)
  assert.ok(!(await persisted(f)).includes(sentinel))
  const local = await site(t, { env: { ENCRYPTION_KEY: '' } })
  await local.action('incident-source', { action: 'create', source: 'sentry', ...inputs('sentry') }, 503)
  await local.action('incident-source', { action: 'create', source: 'grafana' }, 503)
})

test('#53 · alertas em lote mantêm a recuperação separada e rejeitam dados inválidos sem gravação parcial', async (t) => {
  const f = await site(t)
  const grafana = await create(f, 'grafana')
  const { grafana: sample } = payloads()
  const first = sample.alerts[0]
  const resolved = { ...first, status: 'resolved', endsAt: new Date().toISOString() }
  await send(f, grafana, { alerts: [first, { ...first, fingerprint: '' }] }, 400)
  assert.equal((await list(f)).total, 0)
  assert.deepEqual(await send(f, grafana, { alerts: [first, first, resolved] }), {
    accepted: 2,
    duplicates: 1,
  })
  assert.deepEqual((await list(f)).items.map((i) => i.signal).sort(), ['error', 'recovered'])
  assert.deepEqual(await send(f, grafana, { alerts: [resolved, first] }), { accepted: 0, duplicates: 2 })
  const dd = await create(f, 'datadog')
  const { datadog } = payloads()
  await send(f, dd, {
    ...datadog,
    environment: sentinel,
    git_sha: 'd'.repeat(40),
    event: sentinel,
    transition: 'Warn',
  })
  await send(f, dd, { ...datadog, transition: 'Recovered' })
  const warning = (await list(f)).items.find((r) => r.signal === 'warning')
  assert.equal(warning.deploy, null)
  assert.equal(warning.environment, null)
  assert.deepEqual(warning.hypotheses, [])
  assert.ok(!(await persisted(f)).includes(sentinel))
})

test('#53 · 128 KiB, 25 registros e 60 novos incidentes por minuto no projeto com reenvio gratuito', async (t) => {
  const f = await site(t)
  const grafana = await create(f, 'grafana')
  const dd = await create(f, 'datadog')
  const { grafana: sample, datadog } = payloads()
  const batch = (offset, n) => ({
    alerts: Array.from({ length: n }, (_, i) => ({
      ...sample.alerts[0],
      fingerprint: (i + offset).toString(16).padStart(16, '0'),
    })),
  })
  await send(f, dd, { ...datadog, message: 'ç'.repeat(65536) }, 413)
  await send(f, grafana, batch(0, 26), 413)
  await send(f, grafana, batch(0, 25))
  await send(f, grafana, batch(25, 25))
  await send(f, grafana, batch(50, 11), 429)
  assert.equal((await list(f)).total, 50)
  await send(f, grafana, batch(50, 10))
  await send(f, dd, datadog, 429)
  assert.deepEqual(await send(f, grafana, batch(0, 2)), { accepted: 0, duplicates: 2 })
  const page = await list(f)
  assert.equal(page.total, 60)
  assert.equal(page.items.length, 25)
  const next = await f.owner.request('incidents?p=' + f.p.id + '&cursor=' + encodeURIComponent(page.next))
  assert.equal(new Set([...page.items, ...next.items].map((r) => r.id)).size, 50)
  const other = await f.owner.request('project', { name: 'Outra cota' })
  await send(f, await create(f, 'datadog', { project: other.id }), datadog)
})

test('#53 · retenção por observação remove evidência vencida e recusa reintrodução e relógio futuro', async (t) => {
  const f = await site(t)
  const dd = await create(f, 'datadog')
  const old = Date.now() - 8 * day
  await send(f, dd, payloads(old).datadog, 400)
  await send(f, dd, payloads(Date.now() + day).datadog, 400)
  const sample = payloads(Date.now() - 6 * day).datadog
  await send(f, dd, sample)
  const item = (await list(f)).items[0]
  assert.equal(Date.parse(item.expiresAt), Number(sample.timestamp) + 7 * day)
  const scope = f.owner.workspace + '/' + f.p.id
  await f.api.store.tx((db) =>
    db.put(
      'incident',
      scope,
      item.id,
      {
        ...item,
        observedAt: new Date(old).toISOString(),
        expiresAt: new Date(old + 7 * day).toISOString(),
      },
      old,
    ),
  )
  assert.equal((await list(f)).total, 0)
  assert.equal(await f.api.store.tx((db) => db.count('incident', scope)), 0)
  await send(f, dd, payloads(old).datadog, 400)
})

test('#53 · erros, logs, respostas e auditoria nunca repetem conteúdo não aprovado', async (t) => {
  const f = await site(t)
  const dd = await create(f, 'datadog')
  const errors = []
  for (const name of ['error', 'warn', 'log']) t.mock.method(console, name, (...args) => errors.push(args))
  await send(f, dd, '{"id":"' + sentinel + '"', 400)
  await send(f, dd, { id: sentinel }, 400)
  await send(f, dd, { ...payloads().datadog, transition: '__proto__' }, 400)
  await send(f, dd, payloads().datadog, 401, { headers: { authorization: 'Bearer ' + sentinel } })
  await send(f, dd, payloads().datadog)
  for (const value of [JSON.stringify(errors), await persisted(f), JSON.stringify(await list(f))])
    for (const blocked of [sentinel, dd.key, 'example.test', '1234567891011'])
      assert.ok(!value.includes(blocked))
})

test('#53 · painel prepara a prévia local sem enviar o exemplo e mostra o deploy do incidente recebido', async (t) => {
  const f = await site(t)
  await indexed(f)
  const dd = await create(f, 'datadog')
  const sample = payloads().datadog
  await send(f, dd, sample)
  const requests = []
  const { w, q } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes', (w) => {
    const send = w.fetch
    w.fetch = (url, opts) => {
      requests.push([url, opts.body])
      return send(url, opts)
    }
  })
  const open = q('[data-act=incidents]')
  assert.ok(open)
  open.click()
  await until(() => q('form[data-action=incidentPreview]'))
  assert.ok(q('dialog [data-act=incidentImpact][data-id="' + deploy + '"]'))
  assert.ok(q('dialog').textContent.includes('Entrega confirmada'))
  assert.ok(!q('dialog').textContent.includes(dd.key))
  const form = q('form[data-action=incidentPreview]')
  const before = requests.length
  form.elements.source.value = 'datadog'
  form.elements.payload.value = JSON.stringify(sample)
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('#incident-preview').textContent.includes('counter/incident/1'))
  assert.equal(form.elements.payload.value, '')
  assert.equal(requests.length, before)
  assert.ok(!JSON.stringify(requests).includes(sentinel))
  assert.ok(!q('dialog').textContent.includes(sentinel))
  assert.equal((await list(f)).total, 1)
  form.elements.payload.value = '{"bad":"' + sentinel
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('#incident-preview').textContent.includes('Confira'))
  assert.equal(form.elements.payload.value, '')
  assert.equal(requests.length, before)
  assert.ok(!q('dialog').textContent.includes(sentinel))
  q('[data-act=incidentImpact]').click()
  await until(() => q('[name=impactSha]')?.value === deploy)
  assert.equal(q('[name=impactFile]').value, 'payment.js')
})

test('#53 · titular conecta, troca a chave e revoga pelo painel, com exibição única', async (t) => {
  const f = await site(t)
  const { w, q } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  const setup = async (action) => {
    const control = '[data-act=incidentSetup][data-id^="' + action + ':datadog"]'
    await until(() => q(control))
    q(control).click()
    const form = q('form[data-action=incident-source]')
    assert.equal(form.elements.action.value, action)
    form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  }
  q('[data-act=incidents]').click()
  await setup('create')
  await until(() => q('dialog pre')?.textContent.startsWith('cpi_'))
  const key = q('dialog pre').textContent
  const [channel] = (await list(f)).sources
  assert.equal(channel.key, undefined)
  const sample = payloads().datadog
  await send(f, { ...channel, key }, sample)
  q('dialog [data-act=incidents]').click()
  await setup('rotate')
  await until(() => q('dialog pre')?.textContent.startsWith('cpi_'))
  const next = q('dialog pre').textContent
  assert.notEqual(key, next)
  await send(f, { ...channel, key }, sample, 401)
  await send(f, { ...channel, key: next }, sample)
  q('dialog [data-act=incidents]').click()
  await setup('revoke')
  await until(() => q('[data-id="create:datadog"]'))
  assert.ok(!q('dialog').textContent.includes(next))
  await send(f, { ...channel, key: next }, sample, 401)
})

test('#53 · o teto por projeto rejeita somente novas entradas, sem renovar a retenção', async (t) => {
  const f = await site(t)
  const channel = await create(f, 'datadog')
  const sample = payloads().datadog
  await send(f, channel, sample)
  const [item] = (await list(f)).items
  const scope = f.owner.workspace + '/' + f.p.id
  await f.api.store.tx(async (db) => {
    for (let i = 1; i < 1000; i++)
      await db.put(
        'incident',
        scope,
        String(i),
        { ...item, id: String(i) },
        Date.parse(item.observedAt) - 100,
      )
  })
  await send(f, channel, { ...sample, id: '5555' }, 429)
  assert.deepEqual(await send(f, channel, { ...sample, timestamp: String(Date.now()) }), {
    accepted: 0,
    duplicates: 1,
  })
  const page = await list(f)
  assert.equal(page.total, 1000)
  assert.deepEqual(page.items[0], item)
})

test('#53 · OTLP conta o lote antes de filtrar e aceita log sem trace somente com identidade estável', async (t) => {
  const f = await site(t)
  const channel = await create(f, 'opentelemetry')
  const { logs } = payloads()
  const rows = logs.resourceLogs[0].scopeLogs[0].logRecords
  delete rows[0].traceId
  delete rows[0].spanId
  await send(f, channel, logs, 400)
  rows[0].attributes.push(attribute('log.record.uid', sentinel))
  await send(f, channel, logs)
  await send(f, channel, logs)
  rows.push(...Array.from({ length: 25 }, () => ({ severityNumber: 9 })))
  await send(f, channel, logs, 413)
  assert.equal((await list(f)).total, 1)
  assert.ok(!(await persisted(f)).includes(sentinel))
})

test(
  '#53 · PostgreSQL serializa a mesma entrega entre duas réplicas e não armazena a carga bruta',
  pgOnly,
  async (t) => {
    const { env, admin } = await isolatedPostgres(t)
    const f = await site(t, { env })
    const { createApi } = await import('../platform/api.mjs')
    const { makeServer } = await import('../server.js')
    const { once } = await import('node:events')
    const api = await createApi(f.env, { noTimer: true })
    const server = makeServer({ api }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      server.close()
      server.closeAllConnections()
      await api.close()
    })
    const second = { root: 'http://127.0.0.1:' + server.address().port }
    const target = await create(f, 'sentry')
    const sample = payloads().sentry
    const results = await Promise.all([f, second, second, f].map((replica) => send(replica, target, sample)))
    assert.equal(
      results.reduce((n, r) => n + r.accepted, 0),
      1,
    )
    assert.equal((await list(f)).total, 1)
    const stored = JSON.stringify((await admin.query('SELECT * FROM cp_items')).rows)
    for (const blocked of [sentinel, clientSecret, eventId, 'example.test'])
      assert.ok(!stored.includes(blocked))
  },
)
