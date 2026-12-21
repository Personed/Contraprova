import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { mountLab } from '../web/app.mjs'
import { createRepo } from '../example/build.mjs'
import { scanBatch } from '../lib/runner.mjs'
import { analyze, validate, rollout } from '../lib/matrix.mjs'
import { matches, readMeasurement, validateContract } from '../lib/measurement.mjs'
import { judgeCheck } from '../platform/check-results.mjs'
import { contractOf } from '../platform/evidence.mjs'
import { reportOf } from '../platform/projects.mjs'
import { site } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { performanceRule, visualRule, times, timing, frame, shifted } from './profile-fixtures.mjs'

const base = timing(times(9))
const ok = frame(visualRule.expected.reference)
const slow = timing(times(14))
function matrix(rule, before, after, repeat = 1) {
  const { name, unit, contract, expected } = rule
  return {
    format: 'counter/2',
    rule: name,
    unit,
    contract,
    expected,
    ruleRevision: contractOf(rule),
    repeat,
    branches: ['stream'],
    rows: [
      { mask: 0, value: before },
      { mask: 1, value: after },
    ],
  }
}
const perf = (after, before = base, repeat = 1) => matrix(performanceRule, before, after, repeat)
const visual = (after) => matrix(visualRule, ok, after, 2)
function uncertain(r, reason) {
  const s = analyze(r)
  assert.equal(s.status, 'incomplete')
  assert.equal(s.comparison, 'unknown')
  assert.equal(s.metrics[1].reason, reason)
  assert.deepEqual(s.unknown, [1])
  assert.deepEqual(s.failed, [])
  assert.equal(s.finalPassed, false)
  assert.equal(s.rollout.unknown, 1)
  assert.equal(rollout(r.rows, r.expected, 1, r.contract).unknown, 1)
  assert.equal(matches(r.rows[1].value, r), false)
  for (const checkScope of ['individual', 'batch'])
    assert.ok(judgeCheck(s, { pr: 1, heads: [{ pr: 1 }], policy: { checkScope } }).blocked)
}

test('#42 · exclui aquecimento só do cálculo, usa posto superior e inclui o limite de p95', () => {
  const measured = timing([500, 11, ...Array(18).fill(10), 9])
  const passing = analyze(perf(measured))
  assert.equal(passing.status, 'passed')
  const m = passing.metrics[1]
  assert.equal(m.samples, 20)
  assert.equal(m.costMs, 700)
  assert.equal(m.spreadPct, 20)
  assert.deepEqual([m.p50, m.p95, m.p99, m.value], [10, 10, 11, 10])
  const bad = analyze(perf(slow))
  assert.equal(bad.comparison, 'regression')
  assert.equal(bad.metrics[0].value, 9)
  assert.equal(bad.metrics[1].value, 14)
  assert.deepEqual(bad.minimal, [1])
  assert.equal(analyze(perf(base, slow)).comparison, 'base-failed-final-passed')
  for (const [percentile, status] of [
    [50, 'passed'],
    [99, 'failed'],
  ]) {
    const policy = { ...performanceRule, expected: { ...performanceRule.expected, percentile } }
    assert.equal(analyze(matrix(policy, base, measured)).status, status)
  }
})

test('#42 · não somar amostras curtas nem aprovar ruído, desacordo ou ambientes diferentes', () => {
  const two = timing(times(9), times(9))
  uncertain(perf(timing(times(9, 4), times(9, 4)), two, 2), 'insufficient_samples')
  uncertain(perf(timing([100, 9, 9, 9, 9, 90])), 'unstable')
  uncertain(perf(timing(times(10), times(10.001)), two, 2), 'unstable')
  uncertain(perf(timing(times(6), times(9)), two, 2), 'unstable')
  for (const key of ['platform', 'runtime', 'machine']) {
    const changed = { ...base, environment: { ...base.environment, [key]: 'other-1' } }
    uncertain(perf(changed), 'environment_mismatch')
    const badBase = analyze(perf(slow, changed))
    assert.equal(badBase.status, 'unknown-base')
    assert.deepEqual(badBase.minimal, [])
  }
  assert.equal(analyze(perf(timing(times(9), times(9.1)), two, 2)).status, 'passed')
  assert.equal(analyze(perf(timing(times(13), times(14)), two, 2)).metrics[1].value, 14)
})

test('#42 · movimento de layout, tolerância RGB e máscara antes da persistência', () => {
  const near = frame('eef000000fff000abc')
  assert.equal(analyze(visual(near)).status, 'passed')
  const r = visual(frame(shifted))
  r.debug = 'SECRET'
  r.rows[1].notes = 'SECRET'
  const normalized = validate(r)
  assert.doesNotMatch(JSON.stringify(normalized), /SECRET|abc/)
  assert.deepEqual(reportOf(normalized), normalized)
  const s = analyze(normalized)
  assert.equal(s.status, 'failed')
  assert.deepEqual(s.minimal, [1])
  assert.equal(s.metrics[1].value, 4)
  assert.equal(s.metrics[1].compared, 5)
  assert.equal(s.metrics[1].costMs, 11)
  assert.deepEqual(s.metrics[1].bounds, { x: 0, y: 0, width: 2, height: 2 })
  const tolerant = { ...visualRule, expected: { ...visualRule.expected, maxChanged: 4 } }
  assert.equal(analyze(matrix(tolerant, ok, frame(shifted), 2)).status, 'passed')
  const raw = frame(shifted, [5])
  assert.doesNotMatch(
    JSON.stringify(
      readMeasurement(JSON.stringify({ version: 2, ruleRevision: r.ruleRevision, value: raw }), r),
    ),
    /abc/,
  )
})

test('#42 · a captura depende de plataforma, navegador, escala, fontes e repetição', () => {
  for (const change of [
    { platform: 'win32-x64' },
    { browser: 'chromium-141.0.1.0' },
    { scale: 2 },
    { fonts: 'b'.repeat(64) },
  ])
    uncertain(
      visual({ ...frame(shifted), environment: { ...ok.environment, ...change } }),
      'environment_mismatch',
    )
  const single = frame(shifted, [1])
  const s = analyze(matrix(visualRule, frame(ok.pixels, [2]), single))
  assert.equal(s.status, 'unknown-base')
  assert.equal(s.metrics[1].reason, 'insufficient_samples')
  assert.equal(matches(single, visualRule), false)
})

test('#42 · rejeita referências expostas, políticas frouxas, saídas inventadas e repetições incompatíveis', () => {
  for (const [rule, changes] of [
    [
      performanceRule,
      [
        { warmup: -1 },
        { percentile: 90 },
        { minSamples: 1 },
        { budgetMs: 0 },
        { maxSpreadPct: -1 },
        { environment: {} },
        { skip: true },
      ],
    ],
    [
      visualRule,
      [
        { width: 2 },
        { reference: shifted },
        { threshold: 15 },
        { maxChanged: 5 },
        { minSamples: 1 },
        { masks: [{ x: 0, y: 0, width: 3, height: 2 }] },
        { masks: [{ x: 3, y: 0, width: 1, height: 1 }] },
        { environment: { ...ok.environment, browser: 'latest' } },
        { environment: { ...ok.environment, fonts: 'system' } },
      ],
    ],
  ]) {
    validateContract(rule.contract, rule.expected)
    for (const patch of changes)
      assert.throws(() => validateContract(rule.contract, { ...rule.expected, ...patch }))
    assert.throws(() => validateContract({ ...rule.contract, paths: [{ path: '/x' }] }, rule.expected))
  }
  for (const r of [
    perf(timing([1, -1])),
    perf(timing([1, 0])),
    perf({ ...slow, passed: true }),
    perf(base, base, 2),
    visual(frame('invalid')),
    visual(frame(shifted, [1])),
  ])
    assert.throws(() => reportOf(r), { status: 422 })
})

test('#42 · Git real distingue latência variável, instabilidade e mudanças só na máscara', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'counter-profiles-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  createRepo(repo)
  function probe(rule, a, b) {
    let i = 0
    const ruleRevision = contractOf(rule)
    return {
      ...rule,
      rule: rule.name,
      ruleRevision,
      measure: () => JSON.stringify({ version: 2, ruleRevision, value: i++ % 2 ? b : a }),
    }
  }
  const first = frame(ok.pixels, [7])
  const [noise, masked, flicker, env, spoof] = scanBatch({
    repo,
    base: 'main',
    branches: ['stream'],
    repeat: 2,
    rules: [
      probe(performanceRule, base, timing(times(9.2))),
      probe(visualRule, first, frame(ok.pixels.slice(0, -3) + 'abc', [8])),
      probe(visualRule, first, frame(shifted, [8])),
      probe(performanceRule, base, { ...base, environment: { ...base.environment, platform: 'win32-x64' } }),
      probe(visualRule, ok, ok),
    ],
  })
  assert.equal(analyze(noise).status, 'passed')
  assert.equal(analyze(noise).metrics[1].samples, 10)
  assert.equal(analyze(masked).status, 'passed')
  assert.equal(analyze(masked).metrics[1].costMs, 15)
  // O marcador RGB "abc" também pode ocorrer nos SHAs dos commits de teste.
  assert.deepEqual(
    masked.rows,
    [0, 1].map((mask) => ({ mask, value: frame(ok.pixels, [7, 8]) })),
  )
  assert.equal(flicker.rows[1].error, 'unstable')
  assert.equal(env.rows[1].error, 'environment_mismatch')
  assert.equal(spoof.rows[1].error, 'invalid_output')
})

async function approve(action, rule) {
  const draft = await action('rule', rule)
  await action('decide', { ruleId: draft.id, status: 'approved' })
  return draft.id
}
test('#42 · a API protege a referência aprovada e exige suporte do executor aos dois perfis', async (t) => {
  const { action, owner, state, p } = await site(t)
  const ruleId = await approve(action, visualRule)
  const r = visual(frame(shifted))
  const saved = await action('import', { ruleId, report: { ...r, status: 'passed', metrics: [] } })
  assert.equal(saved.summary.status, 'failed')
  const changed = { ...r, expected: { ...r.expected, reference: '000fff000000fff000' } }
  await action('import', { ruleId, report: changed }, 409)
  const stored = await owner.request('run?p=' + p.id + '&id=' + saved.id)
  assert.deepEqual(stored.report.expected, visualRule.expected)
  assert.doesNotMatch(JSON.stringify(stored.report), /abc/)
  const perfId = await approve(action, performanceRule)
  const partial = await action('import', { ruleId: perfId, report: perf(timing(times(8, 2))) })
  assert.equal(partial.summary.status, 'incomplete')
  const { key } = await action('key')
  const claim = (profiles) =>
    owner.request('runner/claim', { protocol: 1, contracts: [2], profiles }, 200, {
      authorization: 'Bearer ' + key,
    })
  await action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
  for (const profiles of [['events', 'performance'], ['visual']])
    assert.equal((await claim(profiles)).incompatible, true)
  assert.equal((await state()).jobs[0].attempts, 0)
  assert.equal((await claim(['performance', 'visual'])).rules.length, 2)
})

test('#42 · painel compara com a base, mostra custo e sinaliza instabilidade sem sugerir aprovação', async (t) => {
  const { action, root, owner, p } = await site(t)
  const ruleId = await approve(action, performanceRule)
  const report = perf(timing([100, 9, 9, 9, 9, 90]))
  const result = await action('import', { ruleId, report })
  const { q } = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + result.id)
  await until(() => q('.profile-review'))
  assert.match(q('.profile-review').textContent, /Base.*9 ms/s)
  assert.match(q('.profile-review').textContent, /p95/i)
  assert.match(q('.profile-review').textContent, /Custo.*226 ms/s)
  assert.match(q('.profile-review').textContent, /instável/i)
  assert.equal(q('.matrix-results tr[data-outcome="incomplete"]').hidden, false)
  assert.match(q('.trend').textContent, /Inconclusivo/)
})

test('#42 · editor oferece as políticas e a revisão visual identifica a região alterada', async (t) => {
  const { action, root, owner, p } = await site(t)
  const { q, w } = await openPanel(t, root, owner, root + '/#regras')
  q('[data-act="rule"]').click()
  const f = q('dialog form')
  for (const type of ['performance', 'visual']) {
    const field = f.elements.measurementType
    field.value = type
    field.dispatchEvent(new w.Event('input', { bubbles: true }))
    assert.equal(field.value, type)
    validateContract({ version: 2, type }, JSON.parse(f.elements.expected.value))
  }
  const ruleId = await approve(action, visualRule)
  const result = await action('import', { ruleId, report: visual(frame(shifted)) })
  const panel = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + result.id)
  await until(() => panel.q('.profile-review'))
  const review = panel.q('.profile-review')
  assert.match(review.textContent, /4 de 5/)
  assert.equal(review.querySelectorAll('svg').length, 3)
  assert.doesNotMatch(review.innerHTML, /abc/)
})

test('#42 · laboratório local mantém o diagnóstico ao alternar a combinação', (t) => {
  for (const r of [perf(slow), visual(frame(shifted)), perf(timing(times(9, 2)))]) {
    const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'))
    const doc = dom.window.document
    const close = mountLab(doc, [], r)
    t.after(() => {
      close()
      dom.window.close()
    })
    const details = () => doc.querySelector('#graph').textContent
    assert.match(details(), /Custo/)
    if (r.contract.type === 'visual') assert.match(details(), /4 de 5/)
    else if (r.rows[1].value === slow) assert.match(details(), /14 ms/)
    else assert.match(doc.querySelector('#status').textContent, /Inconclusivo/)
    doc.querySelector('.cell[data-mask="0"]').click()
    assert.match(doc.querySelector('#status').textContent, /Passou/)
  }
})

test('#42 · uma série curta mantém o mínimo pendente mesmo com a outra branch aprovada', () => {
  const r = perf(base)
  r.branches.push('router')
  r.rows.push({ mask: 3, value: slow }, { mask: 2, value: timing(times(9, 3)) })
  const s = analyze(r)
  assert.deepEqual(s.failed, [3])
  assert.deepEqual(s.unknown, [2])
  assert.deepEqual(s.minimal, [])
  assert.deepEqual(s.largest, [1])
  assert.deepEqual(s.pending, [{ mask: 3, missing: [{ mask: 2, error: 'insufficient_samples' }] }])
  assert.equal(matches(base, { ...r, repeat: 2 }), false)
})

test('#42 · ruído não encerra uma regressão e aprovar uma imagem nova preserva a referência histórica', async (t) => {
  const { action, state, owner, p } = await site(t)
  const ruleId = await approve(action, performanceRule)
  const upload = (report) => action('import', { ruleId, report })
  await upload(perf(slow))
  const issueId = (await state()).analysis[0].id
  const inconclusive = await upload(perf(timing([1, 8, 8, 8, 8, 14])))
  await action('regression', { action: 'resolve', issueId, runId: inconclusive.id }, 409)
  const proof = await upload(perf(base))
  await action('regression', { action: 'resolve', issueId, runId: proof.id })
  const original = await approve(action, visualRule)
  const saved = await action('import', { ruleId: original, report: visual(frame(shifted)) })
  const replacement = {
    ...visualRule,
    expected: { ...visualRule.expected, reference: '000fff000000fff000' },
    supersedes: original,
  }
  await approve(action, replacement)
  assert.equal((await state()).rules.find((r) => r.id === original).status, 'archived')
  const { report } = await owner.request('run?p=' + p.id + '&id=' + saved.id)
  assert.deepEqual(report.expected, visualRule.expected)
  assert.notEqual(report.ruleRevision, contractOf(replacement))
  assert.equal(analyze(report).status, 'failed')
})
