import test from 'node:test'
import assert from 'node:assert/strict'
import timers from 'node:timers/promises'
import { PGlite } from '@electric-sql/pglite'
import { site, rule } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'

const sentinel = 'SENTINELA_PRIVADA_54'
const image = 'sha256:' + 'b'.repeat(64)
const capabilities = { protocol: 1, replay: 1, replayImage: image }
const fixed = () => ({
  format: 'counter/replay/1',
  kind: 'synthetic',
  tables: [{ table: 't1', columns: ['c1'], rows: [[915743], [12]] }],
  migrations: [
    {
      up: [{ op: 'add', table: 't1', column: 'c2', value: 'clock' }],
      down: [{ op: 'drop', table: 't1', column: 'c2' }],
    },
  ],
  probe: { table: 't1', column: 'c2', expected: ['clock', 'clock'] },
})
function broken() {
  const plan = fixed()
  plan.migrations[0].up[0].column = 'c3'
  plan.migrations[0].down[0].column = 'c3'
  return plan
}
const clean = { probe: 'match', changed: [2, 2], restored: [true] }
async function setup(t, env = {}) {
  const f = await site(t, { env })
  const channel = await f.action('incident-source', { source: 'datadog', action: 'create' })
  const timestamp = String(Date.now() - 1000)
  const response = await fetch(f.root + channel.path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + channel.key, 'content-type': 'application/json' },
    body: JSON.stringify({ id: '54', transition: 'Triggered', timestamp, body: sentinel }),
  })
  assert.equal(response.status, 200)
  const page = (actor = f.owner) => actor.request('incidents?p=' + f.p.id)
  const [incident] = (await page()).items
  const { key } = await f.action('key')
  const runner = (op, body, status) =>
    f.owner.request('runner/' + op, body, status, { authorization: 'Bearer ' + key })
  const authorize = (plan = fixed(), status = 200, overrides = {}) =>
    f.action(
      'replay-source',
      {
        action: 'authorize',
        incident: incident.id,
        plan,
        confirmed: true,
        ...overrides,
      },
      status,
    )
  const schedule = (s, requestId = 'request-replay-54', status = 200, overrides = {}) =>
    f.action('replay', { sourceId: s.id, revision: s.revision, requestId, ...overrides }, status)
  const discard = (s, status) =>
    f.action('replay-source', { action: 'discard', sourceId: s.id, revision: s.revision }, status)
  return { ...f, page, incident, runner, authorize, schedule, discard, scope: f.p.w + '/' + f.p.id }
}
function proof(job, trial = clean) {
  return { id: job.id, lease: job.lease, revision: job.replay.revision, trials: [trial, trial] }
}
async function noData(f) {
  const text = await f.api.store.tx(async (db) => {
    const rows = []
    for (const kind of ['job', 'queue', 'replaySource', 'jobRequest', 'activity', 'incident'])
      for await (const row of db.scan(kind)) rows.push(row)
    return JSON.stringify(rows)
  })
  const visible = text + JSON.stringify(await f.page()) + JSON.stringify(await f.state())
  for (const value of [sentinel, '915743', '"rows":', '"expected":'])
    assert.ok(!visible.includes(value), 'Origem fora do cofre')
}

test('#54 · versões autorizadas e cifradas só chegam ao executor habilitado do projeto', async (t) => {
  const f = await setup(t)
  const a = await f.authorize(broken())
  const b = await f.authorize({ ...fixed(), kind: 'redacted' })
  assert.notEqual(a.id, b.id)
  assert.notEqual(a.revision, b.revision)
  assert.match(b.revision, /^[a-f0-9]{64}$/)
  assert.equal(b.incident, f.incident.id)
  assert.ok(Date.parse(b.expiresAt) <= Date.parse(f.incident.expiresAt))
  assert.ok(Date.parse(b.expiresAt) <= Date.now() + 86400000)
  assert.equal((await f.page()).replaySources.length, 2)
  const other = await f.owner.request('project', { name: 'Outro' })
  await f.authorize(fixed(), 404, { project: other.id })
  await f.schedule(a, 'outro-projeto', 404, { project: other.id })
  for (const role of ['viewer', 'editor']) {
    const visitor = f.browser()
    await visitor.signup('visitante-' + role, (await f.action('invite', { role })).code)
    assert.deepEqual((await f.page(visitor)).replaySources, [])
    await visitor.request(
      'replay-source',
      { project: f.p.id, action: 'authorize', plan: fixed(), incident: f.incident.id, confirmed: true },
      403,
    )
    await visitor.request(
      'replay-source',
      { project: f.p.id, action: 'discard', sourceId: b.id, revision: b.revision },
      403,
    )
    await visitor.request(
      'replay',
      { project: f.p.id, sourceId: b.id, revision: b.revision, requestId: 'ilegitimo' },
      403,
    )
  }
  await f.authorize(fixed(), 400, { confirmed: false })
  await f.schedule({ ...a, revision: b.revision }, 'trocada-54', 409)
  const j = await f.schedule(b)
  assert.equal((await f.schedule(b)).id, j.id)
  await f.schedule(a, 'request-replay-54', 409)
  assert.equal((await f.state()).usage, 1)
  assert.equal((await f.runner('claim', { protocol: 1 })).idle, true)
  const request = await f.runner('claim', capabilities)
  assert.equal(request.id, j.id)
  assert.equal(request.replay.clock, f.incident.observedAt)
  assert.equal(request.replay.revision, b.revision)
  assert.equal(request.replay.image, image)
  assert.deepEqual(request.replay.plan, { ...fixed(), kind: 'redacted' })
  await noData(f)
  const refused = await setup(t, { ENCRYPTION_KEY: '' })
  await refused.authorize(fixed(), 503)
})

test('#54 · a entrada recusa dumps, texto livre, SQL, relógio do cliente e limites excedidos', async (t) => {
  const f = await setup(t)
  const rejected = [
    (p) => (p.kind = 'production'),
    (p) => (p.format = 'replay/2'),
    (p) => (p.sql = sentinel),
    (p) => (p.clock = new Date().toISOString()),
    (p) => (p.tables[0].table = 'email'),
    (p) => (p.tables[0].columns = ['c1; SELECT 1']),
    (p) => (p.tables[0].rows = [[sentinel]]),
    (p) => (p.tables[0].rows = [[1, 2]]),
    (p) => (p.tables[0].rows = Array(129).fill([1])),
    (p) => (p.tables[0].rows = [[9999999999]]),
    (p) => p.tables.push(p.tables[0]),
    (p) => (p.migrations[0].up[0].value = { url: sentinel }),
    (p) => (p.migrations[0].up[0].op = 'exec'),
    (p) => (p.migrations[0].down[0].sql = sentinel),
    (p) => (p.migrations[0].up[0].column = 'c1'),
    (p) => (p.migrations = Array(9).fill(p.migrations[0])),
    (p) => (p.probe.expected = [false]),
    (p) => (p.probe.table = 't9'),
  ]
  for (const mutate of rejected) {
    const plan = fixed()
    mutate(plan)
    const reply = await f.authorize(plan, 400)
    assert.ok(!JSON.stringify(reply).includes(sentinel))
  }
  assert.equal((await f.page()).replaySources.length, 0)
  await noData(f)
})

test('#54 · descarte remove o conteúdo, cancela pendências e invalida a reserva em andamento', async (t) => {
  const f = await setup(t)
  const s = await f.authorize()
  await f.schedule(s)
  await f.schedule(s, 'segunda-reserva')
  const request = await f.runner('claim', capabilities)
  await f.discard({ ...s, revision: '1'.repeat(64) }, 409)
  await f.discard(s)
  assert.equal(await f.api.store.tx((db) => db.count('replaySource', f.scope)), 0)
  assert.equal((await f.state()).queueTotal, 0)
  assert.ok((await f.state()).jobs.every((j) => j.status === 'canceled'))
  await f.runner('extend', { id: request.id, lease: request.lease }, 409)
  await f.runner('complete', proof(request), 409)
  await f.schedule(s, 'outra-reserva', 404)
  assert.equal((await f.runner('claim', capabilities)).idle, true)
})

test('#54 · expiração da fonte ou do incidente retira a autorização durante a medição', async (t) => {
  for (const expired of ['replaySource', 'incident']) {
    const f = await setup(t)
    const s = await f.authorize()
    await f.schedule(s)
    const request = await f.runner('claim', capabilities)
    await f.api.store.tx(async (db) => {
      const key = expired === 'replaySource' ? s.id : f.incident.id
      const old = await db.get(expired, f.scope, key)
      await db.put(expired, f.scope, key, { ...old, expiresAt: new Date(0).toISOString() }, 0)
    })
    await f.runner('complete', proof(request), 409)
    assert.equal((await f.page()).replaySources.length, 0)
    assert.equal(await f.api.store.tx((db) => db.count('replaySource', f.scope)), 0)
    assert.equal((await f.state()).queueTotal, 0)
  }
})

test('#54 · fila cobra uma vez e não aceita sucesso parcial, versão trocada ou resultados arbitrários', async (t) => {
  const f = await setup(t)
  const s = await f.authorize()
  await f.schedule(s)
  const request = await f.runner('claim', capabilities)
  const body = proof(request)
  await f.runner('complete', { ...body, revision: '0'.repeat(64) }, 409)
  await f.runner('complete', { ...body, trials: [clean] }, 422)
  await f.runner('complete', { ...body, trials: [clean, { ...clean, sql: sentinel }] }, 422)
  await f.runner('complete', { ...body, trials: [clean, { ...clean, changed: [400, 400] }] }, 422)
  await f.runner('complete', { ...body, trials: [clean, { ...clean, restored: [] }] }, 422)
  const result = await f.runner('complete', body)
  assert.equal(result.status, 'passed')
  assert.equal((await f.runner('complete', body)).duplicate, true)
  const state = await f.state()
  assert.equal(state.jobs[0].replayResult.reversible, true)
  assert.equal(state.jobs[0].replayResult.probe, 'match')
  assert.deepEqual(state.jobs[0].replayResult.changed, [2, 2])
  assert.equal(state.usage, 1)
  assert.equal(state.openTotal, 0)
  assert.equal(state.queueTotal, 0)
  await noData(f)
})

test('#54 · ensaio instável, perda no retorno e defeito de esquema não viram aprovação', async (t) => {
  const f = await setup(t)
  const source = await f.authorize()
  for (const [kind, trial, status] of [
    ['unstable', { ...clean, probe: 'mismatch' }, 'incomplete'],
    ['rollback', { ...clean, restored: [false] }, 'failed'],
    ['failure', { ...clean, probe: 'missing_column' }, 'failed'],
    ['mismatch', { ...clean, probe: 'mismatch' }, 'failed'],
  ]) {
    await f.schedule(source, 'caso-54-' + kind)
    const request = await f.runner('claim', capabilities)
    const body = proof(request, trial)
    if (kind === 'unstable') body.trials[0] = clean
    assert.equal((await f.runner('complete', body)).status, status)
  }
  const jobs = (await f.state()).jobs
  assert.equal(jobs.find((j) => j.replayResult?.probe === 'match').replayResult.reversible, false)
  assert.ok(jobs.every((j) => j.status !== 'passed'))
})

test('#54 · um sucesso incompatível com as colunas, os dados ou as diferenças é recusado', async (t) => {
  const f = await setup(t)
  const wrong = fixed()
  wrong.probe.expected = [1, 2]
  const lossy = fixed()
  lossy.migrations[0].down = [
    { op: 'drop', table: 't1', column: 'c2' },
    { op: 'set', table: 't1', column: 'c1', value: 0 },
  ]
  for (const [plan, result] of [
    [broken(), clean],
    [wrong, clean],
    [lossy, clean],
    [fixed(), { ...clean, changed: [0, 0] }],
  ]) {
    const source = await f.authorize(plan)
    await f.schedule(source, 'pedido-' + source.id)
    const request = await f.runner('claim', capabilities)
    await f.runner('complete', proof(request, result), 422)
    await f.discard(source)
  }
})

test('#54 · executor legado ainda mede trabalhos comuns e nunca recebe o instantâneo', async (t) => {
  const f = await setup(t)
  const source = await f.authorize()
  await f.schedule(source)
  const r = await f.action('rule', rule)
  await f.action('decide', { ruleId: r.id, status: 'approved' })
  const ordinary = await f.action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
  const request = await f.runner('claim', { protocol: 1 })
  assert.equal(request.id, ordinary.id)
  assert.equal(request.replay, undefined)
  const j = await f.runner('claim', capabilities)
  assert.equal(j.replay.revision, source.revision)
  await f.runner('complete', {
    id: j.id,
    lease: j.lease,
    revision: j.replay.revision,
    error: true,
    detail: sentinel,
  })
  assert.equal((await f.state()).jobs.find((o) => o.id === j.id).status, 'error')
  assert.ok(!JSON.stringify((await f.state()).jobs).includes(sentinel))
})

const at = '2026-12-01T12:30:00.000Z'
async function exercise(execute) {
  const { compileReplay } = await import('../lib/replay.mjs')
  const run = (plan) => execute(compileReplay(plan, at))
  const original = await run(broken())
  assert.deepEqual(original, { ...clean, probe: 'missing_column' })
  assert.deepEqual(await run(fixed()), clean)
  assert.deepEqual(await run(fixed()), clean)
  assert.deepEqual(await run(broken()), original)
  const plan = fixed()
  plan.migrations.push({
    up: [{ op: 'drop', table: 't1', column: 'c1' }],
    down: [{ op: 'add', table: 't1', column: 'c1', value: 0 }],
  })
  const loss = await run(plan)
  assert.equal(loss.probe, 'match')
  assert.deepEqual(loss.changed, [2, 2, 2, 2])
  assert.deepEqual(loss.restored, [false, false])
  const reordered = fixed()
  reordered.tables[0] = {
    table: 't1',
    columns: ['c1', 'c2'],
    rows: [
      [5, 10],
      [5, 11],
    ],
  }
  reordered.probe.expected = [10, 11]
  reordered.migrations = [
    {
      up: [{ op: 'drop', table: 't1', column: 'c1' }],
      down: [{ op: 'add', table: 't1', column: 'c1', value: 5 }],
    },
  ]
  assert.deepEqual((await run(reordered)).restored, [false])
  const data = fixed()
  data.tables.push({ table: 't2', columns: ['c1'], rows: [[null]] })
  data.migrations.unshift({
    up: [{ op: 'rename', table: 't2', column: 'c1', to: 'c2' }],
    down: [{ op: 'rename', table: 't2', column: 'c2', to: 'c1' }],
  })
  data.probe.expected = [12, 12]
  assert.deepEqual(await run(data), { probe: 'mismatch', changed: [1, 2, 2, 1], restored: [true, true] })
  data.migrations[1].down = []
  assert.ok((await run(data)).restored.includes(false))
  const clock = fixed()
  clock.migrations[0].up[0].value = 0
  assert.equal((await run(clock)).probe, 'mismatch')
  assert.deepEqual(await run(fixed()), clean)
}

test('#54 · PostgreSQL embarcado reproduz a falha de esquema, a correção e a perda de dados no down', async (t) => {
  const db = new PGlite()
  t.after(() => db.close())
  await exercise(async (sql) => {
    const batch = await db.exec(sql)
    const report = batch.flatMap((r) => r.rows).find((row) => row.report).report
    assert.equal((await db.query("SELECT to_regclass('pg_temp.t1') AS id")).rows[0].id, null)
    return report
  })
})
test('#54 · PostgreSQL real executa ida e volta sem contaminar a repetição seguinte', pgOnly, async (t) => {
  const { admin } = await isolatedPostgres(t)
  await exercise(async (sql) => {
    const results = await admin.query(sql)
    return results.flatMap((r) => r.rows).find((row) => row.report).report
  })
})

test(
  '#54 · PostgreSQL reserva uma vez, preserva a imagem e rejeita a entrega da reserva anterior',
  pgOnly,
  async (t) => {
    const { env } = await isolatedPostgres(t)
    const f = await setup(t, env)
    const s = await f.authorize()
    const [a, b] = await Promise.all([f.schedule(s), f.schedule(s)])
    assert.equal(a.id, b.id)
    assert.equal((await f.state()).usage, 1)
    const claims = await Promise.all([f.runner('claim', capabilities), f.runner('claim', capabilities)])
    assert.equal(claims.filter((r) => r.idle).length, 1)
    const old = claims.find((r) => !r.idle)
    await f.api.store.tx(async (db) => {
      const job = await db.get('job', f.p.id, a.id)
      await db.put('job', f.p.id, a.id, { ...job, until: 0 })
    })
    assert.equal(
      (await f.runner('claim', { ...capabilities, replayImage: 'sha256:' + 'c'.repeat(64) })).incompatible,
      true,
    )
    const fresh = await f.runner('claim', capabilities)
    assert.notEqual(fresh.lease, old.lease)
    await f.runner('complete', proof(old), 409)
    assert.equal((await f.runner('complete', proof(fresh))).status, 'passed')
    await f.discard(s)
    await noData(f)
  },
)

for (const postgres of [false, true])
  test(
    '#54 · a imagem de outra reserva não bloqueia a fila em ' + (postgres ? 'PostgreSQL' : 'SQLite'),
    postgres ? pgOnly : {},
    async (t) => {
      const f = await setup(t, postgres ? (await isolatedPostgres(t)).env : {})
      const source = await f.authorize()
      const first = await f.schedule(source, 'primeiro-54')
      const old = await f.runner('claim', capabilities)
      assert.equal(old.id, first.id)
      await f.api.store.tx(async (db) => {
        const job = await db.get('job', f.p.id, first.id)
        await db.put('job', f.p.id, first.id, { ...job, until: 0 })
      })
      const other = { ...capabilities, replayImage: 'sha256:' + 'c'.repeat(64) }
      const approved = await f.action('rule', rule)
      await f.action('decide', { ruleId: approved.id, status: 'approved' })
      const git = await f.action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
      const second = await f.schedule(source, 'segundo-54')
      // Fixar a ordem até quando as inserções caem no mesmo milissegundo.
      await f.api.store.tx(async (db) => {
        const start = Date.now() - 100
        for (const [i, { id }] of [first, git, second].entries()) {
          const marker = await db.get('queue', f.p.id, id)
          await db.put('queue', f.p.id, id, marker, start + i)
        }
      })
      const ordinary = await f.runner('claim', other)
      assert.equal(ordinary.id, git.id)
      assert.equal(ordinary.replay, undefined)
      const fresh = await f.runner('claim', other)
      assert.equal(fresh.id, second.id)
      assert.equal(fresh.replay.image, other.replayImage)
      assert.equal((await f.runner('complete', proof(fresh))).status, 'passed')
      assert.deepEqual(await f.runner('claim', other), {
        idle: true,
        incompatible: true,
        reason: 'replay_image',
      })
      const waiting = await f.api.store.tx((db) => db.get('job', f.p.id, first.id))
      assert.equal(waiting.attempts, 1)
      assert.equal(waiting.replay.image, image)
      const resumed = await f.runner('claim', capabilities)
      assert.equal(resumed.id, old.id)
      assert.equal(resumed.replay.image, image)
      assert.notEqual(resumed.lease, old.lease)
      await f.runner('complete', proof(old), 409)
      assert.equal((await f.runner('complete', proof(resumed))).status, 'passed')
      assert.equal((await f.state()).usage, 3)
    },
  )

test('#54 · o executor aguarda outra reserva quando a única reprodução exige outra imagem', async (t) => {
  const { work } = await import('../worker.mjs')
  const env = { CP_URL: 'http://localhost', CP_KEY: 'teste', CP_REPO: '.', CP_ADAPTER: 'exemplo' }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return Response.json({ idle: true, incompatible: true, ...(calls <= 2 && { reason: 'replay_image' }) })
  })
  await assert.rejects(work(env, true), /outra imagem/)
  const pause = t.mock.method(timers, 'setTimeout', async () => {})
  await assert.rejects(work(env), /Versão do executor incompatível/)
  assert.deepEqual(
    pause.mock.calls.map((call) => call.arguments),
    [[8000]],
  )
  assert.equal(calls, 3)
})

test('#54 · o painel do executor mostra as diferenças de ida e volta sem linhas de origem', async (t) => {
  const f = await setup(t)
  const source = await f.authorize()
  await f.schedule(source)
  const request = await f.runner('claim', capabilities)
  await f.runner('complete', proof(request))
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  const text = q('#view').textContent
  assert.ok(text.includes(source.revision.slice(0, 12)))
  assert.ok(text.includes('Ida 1 · criar t1.c2'))
  assert.ok(text.includes('Volta 1 · remover t1.c2'))
  assert.ok(text.includes('restaurado'))
  assert.ok(!text.includes('915743'))
})
test('#54 · o executor valida novamente a entrada e rejeita texto livre antes do Docker', async () => {
  const { compileReplay } = await import('../lib/replay.mjs')
  for (const value of [sentinel, 1.5, {}, false, Number.MAX_SAFE_INTEGER]) {
    const plan = fixed()
    plan.migrations[0].up[0].value = value
    assert.throws(() => compileReplay(plan, at))
  }
  assert.throws(() => compileReplay(fixed(), sentinel))
  const plan = fixed()
  plan.probe.column = sentinel
  assert.throws(() => compileReplay(plan, at))
  const sql = compileReplay(fixed(), at)
  assert.ok(sql.includes(String(Date.parse(at))))
  assert.doesNotMatch(sql, /now\(\)|current_timestamp|clock_timestamp|random\(/i)
})

test('#54 · um container por tentativa, sem credenciais ou volumes, removido também após timeout', async (t) => {
  const { runEphemeral } = await import('../lib/replay-postgres.mjs')
  const calls = []
  t.mock.property(process, 'env', { ...process.env, CP_KEY: sentinel })
  const exec = (command, args, options) => {
    calls.push({ command, args, options })
    if (args[0] === 'run') throw Object.assign(Error(sentinel), { code: 'ETIMEDOUT', stderr: sentinel })
    return ''
  }
  const names = []
  for (let i = 0; i < 2; i++) {
    const start = calls.length
    assert.throws(
      () => runEphemeral('SELECT 1', image, { exec }),
      (e) => !e.message.includes(sentinel) && e.code === 'timeout',
    )
    const run = calls[start]
    assert.equal(run.command, 'docker')
    assert.equal(run.args[0], 'run')
    for (const flag of ['--network=none', '--read-only', '--cap-drop=ALL', '--pull=never', '--rm'])
      assert.ok(run.args.includes(flag))
    assert.ok(run.args.includes('--tmpfs') || run.args.some((a) => a.startsWith('--tmpfs=')))
    assert.ok(!run.args.some((a) => ['-v', '--volume', '--env-file', '--mount'].includes(a)))
    assert.ok(!JSON.stringify(run).includes(sentinel))
    assert.equal(run.options.input, 'SELECT 1')
    const name = run.args[run.args.indexOf('--name') + 1]
    names.push(name)
    assert.ok(
      calls
        .slice(start + 1)
        .some(
          (c) =>
            c.args[0] === 'rm' && c.args.includes(name) && c.args.includes('-f') && c.args.includes('-v'),
        ),
    )
  }
  assert.notEqual(names[0], names[1])
})

test('#54 · painel exige autorização, exibe a versão, agenda e permite descarte sem mostrar linhas', async (t) => {
  const f = await setup(t)
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  const submit = (form) => form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  q('[data-act=incidents]').click()
  await until(() => q('[data-act=replaySetup]'))
  q('[data-act=replaySetup]').click()
  const form = q('form[data-action="replay-source"]')
  assert.equal(form.elements.confirmed.checked, false)
  form.elements.confirmed.checked = true
  form.elements.plan.value = JSON.stringify(fixed())
  submit(form)
  await until(() => q('[data-act=replayStart]'))
  const [s] = (await f.page()).replaySources
  assert.ok(q('dialog').textContent.includes(s.revision.slice(0, 12)))
  assert.ok(!q('dialog').textContent.includes('915743'))
  q('[data-act=replayStart]').click()
  submit(q('form[data-action=replay]'))
  await until(() => q('[data-act=replayDiscard]'))
  assert.equal((await f.state()).queueTotal, 1)
  q('[data-act=replayDiscard]').click()
  submit(q('form[data-action="replay-source"]'))
  await until(() => q('[data-act=replaySetup]'))
  assert.equal((await f.state()).queueTotal, 0)
  assert.equal(q('[data-act=replayStart]'), null)
})

test('#55 · versão temporal exige capacidade nova, preserva a fila v1 e prova duas execuções vinculadas', async (t) => {
  const { race, late } = await import('./delivery-fixtures.mjs')
  const f = await setup(t)
  const source = await f.authorize({ ...race(), kind: 'redacted' })
  assert.equal(source.format, 'counter/deliveries/1')
  await f.schedule(source, 'entregas-55')
  await f.schedule(source, 'entregas-55')
  assert.equal((await f.state()).usage, 1)
  const legacy = await f.authorize()
  const v1 = await f.schedule(legacy, 'original-54')
  assert.equal((await f.runner('claim', capabilities)).id, v1.id)
  assert.equal((await f.runner('claim', capabilities)).idle, true)
  const enabled = { ...capabilities, deliveries: 1 }
  const job = await f.runner('claim', enabled)
  assert.equal(job.replay.revision, source.revision)
  assert.equal(job.replay.clock, f.incident.observedAt)
  const { analyzeDeliveries } = await import('../lib/deliveries.mjs')
  const simulated = analyzeDeliveries(job.replay.plan)
  const trial = {
    effects: simulated.sequence.map((s) => s.effect),
    reduced: simulated.reduction.sequence.map((s) => s.effect),
  }
  const body = proof(job, trial)
  await f.runner('complete', { ...body, revision: legacy.revision }, 409)
  await f.runner('complete', proof(job, { ...trial, reduced: null }), 422)
  await f.runner('complete', proof(job, { ...trial, headers: sentinel }), 422)
  assert.equal((await f.runner('complete', body)).status, 'failed')
  assert.equal((await f.runner('complete', body)).duplicate, true)
  const result = (await f.state()).jobs.find((j) => j.id === job.id).replayResult
  assert.equal(result.seed, 55)
  assert.equal(result.firstDivergence.reason, 'duplicate_write')
  assert.equal(result.reduction.sequence.length, 4)
  assert.ok(!JSON.stringify(result).includes(sentinel))
  const next = await f.authorize(late())
  await f.schedule(next, 'webhook-55')
  const reserved = await f.runner('claim', enabled)
  await f.discard(next)
  await f.runner('complete', proof(reserved, trial), 409)
  assert.equal((await f.state()).openTotal, 0)
  await noData(f)
})

test('#55 · painel prepara a corrida e mostra a semente, a primeira divergência e a sequência reduzida', async (t) => {
  const f = await setup(t)
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#integracoes')
  q('[data-act=incidents]').click()
  await until(() => q('[data-act=deliverySetup]'))
  q('[data-act=deliverySetup]').click()
  const form = q('form[data-action="replay-source"]')
  const plan = JSON.parse(form.elements.plan.value)
  assert.equal(plan.format, 'counter/deliveries/1')
  assert.equal(form.elements.confirmed.checked, false)
  form.elements.confirmed.checked = true
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('[data-act=replayStart]'))
  const [source] = (await f.page()).replaySources
  await f.schedule(source)
  const job = await f.runner('claim', { ...capabilities, deliveries: 1 })
  const { analyzeDeliveries } = await import('../lib/deliveries.mjs')
  const model = analyzeDeliveries(plan)
  const trial = {
    effects: model.sequence.map((s) => s.effect),
    reduced: model.reduction.sequence.map((s) => s.effect),
  }
  await f.runner('complete', proof(job, trial))
  const panel = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  const text = panel.q('#view').textContent
  assert.ok(text.includes('Semente ' + plan.seed))
  assert.ok(text.includes('Primeira divergência'))
  assert.ok(text.includes('Escrita duplicada'))
  assert.ok(text.includes('Sequência reduzida'))
  assert.ok(!text.includes(sentinel))
})

for (const postgres of [false, true])
  test(
    '#55 · a fila respeita o formato e a imagem ao mesmo tempo em ' + (postgres ? 'PostgreSQL' : 'SQLite'),
    postgres ? pgOnly : {},
    async (t) => {
      const { race } = await import('./delivery-fixtures.mjs')
      const f = await setup(t, postgres ? (await isolatedPostgres(t)).env : {})
      const legacy = await f.schedule(await f.authorize(), 'anterior-55')
      const pinned = await f.runner('claim', capabilities)
      assert.equal(pinned.id, legacy.id)
      const temporal = await f.schedule(await f.authorize(race()), 'temporal-55')
      await f.api.store.tx(async (db) => {
        const job = await db.get('job', f.p.id, pinned.id)
        await db.put('job', f.p.id, job.id, { ...job, until: 0 })
        const marker = await db.get('queue', f.p.id, job.id)
        await db.put('queue', f.p.id, job.id, marker, Date.now() - 1000)
      })
      const other = { ...capabilities, replayImage: 'sha256:' + 'c'.repeat(64) }
      assert.deepEqual(await f.runner('claim', other), {
        idle: true,
        incompatible: true,
        reason: 'replay_image',
      })
      const ready = await f.runner('claim', { ...other, deliveries: 1 })
      assert.equal(ready.id, temporal.id)
      assert.equal(ready.replay.image, other.replayImage)
      const resumed = await f.runner('claim', capabilities)
      assert.equal(resumed.id, legacy.id)
      assert.equal(resumed.replay.image, pinned.replay.image)
      assert.equal((await f.runner('complete', proof(resumed))).status, 'passed')
    },
  )
