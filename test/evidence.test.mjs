import test from 'node:test'
import assert from 'node:assert/strict'
import { site, rule, sample } from './helpers.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'
import { regression } from '../platform/projects.mjs'

const sha = (n) => n.toString(16).padStart(40, '0')
const base = sha(0)
const original = [sha(1), sha(2), sha(3)]

async function setup(t, opts) {
  const s = await site(t, opts)
  const { action, owner, state } = s
  const { id: ruleId } = await action('rule', rule)
  await action('decide', { ruleId, status: 'approved' })
  const { key } = await action('key')
  const run = (name, body, status = 200) =>
    owner.request('runner/' + name, body, status, { authorization: 'Bearer ' + key })
  async function claim(heads = original, from = base) {
    await action('job', { base: from, heads: heads.map((sha) => ({ sha })) })
    return run('claim', {})
  }
  async function complete(job, bad, overrides = {}, status = 200) {
    const { id, lease } = job
    const report = {
      ...sample(bad),
      commits: [job.base, ...job.heads.map((h) => h.sha)],
      adapter: 'd'.repeat(64),
      ...overrides,
    }
    await run('complete', { id, lease, reports: [report] }, status)
    return (await state()).runs.find((x) => x.job === id)
  }
  const upload = (report, extra = {}) => action('import', { ruleId, report, ...extra })
  const resolve = (issueId, runId, status = 409) =>
    action('regression', { action: 'resolve', issueId, runId }, status)
  const protect = (issueId) => action('regression', { action: 'protect', issueId })
  return { ...s, claim, complete, upload, resolve, protect, ruleId }
}

test('#1 · falhas diferentes da mesma regra preservam ocorrências e resoluções independentes', async (t) => {
  const { upload, state, protect, resolve, owner, p } = await setup(t)
  const a = await upload(sample())
  const id = (await state()).analysis[0].id
  await protect(id)
  const b = sample()
  b.rows[1].value = 2500
  await upload(b)
  const { analysis } = await state()
  assert.equal(analysis.length, 2)
  const other = analysis.find((x) => x.id !== id)
  assert.deepEqual(other.minimal, ['A'])
  const pass = await upload(sample(false))
  const candidates = await owner.request('proofs?p=' + p.id + '&issueId=' + id)
  assert.deepEqual(
    candidates.map((x) => x.id),
    [pass.id],
  )
  await resolve(id, pass.id, 200)
  await resolve(id, pass.id)
  const after = (await state()).analysis
  assert.equal(after.find((x) => x.id === other.id).status, 'open')
  assert.equal(after.find((x) => x.id === id).firstRun, a.id)
})

test('#1 · recusa uma troca de participantes, ordem, base ou contrato e uma prova iniciada antes da falha', async (t) => {
  const { claim, complete, state, protect, resolve, action, owner, p } = await setup(t)
  const old = await claim()
  await complete(await claim(), true)
  const id = (await state()).analysis[0].id
  await protect(id)
  const invalid = [await complete(old, false)]
  for (const job of [
    await claim([sha(4), sha(2), sha(3)]),
    await claim([...original].reverse()),
    await claim(original, sha(9)),
  ])
    invalid.push(await complete(job, false))
  await action('settings', { spec: 'Outro contrato' })
  invalid.push(await complete(await claim(), false))
  for (const proof of invalid) await resolve(id, proof.id)
  assert.deepEqual(await owner.request('proofs?p=' + p.id + '&issueId=' + id), [])
  assert.equal((await state()).analysis[0].status, 'open')
})

test('#1 · exigir matriz completa e identidade para cada uma das 62 posições', async () => {
  const { eligibility, contractOf } = await import('../platform/evidence.mjs')
  let total = 0
  for (let n = 1; n <= 5; n++) {
    const branches = Array.from({ length: n }, (_, i) => 'parte-' + i)
    // Oráculo independente por enumeração dos subconjuntos, sem usar o analisador.
    const subsets = branches.reduce((list, b) => [...list, ...list.map((s) => [...s, b])], [[]])
    const rows = subsets.map((s) => ({
      mask: s.reduce((v, b) => v + 2 ** branches.indexOf(b), 0),
      value: 1200,
    }))
    const report = { ...sample(false), branches, rows }
    const scope = {
      project: 'p',
      contract: contractOf(rule),
      base: null,
      repo: null,
      participants: branches.map((label) => ({ label })),
    }
    const issue = { status: 'open', requiredSource: 'upload', ruleId: 'r', scope, sequence: 1 }
    const proof = { ruleId: 'r', scope, source: 'upload', started: 2, report }
    const approved = { ...rule, id: 'r', status: 'approved' }
    assert.equal(eligibility(issue, proof, approved), null)
    for (const { mask } of rows) {
      total++
      const rejected = (rows) =>
        assert.ok(eligibility(issue, { ...proof, report: { ...report, rows } }, approved))
      rejected(rows.filter((r) => r.mask !== mask))
      rejected([...rows, rows[mask]])
      rejected(rows.map((r) => (r.mask === mask ? { mask, value: null, error: 'unstable' } : r)))
      rejected(rows.map((r) => (r.mask === mask ? { mask, value: 1201 } : r)))
      const swap = structuredClone(proof)
      swap.scope.participants[mask % n].label = 'alheia'
      assert.ok(eligibility(issue, swap, approved))
    }
  }
  assert.equal(total, 62)
})

test('#1 · PostgreSQL real, duas resoluções concorrentes têm um vencedor', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  const first = await connect(),
    second = await connect()
  const { upload, state, protect, p } = await setup(t, { store: { tx: first.tx, close: async () => {} } })
  await upload(sample())
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const { id: runId } = await upload(sample(false))
  const close = (store) =>
    store.tx((db) =>
      regression(db, { role: 'owner', actor: 'titular' }, p, { action: 'resolve', issueId, runId }),
    )
  const results = await Promise.allSettled([close(first), close(second)])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(results.find((x) => x.status === 'rejected').reason.status, 409)
  assert.equal(await second.tx((db) => db.count('occurrence', p.id)), 1)
  assert.equal(await second.tx((db) => db.count('open', p.id)), 0)
})

test(
  '#1 · PostgreSQL real, restauração e migração repetida preservam IDs e separam casos legados',
  pgOnly,
  async (t) => {
    const { admin, connect } = await isolatedPostgres(t)
    const first = await connect()
    const legacy = {
      id: 'a'.repeat(24),
      key: 'r',
      ruleId: 'r',
      firstRun: 'first',
      lastRun: 'last',
      status: 'open',
      protectedBy: 'r',
      opened: '2026-01-01',
      last: '2026-01-03',
      title: rule.name,
    }
    await first.tx(async (db) => {
      await db.put('rule', 'p', 'r', { ...rule, id: 'r', status: 'approved' })
      await db.put('open', 'p', 'r', legacy)
      await db.put('finding', 'p', legacy.id, legacy)
      await db.put('finding', 'p', 'closed', { ...legacy, id: 'closed', status: 'resolved' })
      for (const [id, at] of [
        ['first', '2026-01-01'],
        ['again', '2026-01-02'],
        ['last', '2026-01-03'],
      ]) {
        const report = sample()
        if (id === 'last') report.rows[1].value = 3900
        await db.put('run', 'p', id, {
          id,
          at,
          source: id === 'first' ? 'worker' : 'upload',
          ruleId: 'r',
          title: rule.name,
          report,
        })
      }
    })
    await admin.query('UPDATE cp_version SET version=1')
    await admin.query('CREATE TABLE snapshot AS SELECT * FROM cp_items')
    await admin.query("ALTER TABLE cp_items ADD CONSTRAINT stop_migration CHECK (kind <> 'occurrence')")
    await assert.rejects(connect(), /stop_migration/)
    assert.equal((await admin.query('SELECT version FROM cp_version')).rows[0].version, 1)
    assert.equal((await admin.query('SELECT * FROM cp_items EXCEPT SELECT * FROM snapshot')).rowCount, 0)
    await admin.query('ALTER TABLE cp_items DROP CONSTRAINT stop_migration')
    for (let i = 0; i < 2; i++) {
      const s = await connect()
      await s.tx(async (db) => {
        assert.equal(await db.count('open', 'p'), 2)
        assert.equal(await db.count('occurrence', 'p'), 3)
        const old = await db.get('finding', 'p', legacy.id)
        assert.equal(old.protectedBy, 'r')
        assert.equal(old.firstRun, 'first')
        assert.equal(old.requiredSource, 'worker')
        assert.equal(old.lastRun, 'again')
        assert.equal(old.reviewRequired, true)
        assert.equal((await db.get('finding', 'p', 'closed')).status, 'resolved')
      })
    }
    const restored = await isolatedPostgres(t)
    const backup = (await admin.query('SELECT * FROM cp_items')).rows
    await restored.connect()
    for (const row of backup)
      await restored.admin.query('INSERT INTO cp_items(kind,scope,id,stamp,body) VALUES ($1,$2,$3,$4,$5)', [
        row.kind,
        row.scope,
        row.id,
        row.stamp,
        row.body,
      ])
    const reopened = await restored.connect()
    assert.equal(await reopened.tx((db) => db.count('open', 'p')), 2)
    assert.deepEqual(
      (await restored.admin.query('SELECT * FROM cp_items ORDER BY kind,scope,id')).rows,
      (await admin.query('SELECT * FROM cp_items ORDER BY kind,scope,id')).rows,
    )
  },
)

test('#1 · rebase exige revisão explícita do titular e a mesma base', async (t) => {
  const { action, claim, complete, state, protect, resolve } = await setup(t)
  const fail = await complete(await claim(), true)
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const to = [sha(11), sha(12), sha(13)]
  const proof = await complete(await claim(to), false)
  assert.match((await resolve(issueId, proof.id)).error, /mapping_required/)
  const mapping = {
    action: 'map',
    issueId,
    runId: proof.id,
    lastRun: fail.id,
    reason: 'Rebase conferido PR por PR',
    from: original,
    to,
  }
  await action('regression', { ...mapping, to: [...to].reverse() }, 409)
  await action('regression', mapping)
  await resolve(issueId, proof.id, 200)
})

test('#1 · SHA de PR pode avançar, mas a identidade, a ordem e o repositório são obrigatórios', async () => {
  const { eligibility, contractOf } = await import('../platform/evidence.mjs')
  const scope = {
    project: 'p',
    repo: 34,
    base,
    contract: contractOf(rule),
    participants: original.map((sha, i) => ({ pr: i + 1, sha })),
  }
  const issue = { status: 'open', requiredSource: 'worker', sequence: 1, scope, ruleId: 'r' }
  const proof = {
    started: 2,
    scope: structuredClone(scope),
    source: 'worker',
    job: 'job',
    ruleId: 'r',
    report: sample(false),
  }
  const reason = () => eligibility(issue, proof, { ...rule, id: 'r', status: 'approved' })
  proof.scope.participants[2].sha = sha(4)
  assert.equal(reason(), null)
  proof.scope.repo = 35
  assert.ok(reason())
  proof.scope.repo = 34
  proof.scope.participants.reverse()
  assert.ok(reason())
  proof.scope.participants.reverse()
  proof.scope.participants[2].pr = 9
  assert.ok(reason())
})

const imported = (bad) => ({ ...sample(bad), commits: [base, ...original] })
test('#2 · uma reincidência importada não libera prova manual para o caso do executor', async (t) => {
  const { claim, complete, upload, state, protect, resolve, owner, p, api } = await setup(t)
  await complete(await claim(), true)
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  await resolve(issueId, (await upload(imported(false))).id)
  const last = await upload(imported(true))
  const fake = await upload(imported(false), { source: 'worker', job: 'forjado', requiredSource: 'upload' })
  assert.equal(fake.source, 'upload')
  assert.equal((await state()).analysis[0].lastRun, last.id)
  assert.match((await resolve(issueId, fake.id)).error, /source_insufficient/)
  const issue = (await state()).analysis[0]
  assert.equal(issue.requiredSource, 'worker')
  assert.equal(issue.id, issueId)
  assert.deepEqual(await owner.request('proofs?p=' + p.id + '&issueId=' + issueId), [])
  const proof = await complete(await claim(), false)
  const closed = await resolve(issueId, proof.id, 200)
  assert.equal(closed.resolution.source, 'worker')
  assert.equal(closed.resolution.actor, 'titular')
  assert.equal(closed.resolution.runId, proof.id)
  assert.equal(await api.store.tx((db) => db.count('occurrence', p.id)), 2)
})
test(
  '#2 · PostgreSQL, ordens de chegada, concorrência, reenvio e reinício preservam a origem',
  pgOnly,
  async (t) => {
    const { connect } = await isolatedPostgres(t)
    const s = await connect(),
      other = await connect()
    const { p, upload, complete, claim, state, ruleId, resolve } = await setup(t, {
      store: { tx: s.tx, close: async () => {} },
    })
    const { record } = await import('../platform/projects.mjs')
    await upload(imported(true))
    const issueId = (await state()).analysis[0].id
    const job = await claim()
    const manual = () => other.tx((db) => record(db, p, 'titular', { ruleId, report: imported(true) }))
    await Promise.all([complete(job, true), manual(), manual()])
    await complete(job, true)
    await manual()
    const reopened = await connect()
    const issue = await reopened.tx((db) => db.get('finding', p.id, issueId))
    assert.equal(await reopened.tx((db) => db.count('open', p.id)), 1)
    assert.equal(await reopened.tx((db) => db.count('occurrence', p.id)), 5)
    assert.equal(issue.requiredSource, 'worker')
    assert.match((await resolve(issueId, (await upload(imported(false))).id)).error, /source_insufficient/)
  },
)
test('#2 · a maior origem é invariante a permutações e duplicatas', async () => {
  const { requiredSource } = await import('../platform/evidence.mjs')
  for (const a of ['worker', 'upload'])
    for (const b of ['worker', 'upload']) {
      const expected = [a, b].includes('worker') ? 'worker' : 'upload'
      assert.equal(requiredSource(a, b), expected)
      assert.equal(requiredSource(b, a), expected)
      assert.equal(requiredSource(a, a), a)
      for (const c of ['worker', 'upload'])
        assert.equal(requiredSource(a, requiredSource(b, c)), requiredSource(requiredSource(a, b), c))
    }
})

test('#1 · a nova matriz não pode reduzir as repetições que comprovaram a falha', async (t) => {
  const { upload, state, resolve, protect } = await setup(t)
  await upload({ ...sample(), repeat: 2 })
  const id = (await state()).analysis[0].id
  await protect(id)
  await upload({ ...sample(), repeat: 1 })
  await resolve(id, (await upload({ ...sample(false), repeat: 1 })).id)
  await resolve(id, (await upload({ ...sample(false), repeat: 2 })).id, 200)
})

test('#1 · executor sem identificação do adaptador não grava prova nem consome a reserva', async (t) => {
  const { claim, complete, protect, resolve, state } = await setup(t)
  const job = await claim()
  await complete(job, true, { adapter: undefined }, 422)
  await complete(job, true, { adapter: sha(45) }, 422)
  assert.equal((await state()).runs.length, 0)
  await complete(job, true)
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const other = await complete(await claim(), false, { adapter: 'c'.repeat(64) })
  await resolve(issueId, other.id)
  await resolve(issueId, (await complete(await claim(), false)).id, 200)
})

test('#1 · um valor acompanhado de erro não conta como medição estável', async (t) => {
  const { action, claim, complete, state, ruleId } = await setup(t)
  const report = sample(false)
  report.rows[4].error = 'unstable'
  await action('import', { ruleId, report }, 422)
  const job = await claim()
  await complete(job, false, { rows: report.rows }, 422)
  assert.equal((await state()).runs.length, 0)
  assert.ok((await complete(job, false)).id)
})

test('#4 · uma sucessora aprovada permite comprovar a correção sem reescrever a origem', async (t) => {
  const { upload, state, protect, ruleId, action, owner, p, api } = await setup(t)
  const before = await upload(sample())
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const next = await action('rule', { ...rule, description: 'Mesma entrada de consumo', supersedes: ruleId })
  await action('decide', { ruleId: next.id, status: 'approved' })
  const proof = await action('import', { ruleId: next.id, report: sample(false) })
  await action('regression', { action: 'protect', issueId }, 409)
  const body = {
    issueId,
    runId: proof.id,
    lastRun: before.id,
    reason: 'Revisão da descrição, sem alterar o contrato.',
  }
  await action('regression', { ...body, action: 'resolve' }, 409)
  const equivalent = { ...body, action: 'equivalent' }
  await action('regression', { ...equivalent, lastRun: proof.id }, 409)
  const closed = await action('regression', equivalent)
  assert.deepEqual(await action('regression', equivalent), closed)
  assert.equal(closed.status, 'resolved')
  assert.equal(closed.protectedBy, ruleId)
  assert.equal(closed.resolution.ruleId, next.id)
  assert.equal(closed.resolution.previousRuleId, ruleId)
  assert.equal(closed.resolution.reason, body.reason)
  assert.equal(closed.resolution.actor, 'titular')
  assert.equal(closed.resolvedBy, proof.id)
  assert.equal((await owner.request('run?p=' + p.id + '&id=' + before.id)).ruleId, ruleId)
  assert.equal(await api.store.tx((db) => db.count('open', p.id)), 0)
})

test('#6 · identifica mínimo pendente e a medição que faltou sem acusar a base', async (t) => {
  const { upload, state } = await setup(t)
  const report = sample(false)
  report.rows[1] = { mask: 1, value: null, error: 'unstable' }
  report.rows[3].value = 1400
  report.rows[7].value = 1400
  await upload(report)
  const [issue] = (await state()).analysis
  assert.deepEqual(issue.minimal, [])
  assert.deepEqual(issue.pending, [{ mask: 3, missing: [{ mask: 1, error: 'unstable' }] }])
})

test('#4 · entrada, valor, unidade ou versão independente impedem equivalência. Descarte não é correção', async (t) => {
  const { upload, protect, ruleId, state, action, owner, p, browser } = await setup(t)
  const original = await upload(sample())
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const impact = await owner.request('rule-impact?p=' + p.id + '&ruleId=' + ruleId)
  assert.deepEqual(
    impact.cases.map((x) => x.id),
    [issueId],
  )
  const body = { action: 'equivalent', issueId, lastRun: original.id, reason: 'Teste de mudança de contrato' }
  const editor = browser()
  await editor.signup('pessoa', (await action('invite', { role: 'editor' })).code)
  for (const action of ['dismiss', 'equivalent']) {
    await editor.request('regression', { project: p.id, ...body, action }, 403)
  }
  await action('decide', { ruleId, status: 'archived', impact: impact.revision })
  for (const changes of [
    { expected: 1300 },
    { input: { total: 900 } },
    { unit: 'créditos' },
    { supersedes: null },
  ]) {
    const next = await action('rule', { ...rule, supersedes: ruleId, ...changes })
    await action('decide', { ruleId: next.id, status: 'approved' })
    const report = sample(false)
    report.unit = next.unit
    report.expected = next.expected
    for (const row of report.rows) row.value = report.expected
    const proof = await action('import', { ruleId: next.id, report })
    await action('regression', { ...body, runId: proof.id }, 409)
  }
  const discard = { ...body, action: 'dismiss' }
  const result = await action('regression', discard)
  assert.deepEqual(await action('regression', discard), result)
  assert.equal(result.status, 'dismissed')
  assert.equal(result.resolvedBy, undefined)
  assert.equal(result.resolution.reason, body.reason)
  assert.equal(result.resolution.runId, undefined)
  assert.equal((await state()).analysis[0].lastRun, original.id)
})

test('#4 · a versão sucessora exige prova do executor e cobertura original', async (t) => {
  const { claim, complete, action, ruleId, protect, state } = await setup(t)
  const before = await complete(await claim(), true)
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const next = await action('rule', { ...rule, supersedes: ruleId })
  await action('decide', { ruleId: next.id, status: 'approved' })
  const accept = (runId, status = 409) =>
    action(
      'regression',
      { action: 'equivalent', lastRun: before.id, issueId, runId, reason: 'O contrato está intacto' },
      status,
    )
  const upload = await action('import', {
    ruleId: next.id,
    report: { ...sample(false), commits: [base, ...original] },
  })
  assert.match((await accept(upload.id)).error, /source_insufficient/)
  assert.match(
    (await accept((await complete(await claim(original, sha(9)), false)).id)).error,
    /coverage_missing/,
  )
  assert.equal((await accept((await complete(await claim(), false)).id, 200)).status, 'resolved')
})

test('#4 · um novo evento invalida a prévia e o titular atual precisa revisar a decisão', async (t) => {
  const { api, upload, state, ruleId, protect, p, owner, action } = await setup(t)
  const before = await upload(sample())
  const issueId = (await state()).analysis[0].id
  await protect(issueId)
  const impact = await owner.request('rule-impact?p=' + p.id + '&ruleId=' + ruleId)
  await upload(sample())
  await action('decide', { ruleId, status: 'archived', impact: impact.revision }, 409)
  assert.equal((await state()).rules[0].status, 'approved')
  await action(
    'regression',
    { action: 'dismiss', issueId, lastRun: before.id, reason: 'Decisão anterior à nova ocorrência' },
    409,
  )
  const member = (await state()).members[0]
  await api.store.tx((db) => db.put('member', owner.workspace, member.uid, { ...member, role: 'editor' }))
  await action(
    'regression',
    {
      action: 'dismiss',
      issueId,
      lastRun: (await state()).analysis[0].lastRun,
      reason: 'Antigo titular do projeto',
    },
    403,
  )
})

test(
  '#4 · equivalência e descarte concorrentes no PostgreSQL não gravam duas decisões',
  pgOnly,
  async (t) => {
    const { connect } = await isolatedPostgres(t)
    const first = await connect(),
      second = await connect()
    const { upload, protect, state, action, p, ruleId } = await setup(t, {
      store: { tx: first.tx, close: async () => {} },
    })
    const original = await upload(sample())
    const issueId = (await state()).analysis[0].id
    await protect(issueId)
    const next = await action('rule', { ...rule, supersedes: ruleId })
    await action('decide', { ruleId: next.id, status: 'approved' })
    const proof = await action('import', { ruleId: next.id, report: sample(false) })
    const request = {
      action: 'equivalent',
      issueId,
      lastRun: original.id,
      reason: 'Mesmo comportamento esperado',
      runId: proof.id,
    }
    const decide = (store, body) =>
      store.tx((db) => regression(db, { role: 'owner', actor: 'titular' }, p, body))
    const results = await Promise.allSettled([
      decide(first, request),
      decide(second, { ...request, action: 'dismiss', reason: 'Retirada da regra pelo produto' }),
    ])
    const winners = results.filter((x) => x.status === 'fulfilled')
    assert.equal(winners.length, 1)
    assert.equal(results.find((x) => x.status === 'rejected').reason.status, 409)
    await second.tx(async (db) => {
      assert.deepEqual(await db.get('resolution', p.id, issueId), winners[0].value.resolution)
      assert.equal(await db.count('open', p.id), 0)
      assert.equal(await db.count('occurrence', p.id), 1)
    })
  },
)
