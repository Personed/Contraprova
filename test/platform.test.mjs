import test from 'node:test'
import assert from 'node:assert/strict'
import { site, rule, sample, password } from './helpers.mjs'
import { openStore, pgOptions } from '../platform/store.mjs'
import { PGlite } from '@electric-sql/pglite'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRepo } from '../example/build.mjs'
import { candidateBlob, git } from '../lib/runner.mjs'
import { measureJob, work } from '../worker.mjs'
import { fixture as githubFixture } from './checks-fixture.mjs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { contractOf } from '../platform/evidence.mjs'
import { analyze } from '../lib/matrix.mjs'
import { charge } from '../platform/common.mjs'
test('Autenticação, isolamento, convite de uso único e revogação de sessões', async (t) => {
  const { owner, p, action, browser, state } = await site(t)
  const editor = browser()
  await editor.signup('editor')
  await editor.request('state?p=' + p.id, null, 404)
  const otherTeam = editor.workspace
  editor.workspace = owner.workspace
  await editor.request('state', null, 403)
  editor.workspace = otherTeam
  const { code } = await action('invite', { role: 'viewer' })
  await editor.request('join', { code })
  await editor.request('join', { code }, 410)
  editor.workspace = owner.workspace
  await editor.request('rule', { project: p.id, ...rule }, 403)
  const m = (await state()).members.find((x) => x.name === 'editor')
  await action('role', { uid: m.uid, role: 'editor' })
  await editor.request('rule', { project: p.id, ...rule })
  await editor.request('key', { project: p.id }, 403)
  await action('remove', { uid: m.uid })
  await editor.request('state', null, 403)
  const old = browser()
  old.cookie = owner.cookie
  await owner.request('password', { name: 'titular', password, next: 'novo-' + password })
  await old.request('state', null, 401)
  await old.request('login', { name: 'titular', password }, 401)
  await owner.request('project', { name: 'wrong' }, 403, { origin: 'https://unknown.invalid' })
  await owner.request('project', { name: 'wrong' }, 403, { 'x-counter': '' })
  await owner.request('logout', {})
  await owner.request('state', null, 401)
})
test('Proteção de caso, correção comprovada, custos por modelo e regra imutável', async (t) => {
  const { action, state, owner, p } = await site(t)
  const draft = await action('rule', rule)
  await action('decide', { ruleId: draft.id, status: 'approved' })
  const args = {
    ruleId: draft.id,
    report: sample(),
    agents: ['modelo A', 'modelo B', 'modelo B'],
    totalCents: 31,
    repairCents: 3,
  }
  const one = await action('import', args)
  assert.deepEqual(one.summary.minimal, ['A+B+C'])
  const dashboard = await state()
  assert.equal(
    dashboard.metrics.reduce((a, x) => a + x.spend, 0),
    31,
  )
  assert.equal(
    dashboard.metrics.reduce((a, x) => a + x.repair, 0),
    3,
  )
  assert.deepEqual(
    dashboard.metrics.map((x) => x.failures),
    [1, 1],
  )
  const issue = dashboard.analysis[0]
  await action('regression', { action: 'protect', issueId: issue.id })
  await action('regression', { action: 'resolve', issueId: issue.id, runId: one.id }, 409)
  const pass = await action('import', { ...args, report: sample(false) })
  const closed = await action('regression', { action: 'resolve', issueId: issue.id, runId: pass.id })
  assert.equal(closed.status, 'resolved')
  assert.equal((await owner.request('run?p=' + p.id + '&id=' + one.id)).report.expected, 1200)
  const revision = await action('rule', { ...rule, expected: 1500, supersedes: draft.id })
  await action('decide', { ruleId: revision.id, status: 'approved' })
  assert.equal((await state()).rules.find((r) => r.id === draft.id).status, 'archived')
  await action('import', { ...args, ruleId: revision.id }, 409)
  await action('import', { report: { ...sample(), rows: [] } }, 422)
  assert.equal((await state()).usage, 2)
})
test('Auditoria encontra remoção, skip, mocks e asserções mais fracas', async (t) => {
  const { action } = await site(t)
  const result = await action('audit', {
    diff: 'diff --git a/tests/a.ts b/tests/a.ts\n--- a/tests/a.ts\n+++ b/tests/a.ts\n@@ -8,3 +8,3 @@\n-expect(a).toEqual(2)\n-expect(b).toEqual(3)\n+it.skip("a")\n+expect(a).toBeDefined()\n+vi.mock("pagamento")',
  })
  assert.deepEqual(
    result.findings.map((x) => x.kind),
    ['skip', 'weaker', 'mock', 'removed'],
  )
  assert.equal(result.high, 2)
})
async function gitFixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'cp-work-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const repo = join(folder, 'repo')
  createRepo(repo)
  const sha = (branch) => git(repo, 'rev-parse', branch)
  const settings = {
    CP_MODE: process.env.CP_TEST_DOCKER === '1' ? 'docker' : 'local-trusted',
    CP_REPO: repo,
    CP_ADAPTER: fileURLToPath(new URL('../example/adapter.mjs', import.meta.url)),
    CP_REPEAT: '1',
  }
  if (settings.CP_MODE === 'docker') {
    const image = process.env.CP_DOCKER_IMAGE || 'node:24-alpine'
    const { stdout } = await promisify(execFile)('docker', ['image', 'inspect', '--format', '{{.Id}}', image])
    settings.CP_DOCKER_IMAGE = stdout.trim()
    assert.match(settings.CP_DOCKER_IMAGE, /^sha256:[a-f0-9]{64}$/)
    t.diagnostic('Adaptador Docker · ' + image + ' · ' + settings.CP_DOCKER_IMAGE)
  }
  return { sha, settings }
}

test('Execução local sob demanda em cópias Git, erro, revogação e aprovação', async (t) => {
  const { action, state, root, owner, p } = await site(t)
  const { sha, settings } = await gitFixture(t)
  const r = await action('rule', rule)
  await action('decide', { ruleId: r.id, status: 'approved' })
  const { key } = await action('key')
  const env = { ...settings, CP_URL: root, CP_KEY: key }
  let issueId
  for (const ledger of ['ledger', 'trace', 'ledger-fix']) {
    await action('job', {
      base: sha('main'),
      heads: (ledger === 'trace' ? [ledger] : ['stream', 'router', ledger]).map((x) => ({
        sha: sha(x),
        agent: x,
      })),
    })
    const result = await promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
      env: { ...process.env, ...env },
    }).then(
      (r) => ({ ...r, code: 0 }),
      (e) => e,
    )
    assert.equal(result.code, ledger === 'ledger' ? 1 : 0, result.stderr)
    assert.match(result.stdout, ledger === 'ledger' ? / failed/ : / passed/)
    const { analysis, runs, jobs, workerStatus } = await state()
    assert.equal(workerStatus.status, 'ready')
    const timing = jobs.find((j) => j.runs?.includes(runs[0].id)).timing
    for (const metric of ['gitMs', 'probeMs', 'selectMs', 'waitMs']) assert.ok(timing[metric] >= 0)
    if (ledger === 'ledger') {
      issueId = analysis[0].id
      assert.deepEqual(runs[0].summary.minimal, ['A+B+C'])
      await action('regression', { action: 'protect', issueId })
      // #2 · reimportar a falha real e uma cópia verde não substitui o executor.
      const { report } = await owner.request('run?p=' + p.id + '&id=' + runs[0].id)
      const red = await action('import', { ruleId: r.id, report })
      assert.equal((await state()).analysis[0].lastRun, red.id)
      const green = await action('import', {
        ruleId: r.id,
        report: { ...report, rows: report.rows.map(({ mask }) => ({ mask, value: rule.expected })) },
      })
      const denied = await action('regression', { action: 'resolve', issueId, runId: green.id }, 409)
      assert.match(denied.error, /source_insufficient/)
    } else {
      const trace = ledger === 'trace'
      assert.equal(runs[0].summary.count, trace ? 2 : 8)
      const result = await action(
        'regression',
        { action: 'resolve', issueId, runId: runs[0].id },
        trace ? 409 : 200,
      )
      if (trace) {
        assert.match(result.error, /coverage_missing/)
        assert.equal((await state()).analysis[0].status, 'open')
      } else assert.equal(result.status, 'resolved')
    }
  }
  const s = await state()
  assert.equal(s.runs.length, 5)
  assert.equal(s.analysis[0].resolution.source, 'worker')
  assert.deepEqual(
    s.runs.filter((row) => row.source === 'worker').map((row) => row.summary.status),
    ['passed', 'passed', 'failed'],
  )
  await action('key', { revoke: true })
  await assert.rejects(work(env, true), /401/)
})
test('Execução local · #3 · avanço da base sem webhook invalida o Check verde antes da publicação', async (t) => {
  const { sha, settings } = await gitFixture(t)
  const f = await githubFixture(t)
  f.move(sha('main'))
  f.prs[0].head.sha = sha('stream')
  f.prs[1].head.sha = sha('router')
  const complete = async (job) => {
    const reports = measureJob(job, { ...settings, CP_GITHUB_REPO: 'org/fixture', CP_AUTHORS: 'teste' })
    assert.equal(reports[0].rows.length, 4)
    assert.ok(reports[0].rows.every((r) => r.value === rule.expected))
    const result = await f.runner('complete', { id: job.id, lease: job.lease, reports })
    assert.equal(result.status, 'passed')
  }
  await complete(await f.start())
  f.move(sha('model'))
  await f.drain()
  assert.ok(f.checks.some((c) => c.id === 100 && c.conclusion === 'action_required'))
  assert.ok(!f.checks.some((c) => c.conclusion === 'success'))
  const fresh = await f.claim()
  assert.equal(fresh.base, sha('model'))
  await complete(fresh)
  await f.drain()
  assert.deepEqual(
    f.checks.filter((c) => c.conclusion === 'success').map((c) => c.id),
    [101],
  )
  assert.equal((await f.state()).usage, 2)
})
test('PostgreSQL embarcado executa esquema, transações, cota e rollback', async () => {
  const db = await openStore({}, new PGlite())
  try {
    await assert.rejects(
      db.tx(async (t) => {
        await t.put('user', '', 'abc', { name: 'xyz' })
        throw Error('rollback')
      }),
    )
    assert.equal(await db.tx((t) => t.count('user', '')), 0)
    const results = await Promise.allSettled(
      Array.from({ length: 31 }, () => db.tx((t) => charge(t, { id: 'w', plan: 'free' }))),
    )
    assert.equal(results.filter((v) => v.status === 'fulfilled').length, 30)
    assert.equal((await db.tx((t) => t.list('usage', 'w')))[0].count, 30)
  } finally {
    await db.close()
  }
  const config = pgOptions({
    DATABASE_URL: 'postgres://db.example/test?sslmode=disable',
    PG_CA: 'CA',
    PG_CLIENT_CERT: 'client',
    PG_CLIENT_KEY: 'key',
  })
  assert.deepEqual(config.ssl, { rejectUnauthorized: true, ca: 'CA', cert: 'client', key: 'key' })
  assert.doesNotMatch(config.connectionString, /sslmode/)
})

test('Execução local · #22 · duas regras preservam todas as medições nos dois modos', async (t) => {
  const { settings, sha } = await gitFixture(t)
  const env = { ...settings, CP_REPEAT: '2' }
  const job = {
    base: sha('main'),
    heads: [{ sha: sha('stream') }],
    rules: [rule, { ...rule, name: 'Segundo total', expected: 900, input: { total: 900 } }],
  }
  const start = performance.now()
  const standard = measureJob(job, env)
  const middle = performance.now()
  const batch = measureJob(job, { ...env, CP_REUSE_TREE: '1' })
  t.diagnostic(
    'Duas regras em ms · ' +
      JSON.stringify({ standard: Math.round(middle - start), batch: Math.round(performance.now() - middle) }),
  )
  assert.deepEqual(batch, standard)
  for (const r of batch) assert.ok(r.rows.every((x) => x.value === r.expected))
  if (settings.CP_MODE === 'docker') {
    const home = mkdtempSync(join(tmpdir(), 'cp-isolation-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const adapter = join(home, 'check.mjs')
    writeFileSync(
      adapter,
      `import {readFileSync,writeFileSync,existsSync} from 'node:fs'
      if (existsSync('/tmp/marker')) throw Error('resíduo')
      writeFileSync('/tmp/marker','local')
      let blocked=false
      try{writeFileSync('marker','local')}catch(e){blocked=e.code==='EROFS'||e.code==='EACCES'}
      if(!blocked) throw Error('árvore gravável')
      console.log(JSON.parse(readFileSync(0,'utf8')).total)`,
    )
    const isolated = measureJob(job, { ...env, CP_ADAPTER: adapter, CP_REUSE_TREE: '1' })
    for (const r of isolated) assert.ok(r.rows.every((x) => x.value === r.expected))
  }
})

test('Execução local · #43 · mesmo corpus nos quatro adaptadores de referência', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'counter-kit-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  if (process.env.CP_TEST_DOCKER === '1') {
    // Validar os arquivos que o operador recebe, fora do checkout e sem node_modules.
    const { distributions } = await import('../scripts/dist.mjs')
    const { worker } = distributions(home)
    const dest = join(home, 'worker')
    await promisify(execFile)('unzip', ['-q', worker.file, '-d', dest])
    const kit = await import(pathToFileURL(join(dest, 'adapters/kit.mjs')))
    t.diagnostic('Kit do ZIP do worker · ' + worker.revision)
    await kit.prepare()
    kit.build()
    kit.conformance()
    return
  }
  const kit = await import('../adapters/kit.mjs')
  const { version } = kit.reference.contract
  const { ruleRevision, input } = kit.reference
  const { execFileSync } = await import('node:child_process')
  for (const [, price, expected] of kit.corpus) {
    writeFileSync(join(home, 'unit-price.txt'), price + '\n')
    for (const repetition of [0, 1]) {
      const out = execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../adapters/adapter.mjs', import.meta.url))],
        {
          cwd: home,
          env: { COUNTER_REPETITION: String(repetition) },
          input: JSON.stringify({ version, ruleRevision, input }),
        },
      )
      const result =
        expected === 'invalid_output'
          ? { error: expected }
          : { value: expected === 'unstable' ? 1200 + repetition * 2 : expected }
      assert.deepEqual(JSON.parse(out), { version, ruleRevision, ...result })
    }
  }
})

test('#43 · seleção fixa, isolamento e compatibilidade com o executor anterior', async () => {
  const { runtimes, selectRuntime, isolation } = await import('../adapters/runtimes.mjs')
  assert.equal(selectRuntime({}).image, 'node:24-alpine')
  assert.equal(selectRuntime({ CP_DOCKER_IMAGE: 'local' }).image, 'local')
  assert.throws(() => selectRuntime({ CP_RUNTIME: '__proto__' }), /CP_RUNTIME/)
  assert.throws(() => selectRuntime({ CP_RUNTIME: 'node', CP_MODE: 'local-trusted' }), /Docker/)
  assert.throws(() => selectRuntime({ CP_RUNTIME: 'rust', CP_DOCKER_IMAGE: 'local' }), /CP_DOCKER_IMAGE/)
  for (const name of ['python', 'node', 'rust', 'go']) {
    const runtime = selectRuntime({ CP_RUNTIME: name })
    assert.equal(runtime, runtimes[name])
    assert.match(runtime.image, /:\d+\.\d+\.\d+-.*@sha256:[0-9a-f]{64}$/)
  }
  assert.equal(isolation[isolation.indexOf('--network') + 1], 'none')
  for (const flag of ['--pull=never', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges'])
    assert.ok(isolation.includes(flag))
})

test('Execução local · #40 · lote misto mantém inteiro legado e booleano v2 isolados', async (t) => {
  const { settings, sha } = await gitFixture(t)
  const home = mkdtempSync(join(tmpdir(), 'counter-mixed-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const adapter = join(home, 'adapter.mjs')
  writeFileSync(
    adapter,
    `import { readFileSync } from 'node:fs'
    const data = JSON.parse(readFileSync(0, 'utf8'))
    if (data.version === 2) {
      const { version, ruleRevision, input } = data
      console.log(JSON.stringify({ version, ruleRevision, value: input.total === 1200 }))
    } else console.log(data.total)`,
  )
  const flag = { ...rule, expected: true, contract: { version: 2, type: 'boolean' } }
  flag.ruleRevision = contractOf(flag)
  const job = { base: sha('main'), heads: [{ sha: sha('stream') }], rules: [rule, flag] }
  const [legacy, typed] = measureJob(job, { ...settings, CP_ADAPTER: adapter, CP_REUSE_TREE: '1' })
  assert.equal(legacy.format, 'counter/1')
  assert.ok(legacy.rows.every((row) => row.value === 1200))
  assert.equal(typed.format, 'counter/2')
  assert.equal(typed.ruleRevision, flag.ruleRevision)
  assert.ok(typed.rows.every((row) => row.value === true))
  flag.input = { total: 1 }
  assert.throws(() => measureJob(job, settings), /Revisão da regra incompatível/)
})

test('Execução local · #41 · executor envia apenas a sequência normalizada para a API', async (t) => {
  const { settings, sha } = await gitFixture(t)
  const { root, owner, p, state, action } = await site(t)
  const home = mkdtempSync(join(tmpdir(), 'counter-events-mixed-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const adapter = join(home, 'adapter.mjs')
  writeFileSync(
    adapter,
    `import {readFileSync} from 'node:fs'
    const {version,ruleRevision,input,...other}=JSON.parse(readFileSync(0))
    if(Object.keys(other).length)process.exit(1)
    const id='PRIVATE-value'
    const value={complete:true,events:[{name:'sent',id,at:9000,data:'PRIVATE-body'},
      {name:'ack',id,at:9000+input.delay}]}
    console.log(JSON.stringify({version,ruleRevision,value}))`,
  )
  const draft = await action('rule', {
    name: 'Entrega',
    unit: 'ms',
    input: { delay: 5 },
    contract: { version: 2, type: 'events' },
    expected: {
      clock: 'relative-ms',
      ids: 'alias',
      order: 'partial',
      steps: [
        { name: 'sent', id: 'msg' },
        { name: 'ack', id: 'msg', after: [{ event: 'sent', withinMs: 5 }] },
      ],
    },
  })
  await action('decide', { ruleId: draft.id, status: 'approved' })
  const { key } = await action('key')
  await action('job', { base: sha('main'), heads: [{ sha: sha('stream') }] })
  await work({ ...settings, CP_URL: root, CP_KEY: key, CP_ADAPTER: adapter, CP_REPEAT: '2' }, true)
  const { runs, jobs } = await state()
  assert.equal(jobs[0].status, 'passed')
  const saved = await owner.request('run?p=' + p.id + '&id=' + runs[0].id)
  assert.equal(saved.report.ruleRevision, draft.ruleRevision)
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE/)
  assert.deepEqual(
    saved.report.rows[1].value.events.map((e) => e.at),
    [0, 5],
  )

  const late = { ...draft, input: { delay: 6 } }
  late.ruleRevision = contractOf(late)
  const [report] = measureJob(
    { base: sha('main'), heads: [{ sha: sha('stream') }], rules: [late] },
    { ...settings, CP_ADAPTER: adapter },
  )
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/)
  const result = analyze(report)
  assert.equal(result.status, 'failed-base')
  assert.equal(result.deviations[0].reason, 'deadline')
  assert.deepEqual(result.deviations[0].positions, [1, 2])
})

test('Execução local · #42 · um lote injeta atraso e deslocamento e remove pixels privados no executor', async (t) => {
  const { performanceRule, visualRule, shifted } = await import('./profile-fixtures.mjs')
  const { settings, sha } = await gitFixture(t)
  const { root, owner, p, state, action } = await site(t)
  const home = mkdtempSync(join(tmpdir(), 'counter-profile-job-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const adapter = join(home, 'adapter.mjs')
  writeFileSync(
    adapter,
    `import {readFileSync} from 'node:fs'
    const {version,ruleRevision,input,...other}=JSON.parse(readFileSync(0))
    if(Object.keys(other).length)process.exit(1)
    const regression=readFileSync('stream.mjs','utf8').includes('partial')
    const value=input.kind==='latency'
      ? {environment:${JSON.stringify(performanceRule.expected.environment)},runs:[[99,...Array(5).fill(regression?14:9)]]}
      : {environment:${JSON.stringify(visualRule.expected.environment)},pixels:regression?'${shifted}':'fff000000fff000abc',durationsMs:[5]}
    console.log(JSON.stringify({version,ruleRevision,value}))`,
  )
  for (const rule of [performanceRule, visualRule]) {
    const draft = await action('rule', rule)
    await action('decide', { ruleId: draft.id, status: 'approved' })
  }
  const { key } = await action('key')
  await action('job', { base: sha('main'), heads: [{ sha: sha('stream') }] })
  // O modo --once deve sinalizar as duas regressões sem encerrar o processo da suíte.
  await assert.rejects(
    promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
      env: { ...process.env, ...settings, CP_URL: root, CP_KEY: key, CP_ADAPTER: adapter, CP_REPEAT: '2' },
    }),
    (error) => error.code === 1 && / failed/.test(error.stdout),
  )
  const { runs } = await state()
  assert.equal(runs.length, 2)
  for (const run of runs) {
    const { report } = await owner.request('run?p=' + p.id + '&id=' + run.id)
    assert.equal(report.repeat, 2)
    assert.doesNotMatch(JSON.stringify(report.rows), /abc/)
    const result = analyze(report)
    assert.equal(result.comparison, 'regression')
    assert.deepEqual(result.minimal, [1])
    assert.equal(result.metrics[1].value, report.contract.type === 'visual' ? 4 : 14)
  }
})

test('Execução local · #48 · o pacote do executor reaproveita objetos Git sem pular estados', async (t) => {
  const { settings, sha } = await gitFixture(t)
  const home = mkdtempSync(join(tmpdir(), 'counter-48-package-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let cwd = process.cwd()
  if (settings.CP_MODE === 'docker') {
    const { distributions } = await import('../scripts/dist.mjs')
    const { worker } = distributions(home)
    cwd = join(home, 'worker')
    await promisify(execFile)('unzip', ['-q', worker.file, '-d', cwd])
  }
  const f = await site(t)
  const { id: ruleId } = await f.action('rule', rule)
  await f.action('decide', { ruleId, status: 'approved' })
  const { key } = await f.action('key')
  const env = {
    ...process.env,
    ...settings,
    CP_URL: f.root,
    CP_KEY: key,
    CP_DISTRIBUTE: '1',
    CP_ARTIFACT_DIR: join(home, 'cache'),
    CP_REUSE_TREE: '1',
  }
  for (const hits of [0, 1]) {
    const { id } = await f.action('job', { base: sha('main'), heads: [{ sha: sha('stream') }] })
    await promisify(execFile)(process.execPath, ['worker.mjs', '--once'], { cwd, env, timeout: 60000 })
    const state = await f.state(),
      j = state.jobs.find((job) => job.id === id)
    assert.equal(j.status, 'passed')
    assert.equal(j.progress?.completed, 2)
    assert.equal(j.timing.cacheHits, hits)
    const row = await f.owner.request('run?p=' + f.p.id + '&id=' + j.runs[0])
    assert.deepEqual(row.report.rows, [
      { mask: 0, value: 1200 },
      { mask: 1, value: 1200 },
    ])
  }
  assert.equal((await f.state()).usage, 2)
})

if (process.env.CP_TEST_DOCKER === '1')
  test('Execução local · #54 · ZIP do worker reproduz o incidente e remove o PostgreSQL até no timeout', async (t) => {
    const { execFileSync } = await import('node:child_process')
    const { distributions } = await import('../scripts/dist.mjs')
    const home = mkdtempSync(join(tmpdir(), 'counter-replay-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const { worker } = distributions(home)
    execFileSync('unzip', ['-q', worker.file, '-d', home])
    const f = await site(t)
    const channel = await f.action('incident-source', { source: 'datadog', action: 'create' })
    const event = await fetch(f.root + channel.path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + channel.key, 'content-type': 'application/json' },
      body: JSON.stringify({ id: '10054', transition: 'Triggered', timestamp: String(Date.now()) }),
    })
    assert.equal(event.status, 200)
    const [incident] = (await f.owner.request('incidents?p=' + f.p.id)).items
    const { key } = await f.action('key')
    const env = {
      ...process.env,
      CP_MODE: 'docker',
      CP_REPLAY: '1',
      CP_KEY: key,
      CP_URL: f.root,
      CP_REPO: home,
      CP_ADAPTER: join(home, 'example/adapter.mjs'),
    }
    const docker = (args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
    const { runEphemeral, replayImage } = await import(pathToFileURL(join(home, 'lib/replay-postgres.mjs')))
    const image = replayImage()
    const containers = () => docker(['ps', '-aq', '--filter', 'name=counter-replay-'])
    const initial = containers()
    assert.throws(
      () => runEphemeral('SELECT pg_sleep(30);', image, { timeoutMs: 4000 }),
      (e) => e.code === 'timeout',
    )
    assert.equal(containers(), initial)
    for (const column of ['c3', 'c2']) {
      const plan = {
        format: 'counter/replay/1',
        kind: 'synthetic',
        tables: [{ table: 't1', columns: ['c1'], rows: [[1]] }],
        migrations: [
          {
            up: [{ op: 'add', table: 't1', column, value: 'clock' }],
            down: [{ op: 'drop', table: 't1', column }],
          },
        ],
        probe: { table: 't1', column: 'c2', expected: ['clock'] },
      }
      const source = await f.action('replay-source', {
        action: 'authorize',
        confirmed: true,
        incident: incident.id,
        plan,
      })
      const job = await f.action('replay', {
        sourceId: source.id,
        revision: source.revision,
        requestId: 'zip-replay-' + column,
      })
      const run = promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
        cwd: home,
        env,
        timeout: 80000,
      })
      if (column === 'c3') await assert.rejects(run, (e) => e.code === 1)
      else await run
      const result = (await f.state()).jobs.find((j) => j.id === job.id)
      assert.equal(result.status, column === 'c3' ? 'failed' : 'passed')
      assert.equal(result.replayResult.probe, column === 'c3' ? 'missing_column' : 'match')
      assert.equal(result.replayResult.repetitions, 2)
      assert.equal(containers(), initial)
    }
  })

if (process.env.CP_TEST_DOCKER === '1')
  test('Execução local · #55 · o ZIP do executor reproduz corrida e webhook tardio, reduz e confirma a correção', async (t) => {
    const { race, late } = await import('./delivery-fixtures.mjs')
    const { distributions } = await import('../scripts/dist.mjs')
    const home = mkdtempSync(join(tmpdir(), 'counter-deliveries-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const { worker } = distributions(home)
    await promisify(execFile)('unzip', ['-q', worker.file, '-d', home])
    const f = await site(t)
    const channel = await f.action('incident-source', { action: 'create', source: 'datadog' })
    const response = await fetch(f.root + channel.path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + channel.key },
      body: JSON.stringify({ id: '55', transition: 'Triggered', timestamp: String(Date.now()) }),
    })
    assert.equal(response.status, 200)
    const [incident] = (await f.owner.request('incidents?p=' + f.p.id)).items
    const { key } = await f.action('key')
    const env = {
      ...process.env,
      CP_MODE: 'docker',
      CP_REPLAY: '1',
      CP_KEY: key,
      CP_URL: f.root,
      CP_REPO: home,
      CP_ADAPTER: join(home, 'example/adapter.mjs'),
    }
    for (const [example, reason] of [
      [race, 'duplicate_write'],
      [late, 'stale_webhook'],
    ]) {
      for (const repaired of [false, true]) {
        const plan = example(repaired)
        const source = await f.action('replay-source', {
          action: 'authorize',
          confirmed: true,
          incident: incident.id,
          plan,
        })
        const job = await f.action('replay', {
          sourceId: source.id,
          revision: source.revision,
          requestId: 'zip-55-' + source.id,
        })
        const run = promisify(execFile)(process.execPath, ['worker.mjs', '--once'], {
          cwd: home,
          env,
          timeout: 80000,
        })
        if (repaired) await run
        else await assert.rejects(run, (e) => e.code === 1)
        const row = (await f.state()).jobs.find((j) => j.id === job.id)
        assert.equal(row.status, repaired ? 'passed' : 'failed')
        const replay = row.replayResult
        assert.equal(replay.repetitions, 2)
        if (!repaired) {
          assert.equal(replay.firstDivergence.reason, reason)
          assert.equal(replay.reduction.firstDivergence.reason, reason)
          assert.ok(replay.reduction.sequence.length < replay.sequence.length)
        } else {
          assert.equal(replay.firstDivergence, null)
          assert.ok(replay.sequence.some((e) => e.effect === 'ignored'))
        }
      }
    }
  })

if (process.env.CP_TEST_DOCKER === '1')
  test('Execução local · #56 · o ZIP reduz a migração, mede a correção no Git e detecta a reincidência', async (t) => {
    const { noisyMigration } = await import('./migration-fixtures.mjs')
    const { distributions } = await import('../scripts/dist.mjs')
    const home = mkdtempSync(join(tmpdir(), 'counter-56-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const { worker } = distributions(home)
    await promisify(execFile)('unzip', ['-q', worker.file, '-d', home])
    const { sha, settings } = await gitFixture(t)
    const repo = settings.CP_REPO
    const revision = (value) => {
      writeFileSync(join(repo, 'migrate.mjs'), 'export const migrate = (current) => ' + value)
      git(repo, 'add', 'migrate.mjs')
      git(repo, 'commit', '-qm', 'Atualizar migração')
      return sha('HEAD')
    }
    const base = revision('current'),
      broken = revision('0'),
      fixed = revision('current'),
      again = revision('0')
    const adapter = join(home, 'adapter.mjs')
    writeFileSync(
      adapter,
      `import { readFileSync } from 'node:fs'
      const { format, steps, probe } = JSON.parse(readFileSync(0, 'utf8'))
      const { migrate } = await import(process.cwd() + '/migrate.mjs')
      if (format !== 'counter/incident-case/1' || steps.length !== 2 || steps[0].length !== 2) process.exit(1)
      const clock = 17, row = {}
      for (const [op, , column] of steps[0]) {
        if (op === 'add') row[column] = clock
        if (op === 'set') row[column] = migrate(row[column])
      }
      console.log(Number(row[probe.column] !== clock))`,
    )
    const f = await site(t)
    const channel = await f.action('incident-source', { action: 'create', source: 'datadog' })
    const response = await fetch(f.root + channel.path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + channel.key },
      body: JSON.stringify({ id: '56', transition: 'Triggered', timestamp: String(Date.now()) }),
    })
    assert.equal(response.status, 200)
    const [incident] = (await f.owner.request('incidents?p=' + f.p.id)).items
    const { key } = await f.action('key')
    const env = {
      ...process.env,
      ...settings,
      CP_REPLAY: '1',
      CP_REPEAT: '2',
      CP_KEY: key,
      CP_URL: f.root,
      CP_ADAPTER: adapter,
    }
    const run = () =>
      promisify(execFile)(process.execPath, ['worker.mjs', '--once'], { cwd: home, env, timeout: 120000 })
    const source = await f.action('replay-source', {
      action: 'authorize',
      confirmed: true,
      incident: incident.id,
      plan: noisyMigration(),
    })
    const job = await f.action('replay', {
      sourceId: source.id,
      revision: source.revision,
      requestId: 'zip-56-' + source.id,
    })
    await assert.rejects(run(), (e) => e.code === 1)
    const draft = await f.action('incident-rule', { jobId: job.id, revision: source.revision, broken })
    assert.equal(draft.incident.confirmedSteps, 3)
    const rule = await f.action('decide', { ruleId: draft.id, status: 'approved' })
    const schedule = (base, sha) => f.action('job', { ruleId: rule.id, base, heads: [{ sha }] })
    await schedule(base, broken)
    await assert.rejects(run(), (e) => e.code === 1)
    const [issue] = (await f.state()).analysis
    assert.equal(issue.incident.broken, broken)
    const fix = await schedule(base, fixed)
    await run()
    const proof = (await f.state()).runs.find((r) => r.job === fix.id)
    const closed = await f.action('regression', {
      action: 'resolve',
      issueId: issue.id,
      lastRun: issue.lastRun,
      runId: proof.id,
    })
    assert.equal(closed.resolution.incident.fixed, fixed)
    await schedule(fixed, again)
    await assert.rejects(run(), (e) => e.code === 1)
    assert.ok((await f.state()).analysis.some((i) => i.reopenedFrom === issue.id && i.incident.broken === again))
    assert.equal(git(repo, 'status', '--porcelain'), '')
  })

test('Execução local · #58 · o executor fixa o adaptador e as repetições da transferência', async (t) => {
  const { settings, sha } = await gitFixture(t)
  const job = { base: sha('main'), heads: [{ sha: sha('stream') }], rules: [rule] }
  const [original] = measureJob(job, settings)
  job.handoff = { adapter: original.adapter, repeat: 2 }
  const [result] = measureJob(job, settings)
  assert.equal(result.repeat, 2)
  assert.deepEqual(result.rows, original.rows)
  assert.equal(result.adapter, original.adapter)
  job.handoff.adapter = 'f'.repeat(64)
  assert.throws(() => measureJob(job, settings), /adaptador.*transferência/i)
})

test('Execução local · #60 · verificador exige Docker, adaptador externo e commit filho com diff único', async (t) => {
  const worker = await import('../worker.mjs')
  assert.equal(typeof worker.verificationProfile, 'function')
  assert.equal(typeof worker.measureVerification, 'function')
  const { settings } = await gitFixture(t)
  const { mkdirSync, readFileSync } = await import('node:fs')
  const { hash } = await import('../platform/common.mjs')
  assert.throws(() => worker.verificationProfile({ ...settings, CP_MODE: 'local-trusted' }), /Docker/)
  const home = mkdtempSync(join(tmpdir(), 'counter-verify-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  mkdirSync(repo)
  const run = (...args) => git(repo, ...args)
  run('init', '-q', '-b', 'main')
  const save = (path, text) => {
    writeFileSync(join(repo, path), text)
    run('add', '--', path)
    run('commit', '-qm', 'fixture')
    return run('rev-parse', 'HEAD')
  }
  const base = save('total.js', '1200')
  const broken = save('total.js', '2500')
  const commit = save('total.js', '1200')
  const original = join(home, 'adapter.mjs')
  writeFileSync(original, "import {readFileSync} from 'node:fs';console.log(readFileSync('total.js','utf8'))")
  const env = {
    ...settings,
    CP_REPO: repo,
    CP_ADAPTER: original,
    CP_GITHUB_REPO: 'org/fixture',
    CP_AUTHORS: 'teste',
    CP_FETCH: '0',
  }
  assert.throws(
    () => worker.verificationProfile({ ...env, CP_MODE: 'docker', CP_ADAPTER: join(repo, 'total.js') }),
    /clone/,
  )
  const tree = run('rev-parse', commit + '^{tree}')
  assert.equal(candidateBlob(repo, broken, commit, tree, 'total.js').toString(), '1200')
  assert.throws(() => candidateBlob(repo, base, commit, tree, 'total.js'), /Pai/)
  assert.throws(() => candidateBlob(repo, broken, commit, tree, 'test.js'), /arquivo/)
  if (process.env.CP_TEST_DOCKER !== '1') return
  const profile = worker.verificationProfile(env)
  assert.equal(profile.image, env.CP_DOCKER_IMAGE)
  const job = {
    ...profile,
    repo: 'org/fixture',
    base,
    heads: [{ sha: broken, pr: 1, author: 'teste' }],
    commit,
    tree,
    target: 0,
    minimum: 1,
    repeat: 1,
    ruleId: 'test',
    rules: [{ ...rule, id: 'test' }],
    path: 'total.js',
    contentHash: hash(readFileSync(join(repo, 'total.js'))),
  }
  // Percorrer a reserva autenticada e a thread real de medição no Docker.
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const routes = []
  const key = 'cpv_' + 'v'.repeat(43)
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    routes.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(body) })
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify(
        req.url.endsWith('/claim')
          ? { ...job, id: 'fixture', lease: 'reserved', revision: 'revision' }
          : { status: 'publishing' },
      ),
    )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  await worker.work({ ...env, CP_KEY: key, CP_URL: 'http://127.0.0.1:' + server.address().port }, true)
  assert.deepEqual(
    routes.map((r) => r.path),
    ['/api/verifier/claim', '/api/verifier/complete'],
  )
  assert.ok(routes.every((r) => r.authorization === 'Bearer ' + key))
  assert.deepEqual(routes[0].body, { protocol: 1, ...profile })
  const { reports, lease, revision } = routes[1].body
  assert.equal(lease, 'reserved')
  assert.equal(revision, 'revision')
  assert.deepEqual(
    reports.map((r) => analyze(r).status),
    ['failed', 'passed', 'passed'],
  )
  assert.deepEqual(
    reports.map((r) => r.commits),
    [
      [base, broken],
      [base, commit],
      [base, commit],
    ],
  )
  assert.ok(reports.every((r) => r.adapter === profile.adapter && r.contractId === contractOf(rule)))
  assert.throws(() => worker.measureVerification({ ...job, contentHash: 'a'.repeat(64) }, env))
  run('reset', '--hard', broken)
  writeFileSync(join(repo, 'total.js'), '1200')
  run('add', 'total.js')
  const tampered = save('test.js', 'disabled')
  assert.throws(
    () =>
      worker.measureVerification({ ...job, commit: tampered, tree: run('rev-parse', 'HEAD^{tree}') }, env),
    /arquivo|diff|alteração/i,
  )
  writeFileSync(original, 'console.log(1200)')
  assert.throws(() => worker.measureVerification(job, env), /adaptador|ambiente/i)
})
