import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../lib/runner.mjs'
import { measureJob } from '../worker.mjs'
import { analyzeDeliveries } from '../lib/deliveries.mjs'
import { catalog, format } from '../lib/impact.mjs'
import { race, late } from './delivery-fixtures.mjs'
import { site } from './helpers.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const sha = (n) => n.repeat(40)
const base = sha('a'),
  broken = sha('b'),
  fixed = sha('c')
const image = 'sha256:' + 'd'.repeat(64)
async function fixture(t, env = {}, deploy) {
  const f = await site(t, { env })
  const { key } = await f.action('key')
  if (deploy) {
    const files = [{ path: 'ledger.js', blob: 'a'.repeat(40), facts: [['emit', 'paid', 1]] }]
    await f.action('impact', {
      index: { format, base: null, sha: deploy, files, removed: [], catalog: catalog(files) },
    })
  }
  const channel = await f.action('incident-source', { source: 'datadog', action: 'create' })
  const response = await fetch(f.root + channel.path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + channel.key, 'content-type': 'application/json' },
    body: JSON.stringify({
      id: '56',
      git_sha: deploy,
      transition: 'Triggered',
      timestamp: String(Date.now() - 3000),
      message: 'PRIVADO_56',
    }),
  })
  assert.equal(response.status, 200)
  const [incident] = (await f.owner.request('incidents?p=' + f.p.id)).items
  const run = (name, body, status = 200) =>
    f.owner.request('runner/' + name, body, status, { authorization: 'Bearer ' + key })
  async function replay(plan = race(), reports) {
    const source = await f.action('replay-source', {
      action: 'authorize',
      confirmed: true,
      incident: incident.id,
      plan,
    })
    await f.action('replay', { sourceId: source.id, revision: source.revision, requestId: source.id })
    const job = await run('claim', { protocol: 1, replay: 1, replayImage: image, deliveries: 1 })
    if (!reports) {
      const model = analyzeDeliveries(plan)
      const trial = {
        effects: model.sequence.map((s) => s.effect),
        reduced: model.reduction?.sequence.map((s) => s.effect) ?? null,
      }
      reports = [trial, trial]
    }
    await run('complete', { id: job.id, lease: job.lease, revision: source.revision, trials: reports })
    return { jobId: job.id, revision: source.revision, sourceId: source.id }
  }
  const propose = (ref, status = 200, params = {}) =>
    f.action('incident-rule', { ...ref, broken, ...params }, status)
  const approve = (draft, status = 200) =>
    f.action('decide', { ruleId: draft.id, status: 'approved' }, status)
  async function reserve(rule, head, from = base) {
    await f.action('job', { base: from, heads: [{ sha: head }], ruleId: rule.id })
    return run('claim', { protocol: 1 })
  }
  async function finish(job, reports) {
    await run('complete', { id: job.id, lease: job.lease, reports })
    return (await f.state()).runs.find((r) => r.job === job.id)
  }
  async function measure(rule, head, value, overrides = {}) {
    const job = await reserve(rule, head)
    return finish(job, [
      {
        format: 'counter/1',
        rule: rule.name,
        unit: rule.unit,
        expected: 0,
        branches: ['A'],
        commits: [base, head],
        repeat: 2,
        adapter: 'e'.repeat(64),
        parents: [head === broken ? base : broken],
        rows: [
          { mask: 0, value: 0 },
          value === null ? { mask: 1, value: null, error: 'merge' } : { mask: 1, value },
        ],
        ...overrides,
      },
    ])
  }
  const resolve = (issue, row, status = 409, extra = {}) =>
    f.action(
      'regression',
      { action: 'resolve', issueId: issue.id, lastRun: issue.lastRun, runId: row.id, ...extra },
      status,
    )
  const discard = (ref) =>
    f.action('replay-source', { action: 'discard', sourceId: ref.sourceId, revision: ref.revision })
  const proofs = (issue) => f.owner.request('proofs?p=' + f.p.id + '&issueId=' + issue.id + '&cursor=')
  return { ...f, incident, replay, propose, approve, reserve, finish, measure, resolve, discard, proofs }
}

test('#56 · uma falha confirmada gera um único rascunho com a redução e exige revisão do titular', async (t) => {
  const f = await fixture(t)
  const ref = await f.replay()
  const user = f.browser()
  await user.signup('editor', (await f.action('invite', { role: 'editor' })).code)
  await user.request('incident-rule', { project: f.p.id, ...ref, broken }, 403)
  const other = await f.owner.request('project', { name: 'Outro' })
  await f.propose(ref, 404, { project: other.id })
  await f.propose(ref, 409, { revision: 'a'.repeat(64) })
  const [a, b] = await Promise.all([f.propose(ref), f.propose(ref)])
  assert.equal(a.id, b.id)
  assert.equal((await f.state()).rules.length, 1)
  assert.equal(a.status, 'draft')
  assert.equal(a.incident.id, f.incident.id)
  assert.equal(a.incident.revision, ref.revision)
  assert.equal(a.incident.cause, 'duplicate_write')
  assert.equal(a.incident.broken, broken)
  assert.ok(a.incident.elapsedMs >= 2000)
  assert.ok(Date.parse(a.incident.expiresAt) <= Date.parse(f.incident.expiresAt))
  assert.equal(a.input.format, 'counter/incident-case/1')
  assert.equal(a.input.steps.length, 4)
  assert.doesNotMatch(JSON.stringify(a), /PRIVADO_56|encrypted|r3|r2|applied|ignored/)
  await f.propose(ref, 409, { broken: fixed })
  await f.action('job', { base, heads: [{ sha: broken }], ruleId: a.id }, 409)
  await user.request('decide', { project: f.p.id, ruleId: a.id, status: 'approved' }, 403)
  const approved = await f.approve(a)
  assert.ok(approved.reviewer)
  const passed = await f.replay(race(true))
  await f.propose(passed, 409)
  const webhook = await f.propose(await f.replay(late()))
  assert.equal(webhook.incident.cause, 'stale_webhook')
})

test('#56 · o deploy observado prevalece e só uma falha medida duas vezes protege o caso', async (t) => {
  const f = await fixture(t, {}, broken)
  const ref = await f.replay()
  await f.propose(ref, 409, { broken: fixed })
  const draft = await f.propose(ref, 200, { broken: undefined })
  assert.equal(draft.incident.deploy, broken)
  const rule = await f.approve(draft)
  await f.measure(rule, fixed, 1, { parents: [base] })
  await f.measure(rule, broken, 1, { repeat: 1 })
  await f.measure(rule, broken, 1, { parents: [fixed] })
  await f.measure(rule, broken, null)
  assert.equal((await f.state()).openTotal, 0)
  const bad = await f.measure(rule, broken, 1)
  const [issue] = (await f.state()).analysis
  const pass = await f.measure(rule, fixed, 0)
  await f.resolve(issue, pass, 409, { lastRun: undefined })
  await f.api.store.tx(async (db) => {
    const job = await db.get('job', f.p.id, bad.job)
    await db.put('job', f.p.id, bad.job, { ...job, invalidated: new Date().toISOString() })
  })
  assert.equal((await f.proofs(issue)).items.find((x) => x.id === pass.id).reason, 'incident_unconfirmed')
  await f.resolve(issue, pass)
  assert.equal((await f.state()).openTotal, 1)
})

test('#56 · aprovação, prova e descarte conferem a fonte a cada transação', async (t) => {
  const f = await fixture(t)
  const first = await f.replay()
  const draft = await f.propose(first)
  await f.discard(first)
  await f.approve(draft, 409)
  const source = await f.replay()
  const r = await f.approve(await f.propose(source))
  const before = await f.measure(r, broken, 1)
  const [issue] = (await f.state()).analysis
  assert.equal(issue.lastRun, before.id)
  assert.equal(issue.protectedBy, r.id)
  const pass = await f.measure(r, fixed, 0)
  assert.equal((await f.proofs(issue)).items.find((x) => x.id === pass.id).reason, null)
  await f.discard(source)
  assert.equal((await f.proofs(issue)).items.find((x) => x.id === pass.id).reason, 'incident_source')
  await f.resolve(issue, pass)
  await f.resolve(issue, pass, 409, { action: 'dismiss', reason: 'sem prova para o incidente' })
  assert.equal((await f.state()).openTotal, 1)
})

for (const pg of [false, true])
  test(
    '#56 · prova incompleta, commit incorreto e fonte vencida mantêm o caso aberto em ' +
      (pg ? 'PostgreSQL' : 'SQLite'),
    pg ? pgOnly : {},
    async (t) => {
      const f = await fixture(t, pg ? (await isolatedPostgres(t)).env : {})
      const ref = await f.replay()
      const rule = await f.approve(await f.propose(ref))
      const prior = await f.measure(rule, fixed, 0)
      await f.measure(rule, broken, 1)
      const [issue] = (await f.state()).analysis
      assert.equal(issue.incident.revision, ref.revision)
      const candidates = [
        prior,
        await f.measure(rule, broken, 0),
        await f.measure(rule, fixed, null),
        await f.measure(rule, fixed, 0, { parents: [sha('f')] }),
        await f.measure(rule, fixed, 0, { adapter: 'a'.repeat(64) }),
        await f.measure(rule, fixed, 0, { repeat: 1 }),
      ]
      for (const candidate of candidates) await f.resolve(issue, candidate)
      const valid = await f.measure(rule, fixed, 0)
      const proofs = await f.proofs(issue)
      assert.deepEqual(
        proofs.items.filter((x) => !x.reason).map((x) => x.id),
        [valid.id],
      )
      const report = (await f.owner.request('run?p=' + f.p.id + '&id=' + valid.id)).report
      await f.action('import', { ruleId: rule.id, report }, 409)
      await f.api.store.tx(async (db) => {
        const scope = f.p.w + '/' + f.p.id
        const source = await db.get('replaySource', scope, ref.sourceId)
        await db.put('replaySource', scope, source.id, { ...source, expiresAt: new Date(0).toISOString() }, 0)
      })
      await f.resolve(issue, valid)
      assert.equal((await f.state()).openTotal, 1)
    },
  )
test('#56 · Git reproduz duas escritas, comprova a correção e reabre após o retorno do defeito', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'counter-incident-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'exemplo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  function revision(policy) {
    writeFileSync(join(repo, 'policy.txt'), policy)
    git(repo, 'add', 'policy.txt')
    git(repo, 'commit', '-qm', policy)
    return git(repo, 'rev-parse', 'HEAD')
  }
  const good = revision('atomic'),
    bad = revision('check'),
    correction = revision('atomic'),
    again = revision('check')
  const adapter = join(root, 'adapter.mjs')
  writeFileSync(
    adapter,
    [
      "import { readFileSync } from 'node:fs'",
      "const {steps}=JSON.parse(readFileSync(0,'utf8'))",
      "const policy=readFileSync('policy.txt','utf8')",
      'let written=0',
      "for(const s of steps) if(s.action==='write' && (policy!=='atomic'||!written)) written++",
      'console.log(written-1)',
    ].join('\n'),
  )
  const env = { CP_REPO: repo, CP_ADAPTER: adapter, CP_MODE: 'local-trusted', CP_REPEAT: '2' }
  const f = await fixture(t)
  const draft = await f.propose(await f.replay(), 200, { broken: bad })
  const rule = await f.approve(draft)
  const record = async (from, head) => {
    const job = await f.reserve(rule, head, from)
    return f.finish(job, measureJob(job, env))
  }
  const before = await record(good, bad)
  assert.equal(before.summary.status, 'failed')
  const [issue] = (await f.state()).analysis
  assert.equal(issue.protectedBy, rule.id)
  const proof = await record(good, correction)
  assert.equal(proof.summary.status, 'passed')
  const pending = await f.reserve(rule, again, correction)
  const resolved = await f.resolve(issue, proof, 200)
  assert.equal(resolved.status, 'resolved')
  assert.equal(resolved.resolution.incident.broken, bad)
  assert.equal(resolved.resolution.incident.fixed, correction)
  await f.finish(pending, measureJob(pending, env))
  assert.equal((await f.state()).openTotal, 0)
  await record(correction, again)
  const state = await f.state()
  const reopened = state.analysis.find((i) => i.status === 'open')
  assert.equal(reopened.reopenedFrom, issue.id)
  assert.equal(reopened.protectedBy, rule.id)
  assert.equal(reopened.incident.broken, again)
  await f.resolve(reopened, proof)
  assert.equal(state.openTotal, 1)
})

test('#56 · a regra de migração guarda somente aliases e recusa evidência inconclusiva', async (t) => {
  const plan = {
    format: 'counter/replay/1',
    kind: 'redacted',
    tables: [{ table: 't1', columns: ['c1'], rows: [[916742]] }],
    migrations: [
      {
        up: [{ op: 'add', table: 't1', column: 'c3', value: 451291 }],
        down: [{ op: 'drop', table: 't1', column: 'c3' }],
      },
    ],
    probe: { table: 't1', column: 'c2', expected: [451291] },
  }
  const failed = { probe: 'missing_column', changed: [1, 1], restored: [true] }
  const f = await fixture(t)
  await f.propose(await f.replay(plan, [failed, { ...failed, probe: 'match' }]), 409)
  const wrong = { ...failed, changed: [0, 0] }
  await f.propose(await f.replay(plan, [wrong, wrong]), 409)
  const draft = await f.propose(await f.replay(plan, [failed, failed]))
  assert.equal(draft.incident.cause, 'missing_column')
  assert.match(JSON.stringify(draft.input), /c3/)
  assert.doesNotMatch(JSON.stringify(draft), /916742|451291|encrypted|PRIVADO_56/)
})

test('#56 · o painel apresenta a retenção e o primeiro desvio antes de criar o rascunho', async (t) => {
  const f = await fixture(t)
  await f.replay()
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  q('[data-act=incidentRule]').click()
  const form = q('form[data-action=incident-rule]')
  assert.match(form.textContent, /Escrita duplicada/)
  assert.match(form.textContent, /Expira/)
  form.elements.broken.value = broken
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('#rule-detail [data-act=approve]'))
  assert.match(q('#rule-detail').textContent, /Tempo até a reprodução/)
  assert.equal((await f.state()).rules[0].status, 'draft')
})

test('#56 · repetir uma correção suspende a prova anterior mesmo se o novo ensaio for inconclusivo', async (t) => {
  const f = await fixture(t)
  const rule = await f.approve(await f.propose(await f.replay()))
  await f.measure(rule, broken, 1)
  const [issue] = (await f.state()).analysis
  for (const deviation of [null, 1]) {
    const pass = await f.measure(rule, fixed, 0)
    await f.measure(rule, fixed, deviation)
    await f.resolve(issue, pass)
    assert.equal((await f.proofs(issue)).items.find((x) => x.id === pass.id).reason, 'incident_superseded')
  }
  const current = await f.measure(rule, fixed, 0)
  await f.measure(rule, sha('d'), 1)
  await f.resolve(issue, current, 200)
})

test('#56 · os dois recibos devem corresponder aos commits medidos para encerrar o caso', async (t) => {
  const f = await fixture(t)
  const rule = await f.approve(await f.propose(await f.replay()))
  const fail = await f.measure(rule, broken, 1)
  const [issue] = (await f.state()).analysis
  const pass = await f.measure(rule, fixed, 0)
  const replace = (id, value) =>
    f.api.store.tx(async (db) => {
      const job = await db.get('job', f.p.id, id)
      job.heads[0].sha = value
      await db.put('job', f.p.id, id, job)
    })
  for (const [run, head] of [
    [pass, fixed],
    [fail, broken],
  ]) {
    await replace(run.job, sha('f'))
    await f.resolve(issue, pass)
    await replace(run.job, head)
  }
  await f.resolve(issue, pass, 200)
})

const original = { probe: 'mismatch', changed: [2, 2, 2, 2], restored: [true, true] }
const reduced = { probe: 'mismatch', changed: [2, 2], restored: [true] }

test('#56 · o caso reduzido conserva a divergência exata e a reversão no PostgreSQL', async (t) => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { compileReplay, reduceMigration } = await import('../lib/replay.mjs')
  const { noisyMigration } = await import('./migration-fixtures.mjs')
  const input = noisyMigration()
  const smaller = reduceMigration(input)
  assert.deepEqual(input, noisyMigration())
  assert.deepEqual(smaller.report, reduced)
  const { up, down } = input.migrations[1]
  assert.deepEqual(smaller.plan.migrations, [{ up: [up[0], up[2]], down }])
  assert.equal(reduceMigration(smaller.plan), null)
  const db = new PGlite()
  t.after(() => db.close())
  const run = async (plan) =>
    (await db.exec(compileReplay(plan, new Date().toISOString())))
      .flatMap((r) => r.rows)
      .find((r) => r.report).report
  assert.deepEqual(await run(input), original)
  assert.deepEqual(await run(smaller.plan), reduced)
  input.probe.expected = [987654, 987654]
  assert.equal(reduceMigration(input), null)
  down.push({ op: 'set', table: 't1', column: 'c1', value: 7 })
  const rollback = reduceMigration(input)
  assert.deepEqual(rollback.report, { probe: 'match', changed: [2, 2], restored: [false] })
  assert.deepEqual(rollback.report, await run(rollback.plan))
})

test('#56 · só cria a regra se as duas repetições confirmarem também a redução sem expor valores', async (t) => {
  const { noisyMigration } = await import('./migration-fixtures.mjs')
  const { judgeReplay } = await import('../platform/replay.mjs')
  const f = await fixture(t)
  const plan = noisyMigration()
  await f.propose(await f.replay(plan, [original, original]), 409)
  const trial = { ...original, reduced }
  for (const invalid of [undefined, null, { ...reduced, secret: 123 }, { ...reduced, restored: [false] }])
    assert.throws(() => judgeReplay(plan, [trial, { ...original, reduced: invalid }]))
  const ref = await f.replay(plan, [trial, trial])
  const draft = await f.propose(ref)
  assert.deepEqual(draft.input, {
    format: 'counter/incident-case/1',
    revision: ref.revision,
    probe: { table: 't1', column: 'c2' },
    steps: [
      [
        ['add', 't1', 'c2'],
        ['set', 't1', 'c2'],
      ],
      [['drop', 't1', 'c2']],
    ],
  })
  assert.equal(draft.incident.originalSteps, 6)
  assert.equal(draft.incident.confirmedSteps, 3)
})

test('#56 · uma reserva antiga que termina depois não recupera o direito de encerrar a regressão', async (t) => {
  const f = await fixture(t)
  const rule = await f.approve(await f.propose(await f.replay()))
  await f.measure(rule, broken, 1)
  const [issue] = (await f.state()).analysis
  const passing = await f.measure(rule, fixed, 0)
  const first = await f.reserve(rule, fixed)
  await f.resolve(issue, passing)
  await f.measure(rule, fixed, 1)
  const result = await f.owner.request('run?p=' + f.p.id + '&id=' + passing.id)
  const late = await f.finish(first, [{ ...result.report, adapter: 'e'.repeat(64), parents: [broken] }])
  await f.resolve(issue, late)
  assert.equal((await f.state()).openTotal, 1)
})

test('#56 · um par de ida e volta irrelevante pode sair da mesma migração sem impedir o down', async () => {
  const { reduceMigration } = await import('../lib/replay.mjs')
  const { noisyMigration } = await import('./migration-fixtures.mjs')
  const plan = noisyMigration()
  const [noise, target] = plan.migrations
  plan.migrations = [{ up: noise.up.concat(target.up), down: target.down.concat(noise.down) }]
  const result = reduceMigration(plan)
  assert.deepEqual(result.plan.migrations, [{ up: [target.up[0], target.up[2]], down: target.down }])
  assert.deepEqual(result.report, reduced)
})
test('#57 · a causa confirmada requer um arquivo alterado e perde validade com a fonte ou outra tentativa', async (t) => {
  const f = await fixture(t)
  const source = await f.replay()
  const rule = await f.approve(await f.propose(source))
  const file = 'ledger.js',
    other = 'stable.js'
  const old = [
    { path: file, blob: sha('a'), facts: [] },
    { path: other, blob: sha('e'), facts: [] },
  ]
  const change = [{ path: file, blob: sha('b'), facts: [] }]
  await f.action('impact', {
    index: { format, base: null, sha: base, files: old, removed: [], catalog: catalog(old) },
  })
  await f.action('impact', {
    index: { format, base, sha: broken, files: change, removed: [], catalog: catalog([...change, old[1]]) },
  })
  const memory = async (path) =>
    (await f.owner.request('memory?' + new URLSearchParams({ p: f.p.id, file: path, sha: broken }))).items
  assert.deepEqual(await memory(file), [])
  await f.measure(rule, broken, 1)
  assert.deepEqual(await memory(other), [])
  const [issue] = (await f.state()).analysis
  const pass = await f.measure(rule, fixed, 0)
  await f.resolve(issue, pass, 200)
  const [item] = await memory(file)
  assert.equal(item.evidence.cause, 'duplicate_write')
  assert.equal(item.evidence.proof.runId, pass.id)
  assert.equal(item.evidence.incident.revision, source.revision)
  assert.equal(item.evidence.validUntil, rule.incident.expiresAt)
  assert.doesNotMatch(JSON.stringify(item), /PRIVADO_56|encrypted|lease|attempts|receipt|steps/)
  await f.reserve(rule, fixed)
  assert.deepEqual(await memory(file), [])
  const next = await f.replay()
  const second = await f.approve(await f.propose(next))
  await f.measure(second, broken, 1)
  assert.equal((await memory(file)).length, 1)
  await f.discard(next)
  assert.deepEqual(await memory(file), [])
})
