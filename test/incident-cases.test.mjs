import test from 'node:test'
import assert from 'node:assert/strict'
import { isolatedPostgres, pgOnly } from './postgres.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { broken, clean, fixed, sentinel, setup } from './replay-fixtures.mjs'
import { late, race } from './delivery-fixtures.mjs'
import {
  approve,
  bad,
  corrected,
  fix,
  measurement,
  observed,
  promote,
  promotion,
  reproduce,
  resolve,
  verifier,
  verify,
} from './incident-case-fixtures.mjs'

const api = (f, b, status = 200) => f.action('incident-case', b, status)
async function prepare(f) {
  const origin = await reproduce(f)
  const c = await promote(f, origin)
  await approve(f, c)
  return { origin, c }
}
async function reserve(f, c, key = 'prova-56') {
  const queued = await api(f, verify(c, key))
  const job = await f.runner('claim', verifier)
  assert.equal(job.id, queued.id)
  return job
}
const current = async (f) => (await f.state()).analysis[0]

for (const postgres of [false, true])
  test(
    '#56 · incidente → rascunho → revisão → duas revisões Git → correção e reabertura em ' +
      (postgres ? 'PostgreSQL' : 'SQLite'),
    postgres ? pgOnly : {},
    async (t) => {
      const f = await setup(t, postgres ? (await isolatedPostgres(t)).env : {})
      const origin = await reproduce(f)
      assert.equal(origin.status, 'failed')
      const [c, duplicate] = await Promise.all([promote(f, origin), promote(f, origin)])
      assert.equal(duplicate.id, c.id)
      assert.equal(c.status, 'open')
      assert.equal(c.ruleId, c.protectedBy)
      const meta = c.incidentCase
      assert.equal(meta.incidentId, f.incident.id)
      assert.equal(meta.sourceId, origin.source.id)
      assert.equal(meta.revision, origin.source.revision)
      assert.equal(meta.sourceJob, origin.job.id)
      assert.equal(meta.provider, 'datadog')
      assert.equal(meta.expiresAt, origin.source.expiresAt)
      assert.equal(meta.incidentExpiresAt, f.incident.expiresAt)
      assert.equal(meta.reason, 'duplicate_write')
      assert.equal(meta.broken, bad)
      const page = await f.state()
      assert.equal(page.rules.length, 1)
      assert.equal(
        meta.timeToReproduceMs,
        Date.parse(page.jobs[0].finished) - Date.parse(f.incident.observedAt),
      )
      const [draft] = page.rules
      assert.equal(draft.status, 'draft')
      assert.equal(draft.ruleRevision, meta.ruleRevision)
      assert.equal(draft.input.format, 'counter/incident/1')
      assert.equal(draft.input.seed, 55)
      assert.equal(draft.input.steps.length, 4)
      assert.ok(!JSON.stringify(draft.input).includes('applied'))
      assert.equal(
        draft.input.steps.every((step) => step.target === 'r1'),
        true,
      )
      assert.deepEqual(draft.expected, corrected)
      assert.deepEqual(meta.observed, observed)
      const request = verify(c, 'request-56')
      await api(f, request, 409)
      await approve(f, c)
      await api(f, { ...request, fix: bad }, 409)
      const queued = await api(f, request)
      assert.equal((await api(f, request)).id, queued.id)
      await api(f, { ...request, fix: 'c'.repeat(40) }, 409)
      assert.equal((await f.state()).usage, 2)
      assert.equal((await f.runner('claim', { protocol: 1, contracts: [2] })).idle, true)
      const job = await f.runner('claim', verifier)
      assert.equal(job.id, queued.id)
      assert.equal(job.incidentProof.issueId, c.id)
      assert.equal(job.base, bad)
      assert.equal(job.heads[0].sha, fix)
      assert.equal(job.rules.length, 1)
      assert.equal(job.rules[0].ruleRevision, draft.ruleRevision)
      await api(f, resolve(c, job), 409)
      const body = measurement(job)
      assert.equal((await f.runner('complete', body)).status, 'passed')
      assert.equal((await f.runner('complete', body)).duplicate, true)
      const candidate = await current(f)
      assert.equal(candidate.status, 'open')
      assert.equal(candidate.pair.status, 'passed')
      const closed = await api(f, resolve(c, job))
      assert.equal(closed.status, 'resolved')
      assert.equal(closed.resolution.runId, candidate.pair.runId)
      assert.equal(closed.resolution.source, 'worker')
      assert.equal(closed.resolution.jobId, job.id)
      assert.equal(closed.resolution.fix, fix)
      assert.equal((await f.state()).openTotal, 0)
      assert.equal((await promote(f, origin)).status, 'resolved')
      const fresh = await reproduce(f)
      const reopened = await promote(f, fresh)
      assert.equal(reopened.id, c.id)
      assert.equal(reopened.status, 'open')
      assert.equal(reopened.ruleId, c.ruleId)
      assert.equal(reopened.incidentCase.sourceJob, fresh.job.id)
      assert.ok(reopened.sequence > c.sequence)
      assert.equal(reopened.previousResolution.jobId, job.id)
      assert.equal(reopened.resolution, undefined)
      assert.equal((await f.state()).openTotal, 1)
      await api(f, resolve(c, job), 409)
      await api(f, resolve(reopened, job), 409)
      assert.equal((await promote(f, origin)).incidentCase.sourceJob, fresh.job.id)
      const next = await reserve(f, reopened, 'nova-prova-56')
      await f.runner('complete', measurement(next))
      assert.equal((await api(f, resolve(reopened, next))).status, 'resolved')
    },
  )

test('#56 · recusa sucesso, reprodução instável, revisão incorreta, escopo errado e promoção sem autorização', async (t) => {
  const f = await setup(t)
  const pass = await reproduce(f, race(true))
  await api(f, promotion(pass), 409)
  const unstable = await reproduce(f, fixed(), [clean, { ...clean, probe: 'mismatch' }])
  assert.equal(unstable.status, 'incomplete')
  await api(f, promotion(unstable), 409)
  const fake = { ...clean, probe: 'missing_column' }
  const fakeResult = await reproduce(f, fixed(), [fake, fake])
  await api(f, promotion(fakeResult), 409)
  const source = await reproduce(f, late())
  const body = promotion(source)
  await api(f, { ...body, revision: '0'.repeat(64) }, 409)
  await api(f, { ...body, confirmed: false }, 400)
  await api(f, { ...body, broken: 'HEAD' }, 400)
  const other = await f.owner.request('project', { name: 'outro-56' })
  await api(f, { ...body, project: other.id }, 409)
  const editor = f.browser()
  await editor.signup('editor-56', (await f.action('invite', { role: 'editor' })).code)
  await editor.request('incident-case', { ...body, project: f.p.id }, 403)
  assert.equal((await f.state()).rules.length, 0)
  const c = await promote(f, source)
  assert.equal(c.incidentCase.reason, 'stale_webhook')
  assert.equal((await f.state()).rules[0].input.steps.length, 4)
  await editor.request('decide', { ruleId: c.ruleId, status: 'approved', project: f.p.id }, 403)
  await editor.request('incident-case', { ...verify(c, 'sem-permissao'), project: f.p.id }, 403)
})

test('#56 · menor testemunha da migração mantém igualdade sem copiar linhas, valores ou carga original', async (t) => {
  const f = await setup(t)
  const redacted = { ...broken(), kind: 'redacted' }
  redacted.tables.push({ table: 't2', columns: ['c1'], rows: [[780589]] })
  const failure = { ...clean, probe: 'missing_column' }
  const origin = await reproduce(f, redacted, [failure, failure])
  const c = await promote(f, origin)
  const rule = await approve(f, c)
  assert.equal(c.incidentCase.reason, 'missing_column')
  assert.equal(rule.input.kind, 'migration')
  assert.equal(rule.input.table, 't1')
  assert.equal(rule.input.initial.length, 1)
  assert.deepEqual(rule.expected, { probe: 'match' })
  assert.deepEqual(c.incidentCase.observed, { probe: 'missing_column' })
  assert.ok(!JSON.stringify(rule).includes('t2'))
  const job = await reserve(f, c)
  assert.equal(
    (await f.runner('complete', measurement(job, c.incidentCase.observed, rule.expected))).status,
    'passed',
  )
  assert.equal((await api(f, resolve(c, job))).status, 'resolved')
  const text = JSON.stringify([await f.state(), job])
  for (const secret of [sentinel, '915743', '780589', '"encrypted"', '"migrations"'])
    assert.ok(!text.includes(secret))
  const mismatch = fixed()
  mismatch.probe.expected[1] = 777555
  const wrong = { ...clean, probe: 'mismatch' }
  const different = await promote(f, await reproduce(f, mismatch, [wrong, wrong]))
  assert.equal(different.incidentCase.reason, 'mismatch')
  const drop = fixed()
  drop.migrations[0].down = []
  const lost = { probe: 'match', changed: [2, 0], restored: [false] }
  const undo = await promote(f, await reproduce(f, drop, [lost, lost]))
  assert.equal(undo.incidentCase.reason, 'irreversible')
  assert.deepEqual(undo.incidentCase.observed, { restored: false })
  assert.ok(!JSON.stringify(await f.state()).includes('777555'))
})

test('#56 · nunca encerra com correção inválida, defeito ausente, medição parcial, upload ou prova substituída', async (t) => {
  const f = await setup(t)
  const { c } = await prepare(f)
  const job = await reserve(f, c)
  const legacy = {
    issueId: c.id,
    runId: job.id,
    lastRun: c.lastRun,
    reason: 'Não autoriza outro fluxo de prova.',
  }
  for (const action of ['protect', 'resolve', 'dismiss', 'equivalent', 'map'])
    await f.action('regression', { ...legacy, action }, 409)
  await f.owner.request('proofs?p=' + f.p.id + '&issueId=' + c.id, null, 409)
  for (const [mutate, code] of [
    [(r) => r.commits.reverse(), 409],
    [(r) => (r.ruleRevision = 'd'.repeat(64)), 409],
    [(r) => (r.repeat = 1), 422],
    [(r) => r.rows.pop(), 422],
    [(r) => (r.rows[1].value = { secret: sentinel }), 422],
  ]) {
    const body = measurement(job)
    mutate(body.reports[0])
    await f.runner('complete', body, code)
    await api(f, resolve(c, job), 409)
  }
  assert.equal((await f.runner('complete', measurement(job, observed, observed))).status, 'failed')
  assert.equal((await current(f)).pair.reason, 'invalid_fix')
  await api(f, resolve(c, job), 409)
  const upload = await f.action('import', { report: measurement(job).reports[0], ruleId: c.ruleId })
  await api(f, { ...resolve(c, job), jobId: upload.id }, 409)
  for (const [before, after, reason] of [
    [corrected, corrected, 'defect_missing'],
    [null, corrected, 'incomplete'],
    [observed, null, 'incomplete'],
    [{ writes: ['ignored', 'applied'] }, corrected, 'defect_missing'],
  ]) {
    const check = await reserve(f, c, 'verificar-' + String((await f.state()).usage))
    assert.equal((await f.runner('complete', measurement(check, before, after))).status, 'incomplete')
    assert.equal((await current(f)).pair.reason, reason)
    await api(f, resolve(c, check), 409)
  }
  const good = await reserve(f, c, 'primeira-boa')
  await f.runner('complete', measurement(good))
  const replacement = await reserve(f, c, 'medicao-nova')
  await api(f, resolve(c, good), 409)
  await f.runner('complete', measurement(replacement, observed, observed))
  await api(f, resolve(c, good), 409)
  assert.equal((await f.state()).openTotal, 1)
})

test('#56 · revalida a retenção, a regra e o projeto entre a reserva, a entrega e o encerramento', async (t) => {
  const f = await setup(t)
  const expire = (kind, id) =>
    f.api.store.tx(async (db) => {
      const source = await db.get(kind, f.scope, id)
      await db.put(kind, f.scope, id, { ...source, expiresAt: new Date(0).toISOString() }, 0)
    })
  const discarded = await reproduce(f)
  await f.discard(discarded.source)
  await api(f, promotion(discarded), 409)
  const { origin, c } = await prepare(f)
  const first = await reserve(f, c)
  await f.discard(origin.source)
  await f.runner('complete', measurement(first), 409)
  assert.equal((await f.state()).queueTotal, 0)
  assert.equal((await current(f)).sourceActive, false)
  await api(f, verify(c, 'fonte-descartada'), 409)
  const again = await promote(f, await reproduce(f))
  const second = await reserve(f, again, 'antes-de-vencer')
  await f.runner('complete', measurement(second))
  await expire('replaySource', again.incidentCase.sourceId)
  await api(f, resolve(again, second), 409)
  const newer = await promote(f, await reproduce(f))
  const third = await reserve(f, newer, 'nova-versao')
  await f.runner('complete', measurement(third))
  await f.action('settings', { spec: 'Outra especificação' })
  await api(f, resolve(newer, third), 409)
  await f.action('settings', { spec: '' })
  await f.action('decide', { ruleId: newer.ruleId, status: 'archived' })
  await api(f, resolve(newer, third), 409)
  const other = await promote(f, await reproduce(f, late()))
  await approve(f, other)
  const fourth = await reserve(f, other, 'incidente-expirado')
  await f.runner('complete', measurement(fourth))
  await expire('incident', f.incident.id)
  await api(f, resolve(other, fourth), 409)
  assert.equal((await f.state()).openTotal, 2)
})

test('#56 · painel mostra o tempo, a versão, a revisão e o motivo de inconclusão até a prova final', async (t) => {
  const f = await setup(t)
  const origin = await reproduce(f)
  const view = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  const { q, w } = view
  q('[data-act=promoteIncident]').click()
  const form = q('form[data-action="incident-case"]')
  assert.equal(form.elements.confirmed.checked, false)
  assert.equal(form.elements.revision.value, origin.source.revision)
  form.elements.broken.value = bad
  form.elements.confirmed.checked = true
  form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('[data-act=reviewIncident]'))
  assert.match(q('#view').textContent, /Tempo até a reprodução/)
  q('[data-act=reviewIncident]').click()
  await until(() => q('[data-act=approve]'))
  q('[data-act=approve]').click()
  q('form[data-action=approve]').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => q('#view').textContent.includes('Aprovada'))
  const panel = await openPanel(t, f.root, f.owner, f.root + '/#execucoes')
  panel.q('[data-act=verifyIncident]').click()
  const verifyForm = panel.q('form[data-action="incident-case"]')
  verifyForm.elements.fix.value = fix
  verifyForm.dispatchEvent(new panel.w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => !panel.q('dialog').open)
  const job = await f.runner('claim', verifier)
  await f.runner('complete', measurement(job, corrected, corrected))
  const held = await openPanel(t, f.root, f.owner, f.root + '/#execucoes')
  assert.match(held.q('#view').textContent, /defeito não foi reproduzido/i)
  assert.equal(held.q('[data-act=resolveIncident]'), null)
  const c = await current(f)
  const next = await reserve(f, c, 'painel-56')
  await f.runner('complete', measurement(next))
  const passing = await openPanel(t, f.root, f.owner, f.root + '/#execucoes')
  passing.q('[data-act=resolveIncident]').click()
  const close = passing.q('form[data-action="incident-case"]')
  close.dispatchEvent(new passing.w.Event('submit', { bubbles: true, cancelable: true }))
  await until(() => passing.q('#view').textContent.includes('Resolvida'))
  assert.equal((await f.state()).openTotal, 0)
})

test('#56 · redução remove operações irrelevantes e preserva a dependência que produz o valor divergente', async (t) => {
  const f = await setup(t)
  const plan = fixed()
  const { up, down } = plan.migrations[0]
  up.unshift({ op: 'add', table: 't1', column: 'c3', value: 780589 })
  up.push({ op: 'set', table: 't1', column: 'c2', value: 987654 })
  down.push({ op: 'drop', table: 't1', column: 'c3' })
  const mismatch = { ...clean, probe: 'mismatch' }
  const source = await reproduce(f, plan, [mismatch, mismatch])
  const c = await promote(f, source)
  const { input } = await approve(f, c)
  assert.deepEqual(
    input.steps.map((s) => s.slice(1, 4)),
    [
      ['up', 'add', 'c2'],
      ['up', 'set', 'c2'],
    ],
  )
  assert.doesNotMatch(JSON.stringify(input), /780589|915743|987654|c3/)
})

test('#56 · descartar ou vencer uma fonte em uso invalida a renovação e uma prova anterior não reabre o caso', async (t) => {
  const f = await setup(t)
  const { c } = await prepare(f)
  const earlier = await reproduce(f)
  const accepted = await reserve(f, c)
  await f.runner('complete', measurement(accepted))
  await api(f, resolve(c, accepted))
  await api(f, promotion(earlier), 409)
  const fresh = await reproduce(f)
  const reopened = await promote(f, fresh)
  const reserved = await reserve(f, reopened, 'reserva-vencendo')
  await f.api.store.tx(async (db) => {
    const s = await db.get('replaySource', f.scope, fresh.source.id)
    await db.put('replaySource', f.scope, s.id, { ...s, expiresAt: new Date(0).toISOString() }, 0)
  })
  await f.runner('extend', { id: reserved.id, lease: reserved.lease }, 409)
  await f.runner('complete', measurement(reserved), 409)
  await f.page()
  assert.equal((await current(f)).pair.status, 'canceled')
  assert.equal((await f.state()).openTotal, 1)
})

test('#56 · vincula o deploy indexado e reconfere o escopo da medição no encerramento', async (t) => {
  const f = await setup(t)
  await f.api.store.tx(async (db) => {
    const incident = await db.get('incident', f.scope, f.incident.id)
    await db.put(
      'incident',
      f.scope,
      incident.id,
      { ...incident, deploy: bad },
      Date.parse(incident.observedAt),
    )
  })
  const source = await reproduce(f)
  await api(f, promotion(source, 'd'.repeat(40)), 409)
  const c = await promote(f, source)
  await approve(f, c)
  const reserved = await reserve(f, c)
  await f.runner('complete', measurement(reserved))
  const { pair } = await current(f)
  await f.api.store.tx(async (db) => {
    const run = await db.get('run', f.p.id, pair.runId)
    run.scope.participants[0].sha = 'e'.repeat(40)
    await db.put('run', f.p.id, run.id, run)
  })
  await api(f, resolve(c, reserved), 409)
  assert.equal((await f.state()).openTotal, 1)
})
