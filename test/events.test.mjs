import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { mountLab } from '../web/app.mjs'
import { createRepo } from '../example/build.mjs'
import { scanBatch } from '../lib/runner.mjs'
import { analyze, orderAnalysis, validate } from '../lib/matrix.mjs'
import { matches, readMeasurement, validateContract } from '../lib/measurement.mjs'
import { judgeCheck } from '../platform/check-results.mjs'
import { contractOf, eligibility } from '../platform/evidence.mjs'
import { reportOf } from '../platform/projects.mjs'
import { site } from './helpers.mjs'
import { client } from './mcp-client.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const contract = { version: 2, type: 'events' }
const steps = [
  { name: 'start', id: 'order', from: 'idle', to: 'open' },
  { name: 'audit' },
  { name: 'retry', id: 'order', min: 0, max: 1, after: [{ event: 'start' }] },
  { name: 'done', id: 'order', from: 'open', to: 'closed', after: [{ event: 'start', withinMs: 50 }] },
  { name: 'cancel', max: 0 },
]
const policy = { clock: 'relative-ms', ids: 'alias', order: 'partial', steps }
const definition = {
  name: 'Confirmar pedido',
  unit: 'ms',
  input: { mode: 'synthetic' },
  contract,
  expected: policy,
}
const ruleRevision = contractOf(definition)
const trace = (...events) => ({ complete: true, events })
const start = {
  name: 'start',
  at: 1000,
  id: 'SECRET-raw',
  from: 'idle',
  to: 'open',
  payload: { email: 'SECRET@example.invalid' },
}
const audit = { name: 'audit', at: 1000 }
const retry = { name: 'retry', at: 1020, id: start.id }
const done = { name: 'done', at: 1050, id: start.id, from: 'open', to: 'closed' }
const reference = trace(start, audit, done)
const reversed = trace({ ...done, at: 1000 }, audit, { ...start, at: 1050 })
const late = trace(start, audit, retry, { ...done, at: 1051 })
const matrix = (observed, expected = policy) => ({
  format: 'counter/2',
  rule: definition.name,
  unit: definition.unit,
  contract,
  expected,
  ruleRevision: contractOf({ ...definition, expected }),
  branches: ['stream'],
  rows: [
    { mask: 0, value: reference },
    { mask: 1, value: observed },
  ],
})
const envelope = (value) => JSON.stringify({ version: 2, ruleRevision, value })
function failure(value, reason, positions, expected = policy) {
  const result = analyze(matrix(value, expected))
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.minimal, [1])
  assert.equal(result.rollout.failed, 1)
  const [first] = result.deviations
  assert.equal(first.mask, 1)
  assert.equal(first.reason, reason)
  assert.deepEqual(first.positions, positions)
  assert.doesNotMatch(JSON.stringify(result), /SECRET|payload/)
  return first
}

test('#49 · sequências de eventos removem dados privados e aplicam o prazo ao prefixo medido', () => {
  const commits = ['a'.repeat(40), 'b'.repeat(40)]
  const steps = [reference, late].map((value, mask) => ({
    mask, value, source: commits[mask], commit: commits[mask], tree: 'c'.repeat(40),
  }))
  const report = reportOf({
    ...matrix(reference), commits, sequences: [{ order: 'A', elapsedMs: 2, steps }],
  })
  assert.doesNotMatch(JSON.stringify(report.sequences), /SECRET|payload/)
  assert.deepEqual(reportOf(report), report)
  const [sequence] = orderAnalysis(report).executed
  assert.equal(sequence.simulated, 'passed')
  assert.equal(sequence.status, 'failed')
  assert.equal(sequence.steps[1].different, true)
})

test('#50 · eventos de uma reversão usam o contrato original e preservam apenas a evidência sanitizada', () => {
  const commits = ['a'.repeat(40), 'b'.repeat(40)]
  const steps = commits.map((source, mask) => ({
    mask,
    source,
    commit: source,
    tree: 'c'.repeat(40),
    value: reference,
  }))
  const revert = { mask: 0, target: commits[1], commit: 'd'.repeat(40), tree: steps[0].tree, value: late }
  const rollbacks = [{ order: 'A', elapsedMs: 1, steps: [revert] }]
  const report = reportOf({
    ...matrix(reference),
    commits,
    sequences: [{ order: 'A', elapsedMs: 2, steps, rollbacks }],
  })
  assert.doesNotMatch(JSON.stringify(report), /SECRET|payload/)
  assert.deepEqual(reportOf(report), report)
  const [plan] = orderAnalysis(report).plans
  assert.equal(plan.delivery.status, 'passed')
  assert.equal(plan.status, 'failed')
  assert.equal(plan.steps[0].different, true)
  assert.equal(plan.steps[0].reopened, true)
})
test('#41 · o relógio é relativo, os IDs são locais e somente a ordem aprovada pode variar', () => {
  const r = reportOf(matrix(trace(audit, start, done)))
  assert.equal(analyze(r).status, 'passed')
  assert.deepEqual(
    r.rows[1].value.events.map((e) => e.at),
    [0, 0, 50],
  )
  assert.equal(r.rows[1].value.events[1].id, r.rows[1].value.events[2].id)
  assert.doesNotMatch(JSON.stringify(r), /SECRET|payload/)
  assert.deepEqual(reportOf(r), r)
  assert.equal(failure(reversed, 'order', [1, 3]).index, 1)
  failure(trace(audit, start, done), 'order', [1, 2], { ...policy, order: 'strict' })
  assert.notEqual(contractOf({ ...definition, expected: { ...policy, order: 'strict' } }), ruleRevision)
})

test('#41 · o prazo inclui o limite e a retentativa não reinicia o relógio', () => {
  assert.equal(analyze(matrix(trace(start, audit, retry, done))).status, 'passed')
  const delta = failure(late, 'deadline', [1, 4])
  assert.match(delta.expected, /50 ms/)
  assert.match(delta.observed, /51 ms/)
  failure(trace(start, audit, retry, { ...retry, at: 1021 }, done), 'duplicate', [3, 4])
  failure(trace(start, audit, { name: 'cancel', at: 1005 }, done), 'forbidden', [3])
  const two = trace(start, audit, retry, retry, { ...done, at: 1051 })
  assert.equal(failure(two, 'duplicate', [3, 4]).index, 4)
})

test('#41 · transições e correlação usam o fluxo correto sem expor dados observados', () => {
  const wrong = failure(trace(start, audit, { ...done, to: 'SECRET-state' }), 'transition', [3])
  assert.match(wrong.expected, /open.*closed/)
  failure(trace(start, audit, { ...done, id: 'SECRET-other' }), 'identity', [1, 3])
  failure(trace(start, audit, { name: 'SECRET-unknown', at: 1022 }, done), 'unexpected', [3])
  const independent = { ...policy, steps: [steps[0], { name: 'audit', id: 'other' }, ...steps.slice(2)] }
  const report = matrix(trace(start, { ...audit, id: start.id }, done), independent)
  report.rows[0].value = trace(start, { ...audit, id: 'different' }, done)
  assert.equal(analyze(report).deviations[0].reason, 'identity')
})

test('#41 · falta obrigatória bloqueia o Check e captura parcial permanece inconclusiva', () => {
  const missing = trace(start, audit)
  const first = failure(missing, 'missing', [])
  assert.equal(first.event, 'done')
  const summary = analyze(matrix(missing))
  for (const checkScope of ['individual', 'batch'])
    assert.equal(judgeCheck(summary, { pr: 7, heads: [{ pr: 7 }], policy: { checkScope } }).blocked, true)
  for (const partial of [
    { events: [] },
    { complete: false, events: [start] },
    trace({ ...start, at: null }),
    trace(start, { ...done, id: undefined }),
  ]) {
    assert.throws(() => readMeasurement(envelope(partial), matrix(reference)), { code: 'missing_value' })
    assert.throws(() => reportOf(matrix(partial)), { status: 422 })
  }
  assert.throws(
    () => readMeasurement(envelope(trace(start, { ...audit, at: 999 }, done)), matrix(reference)),
    { code: 'invalid_output' },
  )
  const unknown = matrix(missing)
  unknown.rows[1] = { mask: 1, value: null, error: 'missing_value' }
  assert.equal(analyze(unknown).status, 'incomplete')
})

test('#41 · uma política inválida não pode enfraquecer a regra aprovada', () => {
  validateContract(contract, policy)
  for (const change of [
    { clock: 'wall' },
    { ids: 'plain' },
    { order: 'any' },
    { skipMissing: true },
    { steps: [] },
    { steps: [{ name: 'ignored', min: 0 }] },
    { steps: [steps[0], steps[0]] },
    {
      steps: [
        { name: 'x', after: [{ event: 'y' }] },
        { name: 'y', after: [{ event: 'x' }] },
      ],
    },
    { steps: [{ name: 'x', min: 2, max: 1 }] },
    { steps: [{ name: 'x', to: 'bad' }] },
    { steps: [steps[0], { ...steps[3], from: 'idle' }] },
    { steps: [steps[0], { ...steps[3], after: [{ event: 'start', withinMs: -1 }] }] },
    { steps: [steps[0], { ...steps[3], after: [{ event: 'start', withinMs: 1.5 }] }] },
    { steps: [{ name: 'x', payload: 'SECRET' }] },
  ])
    assert.throws(() => validateContract(contract, { ...policy, ...change }))
  assert.throws(() => validateContract({ ...contract, paths: [{ path: '/steps' }] }, policy))
})

test('#41 · repetições toleram novos IDs, origem do relógio e concorrência permitida, preservando instabilidade real', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'counter-events-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  createRepo(repo)
  function measure(a, b) {
    let i = 0
    return { ...definition, rule: definition.name, ruleRevision, measure: () => envelope(i++ % 2 ? b : a) }
  }
  const shifted = trace(...[audit, start, done].map((e) => ({ ...e, at: e.at + 7000, id: 'SECRET-new' })))
  const [ok, unstable, partial, order] = scanBatch({
    repo,
    base: 'main',
    branches: ['stream'],
    repeat: 2,
    rules: [
      measure(reference, shifted),
      measure(reference, late),
      measure({ complete: false }, reference),
      measure(reference, reversed),
    ],
  })
  assert.equal(analyze(ok).status, 'passed')
  assert.doesNotMatch(JSON.stringify(ok), /SECRET/)
  assert.equal(unstable.rows[0].error, 'unstable')
  assert.equal(order.rows[0].error, 'unstable')
  assert.equal(partial.rows[0].error, 'missing_value')
})

test('#41 · a API recalcula o desvio, exige a política aprovada e não encerra caso com prova incompleta', async (t) => {
  const { action, state, owner, p, root } = await site(t)
  const draft = await action('rule', definition)
  const ruleId = draft.id
  await action('decide', { ruleId, status: 'approved' })
  const m = client(root, (await action('mcpkey')).key)
  await m.init()
  const [published] = (await m.tool('consultar_projeto')).rules
  assert.deepEqual(published.expected, policy)
  assert.equal(published.ruleRevision, ruleRevision)
  const upload = (report, status) => action('import', { ruleId, report }, status)
  const bad = await upload({ ...matrix(late), deviations: [], status: 'passed' })
  assert.equal(bad.summary.status, 'failed')
  const issue = (await state()).analysis[0]
  const saved = await owner.request('run?p=' + p.id + '&id=' + bad.id)
  assert.doesNotMatch(JSON.stringify([saved, await state()]), /SECRET|payload/)
  assert.equal(analyze(saved.report).deviations[0].reason, 'deadline')
  const changed = matrix(late, {
    ...policy,
    steps: steps.map((s) => (s.name === 'done' ? { ...s, after: [{ event: 'start', withinMs: 99 }] } : s)),
  })
  await upload({ ...changed, ruleRevision }, 409)
  const missing = await upload(matrix(trace(start, audit)))
  const pending = (await state()).analysis.find((i) => i.id === issue.id)
  await action('regression', { action: 'resolve', issueId: issue.id, runId: missing.id }, 409)
  const good = await upload(matrix(reference))
  assert.equal(eligibility(pending, good, { ...draft, status: 'approved' }), null)
  await action('regression', { action: 'resolve', issueId: issue.id, runId: good.id })
})

test('#41 · a revisão redigida destaca só o par mínimo e separa eventos das ordens simuladas', async (t) => {
  const { action, owner, root, p } = await site(t)
  const { id: ruleId } = await action('rule', definition)
  await action('decide', { ruleId, status: 'approved' })
  const bad = await action('import', { ruleId, report: matrix(late) })
  const { q } = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + bad.id)
  await until(() => q('.event-difference'))
  const diff = q('.event-difference')
  assert.match(diff.textContent, /Primeiro desvio/)
  assert.match(diff.textContent, /50 ms/)
  assert.match(diff.textContent, /51 ms/)
  assert.deepEqual(
    [...diff.querySelectorAll('li')].map((e) => e.dataset.position),
    ['1', '4'],
  )
  assert.doesNotMatch(diff.textContent, /retry|audit/)
  assert.doesNotMatch(q('#dialog').textContent, /SECRET|Sem replay de eventos/)
})

test('#41 · a reserva aguarda suporte ao perfil de eventos sem gastar tentativas', async (t) => {
  const { owner, action, state } = await site(t)
  const { id: ruleId } = await action('rule', definition)
  await action('decide', { ruleId, status: 'approved' })
  const { key } = await action('key')
  const claim = (profiles) =>
    owner.request('runner/claim', { protocol: 1, contracts: [2], profiles }, 200, {
      authorization: 'Bearer ' + key,
    })
  await action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
  assert.equal((await claim([])).incompatible, true)
  assert.equal((await state()).jobs[0].attempts, 0)
  const job = await claim(['events'])
  assert.equal(job.rules[0].ruleRevision, ruleRevision)
})

test('#41 · editor cria e reabre a política sem alterar a ordem e o prazo', async (t) => {
  const { root, owner, state } = await site(t)
  const { w, q } = await openPanel(t, root, owner, root + '/#regras')
  q('[data-act="rule"]').click()
  const form = q('dialog form')
  const set = (name, value) => {
    const f = form.elements.namedItem(name)
    f.value = value
    f.dispatchEvent(new w.Event('input', { bubbles: true }))
  }
  set('name', definition.name)
  set('input', JSON.stringify(definition.input))
  set('unit', 'ms')
  set('measurementType', 'events')
  assert.equal(form.elements.namedItem('measurementType').value, 'events')
  set('expected', JSON.stringify({ ...policy, steps: [] }))
  assert.equal(form.checkValidity(), false)
  set('expected', JSON.stringify(policy))
  assert.ok(form.checkValidity())
  form.requestSubmit()
  await until(() => q('#rule-detail')?.textContent.includes(ruleRevision))
  assert.deepEqual((await state()).rules[0].expected, policy)
  q('#rule-detail [data-act="rule"]').click()
  assert.equal(q('dialog [name="measurementType"]').value, 'events')
  assert.deepEqual(JSON.parse(q('dialog [name="expected"]').value), policy)
})

test('#41 · todas as permutações do grafo respeitam as duas dependências mesmo com timestamps iguais', () => {
  const dag = {
    ...policy,
    steps: [
      { name: 'a' },
      { name: 'b' },
      { name: 'c', after: [{ event: 'a', withinMs: 0 }, { event: 'b' }] },
      { name: 'd', after: [{ event: 'a' }] },
    ],
  }
  function permutations(names) {
    if (!names.length) return [[]]
    return names.flatMap((n) => permutations(names.filter((k) => k !== n)).map((rest) => [n, ...rest]))
  }
  const sample = (names) => trace(...names.map((name) => ({ name, at: 100 })))
  const report = matrix(null, dag)
  report.rows[0].value = sample(['a', 'b', 'c', 'd'])
  const orders = permutations(['a', 'b', 'c', 'd'])
  assert.equal(orders.length, 24)
  for (const names of orders) {
    report.rows[1].value = sample(names)
    const pass =
      names.indexOf('a') < names.indexOf('c') &&
      names.indexOf('a') < names.indexOf('d') &&
      names.indexOf('b') < names.indexOf('c')
    assert.equal(analyze(report).status, pass ? 'passed' : 'failed', names.join(','))
  }
  report.rows[1].value = sample(['a', 'b', 'd', 'c'])
  report.rows[1].value.events[3].at++
  assert.equal(analyze(report).deviations[0].reason, 'deadline')
})

test('#41 · uma retentativa permitida não pode ocorrer depois da confirmação ou renovar o prazo', () => {
  const capped = {
    ...policy,
    steps: [
      { name: 'send', max: 2 },
      { name: 'ack', after: [{ event: 'send', withinMs: 50 }] },
    ],
  }
  const send = { name: 'send', at: 0 },
    ack = { name: 'ack', at: 50 }
  const report = matrix(trace(send, { ...send, at: 40 }, ack), capped)
  report.rows[0].value = trace(send, ack)
  assert.equal(analyze(report).status, 'passed')
  report.rows[1].value.events[2] = { ...ack, at: 51 }
  assert.equal(analyze(report).deviations[0].reason, 'deadline')
  report.rows[1].value = trace(send, ack, { ...send, at: 60 })
  assert.deepEqual(analyze(report).deviations[0].positions, [2, 3])
  report.rows[1].value = trace({ name: 'send', at: 10 }, { ...send, at: 15 }, { ...send, at: 20 }, ack)
  assert.deepEqual(analyze(report).deviations[0].positions, [1, 2, 3])
})

test('#41 · comparação direta não aceita uma captura marcada como incompleta e o limite nunca trunca', () => {
  assert.equal(matches({ ...reference, complete: false }, definition), false)
  assert.equal(matches(trace({ ...start, at: NaN }, audit, done), definition), false)
  const tooLong = trace(...Array.from({ length: 25 }, () => audit))
  assert.throws(() => readMeasurement(envelope(tooLong), matrix(reference)), { code: 'output_limit' })
})

test('#41 · laboratório local explica o prazo na combinação selecionada sem dados brutos', (t) => {
  const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'))
  t.after(() => dom.window.close())
  const doc = dom.window.document
  const close = mountLab(doc, [], matrix(late))
  t.after(close)
  const graph = () => doc.querySelector('#graph').textContent
  assert.match(graph(), /50 ms/)
  assert.match(graph(), /51 ms/)
  assert.doesNotMatch(doc.body.textContent, /SECRET/)
  doc.querySelector('.cell[data-mask="0"]').click()
  assert.doesNotMatch(graph(), /51 ms/)
})

test('#41 · reexportar uma captura só preserva metadados de medição e rótulos permitidos', () => {
  const input = matrix(trace(start, audit, { ...done, to: 'SECRET-state' }))
  input.debug = 'SECRET-debug'
  input.rows[0].log = 'SECRET-log'
  input.rows[1].value.notes = 'SECRET-notes'
  const clean = validate(input)
  assert.doesNotMatch(JSON.stringify(clean), /SECRET|payload/)
  assert.equal(clean.rows[1].value.events[2].to, '?')
  assert.deepEqual(validate(clean), clean)
  assert.equal(analyze(clean).deviations[0].reason, 'transition')
})

test('#47 · a sequência Git de eventos não apaga o plano nem completa as lacunas da amostra', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'counter-events-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  createRepo(repo)
  const [report] = scanBatch({
    repo,
    base: 'main',
    branches: ['stream', 'router', 'ledger', 'batch'],
    coverage: { mode: 'pairs', limit: 12, seed: 17 },
    orders: ['ABCD'],
    rules: [{ ...definition, rule: definition.name, ruleRevision, measure: () => envelope(reference) }],
  })
  assert.equal(orderAnalysis(report).executed[0].status, 'passed')
  assert.equal(analyze(report).status, 'incomplete')
  assert.equal(report.coverage?.mode, 'pairs')
  assert.deepEqual(report.coverage.gaps, [7, 11, 13, 14])
  assert.equal(report.coverage.requiresRerun, true)
  assert.doesNotMatch(JSON.stringify(report), /SECRET|payload/)
})
