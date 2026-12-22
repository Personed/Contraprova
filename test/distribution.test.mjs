import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { site, rule } from './helpers.mjs'
import { fixture } from './checks-fixture.mjs'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { runner } from '../platform/jobs.mjs'
import { contractOf } from '../platform/evidence.mjs'
import { createRepo } from '../example/build.mjs'
import { git, scanBatch } from '../lib/runner.mjs'
import { measureJob, work } from '../worker.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const sha = (n) => n.toString(16).padStart(40, '0')
const batch = (n = 2) => ({ base: sha(0), heads: Array.from({ length: n }, (_, i) => ({ sha: sha(i + 1) })) })
const executor = { adapter: 'a'.repeat(64), runtime: 'b'.repeat(64), repeat: 1 }
const capabilities = { protocol: 1, coverage: 1, states: 1, contracts: [2], executor }
const requestId = 'pedido-48-unico'
async function setup(t, store, first = rule) {
  const f = await site(t, store ? { store: { tx: store.tx, close: async () => {} } } : {})
  const add = async (r) => {
    const { id } = await f.action('rule', r)
    await f.action('decide', { ruleId: id, status: 'approved' })
    return id
  }
  const ruleId = await add(first)
  const { key } = await f.action('key')
  const run = (op, b, status = 200) =>
    f.owner.request('runner/' + op, b, status, { authorization: 'Bearer ' + key })
  const claim = async (config = capabilities) => {
    const j = await run('claim', config)
    assert.ok(Number.isInteger(j.mask), 'Faltou uma reserva por estado')
    assert.equal(j.project, f.p.id)
    assert.match(j.revision, /^[a-f0-9]{64}$/)
    return j
  }
  const read = (id) => f.owner.request('run?p=' + f.p.id + '&id=' + id)
  const stored = async (id) => f.api.store.tx((db) => db.get('job', f.p.id, id))
  return { ...f, ruleId, key, run, claim, read, stored, add }
}
function ticket({ id, mask, revision, lease }) {
  return { id, mask, revision, lease }
}
function result(j, fail = () => false) {
  return {
    ...ticket(j),
    reports: j.rules.map((r) => ({
      adapter: executor.adapter,
      repeat: 1,
      ruleId: r.id,
      contractId: contractOf(r),
      format: r.contract ? 'counter/2' : 'counter/1',
      contract: r.contract,
      ruleRevision: r.ruleRevision,
      rule: r.name,
      unit: r.unit,
      expected: r.expected,
      commits: [j.base, ...j.heads.map((h) => h.sha)],
      parents: j.heads.map(() => j.base),
      branches: j.heads.map((_, i) => 'parte' + i),
      rows: [{ mask: j.mask, value: fail(j.mask, r) ? 1300 : r.expected }],
    })),
  }
}
async function expire(f, j) {
  await f.api.store.tx(async (db) => {
    const parent = await db.get('job', f.p.id, j.id)
    parent.partition.states.find((item) => item.mask === j.mask).until = 0
    parent.until = 0
    await db.put('job', f.p.id, j.id, parent)
  })
}
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'counter-48-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function source(t, n = 3) {
  const dir = temp(t),
    repo = join(dir, 'clone')
  createRepo(repo)
  const ref = (b) => git(repo, 'rev-parse', b)
  const request = {
    base: ref('main'),
    heads: ['stream', 'router', 'ledger', 'batch', 'model'].slice(0, n).map((b) => ({ sha: ref(b) })),
  }
  const env = {
    CP_MODE: 'local-trusted',
    CP_REPO: repo,
    CP_ADAPTER: resolve('example/adapter.mjs'),
    CP_REPEAT: '1',
  }
  return { dir, repo, request, env }
}

test('#48 · reenvios concorrentes de um agendamento debitam uma só análise por projeto', async (t) => {
  const f = await setup(t)
  const inputs = { ...batch(), requestId }
  const ids = await Promise.all([f.action('job', inputs), f.action('job', inputs)])
  assert.equal(ids[0].id, ids[1].id)
  assert.ok(ids.some((j) => j.reused))
  await f.action('job', { ...batch(3), requestId }, 409)
  assert.equal((await f.state()).usage, 1)
  assert.equal((await f.state()).queueTotal, 1)
  const other = await setup(t)
  assert.notEqual((await other.action('job', inputs)).id, ids[0].id)
  assert.equal((await other.state()).usage, 1)
})

test('#48 · reservas independentes, queda de um nó, renovação e reentrega fora de ordem', async (t) => {
  const f = await setup(t)
  const req = { ...batch(), requestId }
  const { id } = await f.action('job', req)
  const jobs = await Promise.all(Array.from({ length: 4 }, () => f.claim()))
  assert.deepEqual(jobs.map((j) => j.mask).sort(), [0, 1, 2, 3])
  assert.equal(new Set(jobs.map((j) => j.lease)).size, 4)
  assert.equal((await f.run('claim', capabilities)).idle, true)
  const [lost, live, ...rest] = jobs
  await expire(f, lost)
  await f.run('extend', ticket(live))
  await f.run('extend', ticket(lost), 409)
  const retry = await f.claim()
  assert.equal(retry.mask, lost.mask)
  assert.notEqual(retry.lease, lost.lease)
  await f.run('complete', result(lost), 409)
  for (const j of [live, ...rest].reverse()) {
    const message = result(j, (m) => m === 3)
    assert.equal((await f.run('complete', message)).status, 'running')
    assert.ok((await f.run('complete', message)).duplicate)
    assert.equal((await f.state()).historyTotal, 0)
  }
  const snapshot = await f.state()
  assert.equal(snapshot.jobs[0].progress.completed, 3)
  assert.equal(snapshot.jobs[0].progress.total, 4)
  assert.doesNotMatch(JSON.stringify(snapshot.jobs), /partition|receipt|lease|contractId/i)
  const last = result(retry, (m) => m === 3)
  const both = await Promise.all([f.run('complete', last), f.run('complete', last)])
  assert.equal(both.filter((x) => x.duplicate).length, 1)
  assert.ok(both.every((x) => x.status === 'failed'))
  assert.ok(
    (
      await f.run(
        'complete',
        result(live, (m) => m === 3),
      )
    ).duplicate,
  )
  assert.equal((await f.action('job', req)).id, id)
  const state = await f.state()
  assert.equal(state.usage, 1)
  assert.equal(state.historyTotal, 1)
  assert.equal(state.openTotal, 1)
  assert.equal(state.queueTotal, 0)
  assert.deepEqual(state.runs[0].summary.minimal, ['A+B'])
  const saved = await f.read(state.runs[0].id)
  assert.deepEqual(
    saved.report.rows.map((r) => r.mask),
    [0, 1, 2, 3],
  )
  assert.equal(await f.api.store.tx((db) => db.get('fragments', f.p.id, id)), null)
})

test('#48 · a reserva vincula projeto, estado, revisão, parâmetros, pais, contrato v2 e ambiente', async (t) => {
  const f = await setup(t, undefined, { ...rule, contract: { version: 2, type: 'integer' } })
  const other = await setup(t)
  await f.action('job', batch())
  const j = await f.claim(),
    next = await f.claim()
  await other.run('complete', result(j), 409)
  await other.run('extend', ticket(j), 409)
  await f.run('extend', { ...ticket(j), mask: next.mask }, 409)
  await f.run('complete', { ...result(j), revision: '0'.repeat(64) }, 409)
  await f.run('complete', { ...result(j), mask: next.mask }, 409)
  await f.run('complete', { id: j.id, lease: j.lease, reports: result(j).reports }, 409)
  const wrong = await f.run('claim', { ...capabilities, executor: { ...executor, runtime: 'c'.repeat(64) } })
  assert.equal(wrong.incompatible, true)
  assert.equal((await f.run('claim', { protocol: 1 })).incompatible, true)
  for (const patch of [
    { ruleId: 'e'.repeat(24) },
    { contractId: '0'.repeat(64) },
    { expected: 42 },
    { adapter: 'c'.repeat(64) },
    { repeat: 2 },
    { ruleRevision: 'd'.repeat(64) },
    { contract: { version: 2, type: 'boolean' } },
    { commits: [sha(4), sha(1), sha(2)] },
  ]) {
    const b = result(j)
    Object.assign(b.reports[0], patch)
    await f.run('complete', b, 409)
  }
  for (const rows of [
    [{ mask: next.mask, value: 1200 }],
    [],
    [{ mask: j.mask, value: null, error: 'not_selected' }],
  ]) {
    const b = result(j)
    b.reports[0].rows = rows
    await f.run('complete', b, 422)
  }
  await f.run('complete', result(j))
  const changed = result(next)
  changed.reports[0].parents[0] = sha(8)
  await f.run('complete', changed, 409)
  await f.run('complete', result(next))
  for (let i = 0; i < 2; i++) await f.run('complete', result(await f.claim()))
  const state = await f.state()
  assert.equal(state.historyTotal, 1)
  assert.equal(state.runs[0].summary.status, 'passed')
})

test('#48 · cancelar invalida todas as reservas e remove fragmentos sem liberar a prova', async (t) => {
  const f = await setup(t)
  const { id } = await f.action('job', batch())
  const a = await f.claim(),
    b = await f.claim()
  await f.run('complete', result(a))
  await f.action('cancel', { jobId: id })
  await f.run('complete', result(b), 409)
  await f.run('extend', ticket(b), 409)
  assert.equal((await f.run('claim', capabilities)).idle, true)
  assert.equal((await f.state()).historyTotal, 0)
  assert.equal((await f.state()).usage, 1)
  assert.equal(await f.api.store.tx((db) => db.get('fragments', f.p.id, id)), null)
  assert.equal((await f.stored(id)).partition, undefined)
})

test('#48 · três expirações do mesmo estado encerram o lote e preservam a fila seguinte', async (t) => {
  const f = await setup(t)
  const { id } = await f.action('job', batch(3))
  for (let attempt = 0; attempt < 3; attempt++) {
    const j = await f.claim()
    assert.equal(j.mask, 0)
    await expire(f, j)
  }
  const second = await f.action('job', batch(1))
  assert.equal((await f.claim()).id, second.id)
  assert.equal((await f.stored(id)).status, 'error')
  assert.equal((await f.state()).historyTotal, 0)
  assert.equal((await f.state()).usage, 2)
})

test('#48 · a segunda rodada só mede vizinhos na regra que falhou e respeita o orçamento', async (t) => {
  const f = await setup(t)
  await f.add({ ...rule, name: 'Outra regra' })
  const { coverage } = await f.action('job', {
    ...batch(5),
    coverage: { mode: 'pairs', seed: 19, limit: 18 },
  })
  const fail = (mask, r) => r.id === f.ruleId && mask === 3
  const main = []
  for (let i = 0; i < coverage.initial.length; i++) main.push(await f.claim())
  for (const j of main.slice(1).reverse()) await f.run('complete', result(j, fail))
  assert.ok((await f.run('claim', capabilities)).idle)
  await f.run('complete', result(main[0], fail))
  const bonus = await f.claim()
  assert.ok([7, 11, 19].includes(bonus.mask))
  assert.deepEqual(
    bonus.rules.map((r) => r.id),
    [f.ruleId],
  )
  assert.equal((await f.run('complete', result(bonus))).status, 'failed')
  const state = await f.state()
  assert.equal(state.usage, 1)
  assert.deepEqual(state.runs.map((r) => r.coverage.measured.length).sort(), [17, 18])
  assert.ok(state.runs.every((r) => r.coverage.requiresRerun))
  assert.equal(state.jobs[0].progress.completed, 18)
  assert.equal(state.historyTotal, 2)
})

test('#48 · um push cancela a geração em andamento e o Check só recebe o lote novo', async (t) => {
  const f = await fixture(t)
  await f.pull()
  await f.drain()
  const j = await f.runner('claim', capabilities),
    other = await f.runner('claim', capabilities)
  assert.equal(j.mask, 0)
  await f.runner('complete', result(j))
  await f.drain()
  assert.equal(f.checks.filter((c) => c.conclusion === 'success').length, 0)
  f.move()
  await f.push()
  await f.drain()
  await f.runner('complete', result(other), 409)
  assert.equal(await f.api.store.tx((db) => db.get('fragments', f.p.id, j.id)), null)
  for (let i = 0; i < 4; i++) {
    const next = await f.runner('claim', capabilities)
    assert.notEqual(next.revision, j.revision)
    await f.runner('complete', result(next))
  }
  await f.drain()
  assert.equal(f.checks.filter((c) => c.conclusion === 'success').length, 1)
  assert.equal((await f.state()).historyTotal, 1)
})

test(
  '#48 · PostgreSQL com dois processos disputa estados e consolida exatamente uma vez',
  pgOnly,
  async (t) => {
    const db = await isolatedPostgres(t)
    const [a, b] = await Promise.all([db.connect(), db.connect()])
    const f = await setup(t, a)
    await f.action('job', batch(3))
    const call = (store, op, body) => store.tx((tx) => runner(tx, f.key, op, body))
    const claims = await Promise.all(
      Array.from({ length: 8 }, (_, i) => call(i % 2 ? a : b, 'claim', capabilities)),
    )
    assert.deepEqual(claims.map((j) => j.mask).sort(), [0, 1, 2, 3, 4, 5, 6, 7])
    await expire(f, claims[0])
    const retried = await call(b, 'claim', capabilities)
    assert.equal(retried.mask, claims[0].mask)
    await Promise.all(
      claims
        .slice(1)
        .reverse()
        .map((j, i) => call(i % 2 ? a : b, 'complete', result(j))),
    )
    const replies = await Promise.all([a, b].map((s) => call(s, 'complete', result(retried))))
    assert.equal(replies.filter((r) => r.duplicate).length, 1)
    assert.equal((await f.state()).historyTotal, 1)
    assert.equal((await f.state()).usage, 1)
  },
)

test('#48 · o painel mostra progresso por estado e transmite uma chave ao agendar', async (t) => {
  const f = await setup(t)
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  const original = w.fetch
  let body
  w.fetch = (path, opts) => {
    if (path === '/api/job') body = JSON.parse(opts.body)
    return original(path, opts)
  }
  q('[data-act=schedule]').click()
  const form = q('form[data-action=job]')
  form.elements.base.value = sha(0)
  form.elements.heads.value = sha(1)
  form.elements.heads.dispatchEvent(new w.Event('input', { bubbles: true }))
  await until(() => !form.querySelector('[type=submit]').disabled)
  form.requestSubmit()
  await until(() => !form.closest('dialog')?.open)
  assert.match(body.requestId, /^[a-zA-Z0-9_-]{16,80}$/)
  const j = await f.claim()
  await f.run('complete', result(j))
  const page = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  assert.match(page.q('#jobs').textContent, /1 de 2 estados concluídos/)
})

test('#48 · um executor e dois processos em paralelo entregam a mesma matriz Git', async (t) => {
  const { request, env, dir } = source(t)
  const f = await setup(t)
  const execute = async (extra) => {
    const code = await promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
      env: { ...process.env, ...env, CP_KEY: f.key, CP_URL: f.root, ...extra },
      timeout: 60000,
    }).then(
      () => 0,
      (e) => e.code,
    )
    assert.ok([0, 1].includes(code), 'O executor falhou antes da entrega')
  }
  await f.action('job', request)
  await execute({})
  const baseline = await f.read((await f.state()).runs[0].id)
  const { id } = await f.action('job', request)
  const distributed = { CP_DISTRIBUTE: '1', CP_ARTIFACT_DIR: join(dir, 'cache') }
  await Promise.all([execute(distributed), execute(distributed)])
  const state = await f.state()
  assert.equal(state.historyTotal, 2)
  assert.equal(state.usage, 2)
  const job = state.jobs.find((j) => j.id === id)
  assert.equal(job.progress?.completed, 8)
  const actual = await f.read(job.runs[0])
  assert.deepEqual(actual.report, baseline.report)
  assert.deepEqual(actual.scope, baseline.scope)
  assert.deepEqual(actual.coverage, baseline.coverage)
  assert.deepEqual(actual.summary.minimal, ['A+B+C'])
})

test('#48 · artefato limpo reutiliza a preparação Git e mede novamente, inclusive após expiração', async (t) => {
  const { request, env, dir } = source(t, 2)
  const marker = join(dir, 'calls')
  const script = join(dir, 'adapter.mjs')
  writeFileSync(
    script,
    "import {appendFileSync,existsSync,writeFileSync} from 'node:fs'\n" +
      'appendFileSync(' +
      JSON.stringify(marker) +
      ",'x')\n" +
      "console.log(existsSync('leftover') ? 999 : 1200)\nwriteFileSync('leftover','temporary')\n",
  )
  const job = { ...request, project: '1'.repeat(24), rules: [rule] }
  const settings = {
    ...env,
    CP_ADAPTER: script,
    CP_ARTIFACT_DIR: join(dir, 'cache'),
    CP_ARTIFACT_TTL_SECONDS: '30',
  }
  const measure = (subject = job, options = settings) => {
    const timing = { probeMs: 0 }
    const [report] = measureJob(subject, options, timing)
    return { report, timing }
  }
  const first = measure()
  assert.ok(first.timing.cacheMisses > 0)
  const warm = measure()
  assert.equal(warm.timing.cacheHits, first.timing.cacheMisses)
  assert.deepEqual(first.report, warm.report)
  assert.equal(readFileSync(marker, 'utf8').length, 8)
  assert.ok(warm.report.rows.every((row) => row.value === 1200))
  const other = measure({ ...job, project: '2'.repeat(24) })
  assert.equal(other.timing.cacheHits, 0)
  assert.equal(measure(job, { ...settings, CP_REPEAT: '2' }).timing.cacheHits, 0)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31000 })
  const expired = measure()
  assert.equal(expired.timing.cacheHits, 0)
  assert.deepEqual(expired.report, first.report)
  assert.equal(measure().timing.cacheHits, warm.timing.cacheHits)
})

test('#48 · a identidade do artefato inclui fonte ordenada, projeto, imagem, ferramenta e opções', async () => {
  const { artifactKey } = await import('../lib/artifacts.mjs')
  const base = {
    project: 'x',
    source: [sha(0), sha(1), sha(2)],
    image: 'node:24',
    tool: 'git/2',
    options: { repeat: 1, adapter: 'a' },
  }
  const key = artifactKey(base)
  assert.equal(key, artifactKey({ ...base, options: { adapter: 'a', repeat: 1 } }))
  for (const change of [
    { source: base.source.toReversed() },
    { project: 'y' },
    { image: 'node:22' },
    { tool: 'git/3' },
    { options: { repeat: 2, adapter: 'a' } },
  ]) {
    assert.notEqual(key, artifactKey({ ...base, ...change }))
  }
})

test('#48 · cache limitado, imutável e isolado descarta itens vencidos, enormes ou corrompidos', async (t) => {
  const { openArtifacts } = await import('../lib/artifacts.mjs')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const directory = temp(t)
  const open = (project = 'x') => openArtifacts({ directory, project, maxBytes: 10, ttlSeconds: 10 })
  const k = '1'.repeat(64),
    k2 = '2'.repeat(64),
    k3 = '3'.repeat(64)
  const entry = (s) => ({ tip: sha(7), pack: Buffer.from(s) })
  const cache = open()
  const peer = open('y')
  cache.put(k, entry('1234'))
  assert.equal(peer.get(k), null)
  peer.put(k, entry('abcd'))
  cache.put(k, entry('0000'))
  assert.deepEqual(cache.get(k), entry('1234'))
  t.mock.timers.tick(1000)
  cache.put(k2, entry('56789'))
  t.mock.timers.tick(1000)
  cache.put(k3, entry('abc'))
  assert.equal(cache.get(k), null)
  assert.deepEqual(cache.get(k2), entry('56789'))
  cache.put(k, entry('01234567890'))
  assert.equal(cache.get(k), null)
  assert.deepEqual(peer.get(k), entry('abcd'))
  t.mock.timers.tick(9000)
  assert.equal(cache.get(k2), null)
  assert.deepEqual(cache.get(k3), entry('abc'))
  cache.close()
  peer.close()
  for (const file of readdirSync(directory).filter((name) => name.endsWith('.sqlite'))) {
    const db = new DatabaseSync(join(directory, file))
    db.prepare('UPDATE artifacts SET pack=? WHERE key=?').run(Buffer.from('xyz'), k3)
    db.close()
  }
  const reopened = open()
  assert.equal(reopened.get(k3), null)
  reopened.close()
})

test('#48 · a ordem da expansão independe do reuso de árvores entre regras', (t) => {
  const { repo, request } = source(t, 5)
  let mask
  const run = (failures) =>
    scanBatch({
      repo,
      base: request.base,
      branches: request.heads.map((h) => h.sha),
      coverage: { mode: 'pairs', seed: 19 },
      observeTree: (_, __, m) => {
        mask = m
      },
      rules: failures.map((failure) => ({
        rule: 'Regra ' + failure,
        unit: 'u',
        expected: 0,
        measure: () => (mask === failure ? '1' : '0'),
      })),
    })
  const [, shared] = run([3, 5])
  assert.deepEqual(shared, run([5, 3])[0])
  assert.deepEqual(shared.rows, run([5])[0].rows)
})

test('#48 · queda logo após a reserva e recuperação por um processo real', async (t) => {
  const { request, env, dir } = source(t, 2)
  const f = await setup(t)
  const settings = {
    ...env,
    CP_DISTRIBUTE: '1',
    CP_URL: f.root,
    CP_KEY: f.key,
    CP_ARTIFACT_DIR: join(dir, 'cache'),
  }
  const [single] = measureJob({ ...request, rules: [rule] }, env)
  const { id } = await f.action('job', request)
  const fetchOriginal = globalThis.fetch
  let lost
  const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const response = await fetchOriginal(url, init)
    if (String(url).endsWith('/api/runner/claim')) {
      lost = await response.json()
      throw Error('Nó desligado')
    }
    return response
  })
  await assert.rejects(work(settings, true), /Nó desligado/)
  mock.mock.restore()
  assert.equal(lost.mask, 0)
  const execute = () =>
    promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
      env: { ...process.env, ...settings },
      timeout: 45000,
    }).then(
      () => 0,
      (e) => e.code,
    )
  assert.equal(await execute(), 1)
  assert.equal((await f.stored(id)).progress.completed, 3)
  assert.equal((await f.state()).historyTotal, 0)
  await expire(f, lost)
  assert.equal(await execute(), 0)
  const state = await f.state(),
    saved = await f.read(state.runs[0].id)
  const { parents, adapter, ...report } = single
  assert.deepEqual(saved.report, report)
  assert.equal(state.usage, 1)
  assert.equal(state.historyTotal, 1)
  assert.equal(state.jobs[0].attempts, 2)
  assert.equal(saved.scope.adapter, adapter)
  assert.deepEqual(
    saved.scope.participants.map((x) => x.parent),
    parents,
  )
})

test('#48 · repetir uma mensagem de erro não esgota tentativas nem invalida a próxima reserva', async (t) => {
  const f = await setup(t)
  const { id } = await f.action('job', batch(1))
  const j = await f.claim()
  const error = { ...ticket(j), error: true }
  assert.equal((await f.run('complete', error)).status, 'running')
  const retry = await f.claim()
  assert.equal(retry.mask, j.mask)
  assert.ok((await f.run('complete', error)).duplicate)
  await f.run('complete', result(retry))
  const rest = await f.claim()
  assert.equal((await f.run('complete', result(rest))).status, 'passed')
  assert.equal((await f.stored(id)).attempts, 2)
  assert.equal((await f.state()).usage, 1)
})

test('#48 · o cache fica fora do clone e uma falha no armazenamento não muda a medição', (t) => {
  const { request, env, dir, repo } = source(t, 1)
  const job = { ...request, project: 'a'.repeat(24), rules: [rule] }
  assert.throws(() => measureJob(job, { ...env, CP_ARTIFACT_DIR: join(repo, 'cache') }), /fora do clone/)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  const baseline = measureJob(job, env)
  const blocked = join(dir, 'blocked')
  writeFileSync(blocked, 'indisponível')
  assert.deepEqual(measureJob(job, { ...env, CP_ARTIFACT_DIR: blocked }), baseline)
  assert.equal(readFileSync(blocked, 'utf8'), 'indisponível')
})

test('#47 · na execução distribuída o servidor reserva o trio de risco mesmo com entregas invertidas', async (t) => {
  const f = await fixture(t)
  for (let number = 3; number <= 5; number++) {
    const pr = structuredClone(f.prs[0])
    pr.number = number
    pr.head.sha = sha(number)
    f.prs.push(pr)
  }
  f.remote.files = {
    4: [{ filename: 'd.js', patch: '+let d=1' }],
    5: [{ filename: 'e.js', patch: '+let e=1' }],
  }
  await f.action('settings', { coverage: { mode: 'pairs', limit: 18, seed: 17 } })
  await f.pull()
  await f.drain()
  const first = []
  for (let i = 0; i < 17; i++) first.push(await f.runner('claim', capabilities))
  for (const j of first.reverse())
    await f.runner(
      'complete',
      result(j, (mask) => mask === 3),
    )
  const extra = await f.runner('claim', capabilities)
  assert.equal(extra.mask, 7)
  assert.equal((await f.runner('complete', result(extra))).status, 'failed')
  assert.deepEqual((await f.state()).runs[0].coverage.expanded, [7])
})
