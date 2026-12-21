import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { JSDOM } from 'jsdom'
import { mountLab } from '../web/app.mjs'
import { createRepo } from '../example/build.mjs'
import { scanBatch } from '../lib/runner.mjs'
import { validate, analyze, rollout } from '../lib/matrix.mjs'
import { validateContract, readMeasurement, matches } from '../lib/measurement.mjs'
import { qualityStats, sampleFrame } from '../lib/quality.mjs'
import { reportOf } from '../platform/projects.mjs'
import { contractOf } from '../platform/evidence.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { site } from './helpers.mjs'

const latency = {
  environment: 'linux-x64-node24',
  warmup: 2,
  samples: 20,
  p50Us: 1000,
  p95Us: 1100,
  maxSpreadPct: 20,
}
const visual = {
  environment: {
    platform: 'linux-x64',
    browser: 'chromium-131.0',
    width: 400,
    height: 200,
    scale: 1,
    fonts: 'a'.repeat(64),
  },
  columns: 2,
  rows: 2,
  masks: [{ x: 1, y: 0, width: 1, height: 1 }],
  tolerance: 2,
  maxChanged: 0,
  pixels: 'ffffff000000000000ff8800',
}
const definition = (expected) => ({
  name: expected.pixels ? 'Posição' : 'Latência',
  unit: expected.pixels ? 'células' : 'µs',
  input: { example: true },
  expected,
  contract: { version: 2, type: expected.pixels ? 'visual' : 'latency' },
})
const series = (us, tail = us) => [99999, 88888, ...Array(18).fill(us), tail, tail + 10]
const timing = (...batches) => ({ environment: latency.environment, series: batches })
const frame = (pixels = visual.pixels) => ({ environment: visual.environment, pixels })
const base = timing(series(900, 1000))
function matrix(policy, observed, initial = policy.pixels ? frame() : base, repeat = 1) {
  const rule = definition(policy)
  return {
    format: 'counter/2',
    rule: rule.name,
    unit: rule.unit,
    expected: policy,
    ruleRevision: contractOf(rule),
    contract: rule.contract,
    branches: ['A'],
    repeat,
    rows: [
      { mask: 0, value: initial },
      { mask: 1, value: observed },
    ],
  }
}
function inconclusive(report, reason) {
  const checked = reportOf(report)
  assert.equal(analyze(report).status, 'incomplete')
  assert.deepEqual(checked.rows[1], { mask: 1, value: null, error: reason })
  assert.equal(analyze(checked).rollout.unknown, 1)
  assert.equal(rollout(report.rows, report.expected, 1, report.contract, report.repeat).unknown, 1)
}
test('#42 · aquecimento conta no custo, percentis pelo posto e limites inclusivos por ambiente', () => {
  const atBudget = timing(series(1000, 1100))
  const r = matrix(latency, atBudget)
  const stats = qualityStats(atBudget, r)
  assert.deepEqual(stats, {
    p50Us: 1000,
    p95Us: 1100,
    spreadPct: 10,
    unstable: false,
    costUs: 209097,
    count: 20,
    passed: true,
  })
  assert.equal(analyze(r).status, 'passed')
  for (const batch of [series(1000, 1101), series(1001), series(1600)]) {
    const failed = matrix(latency, timing(batch))
    assert.deepEqual(analyze(failed).minimal, [1])
    assert.equal(analyze(failed).comparison, 'regression')
    assert.ok(!matches(failed.rows[1].value, failed))
  }
  assert.equal(analyze(matrix(latency, base, timing(series(1600)))).status, 'failed-base')
  assert.equal(analyze(matrix(latency, base, { ...base, environment: 'macos-arm64' })).status, 'unknown-base')
})
test('#42 · ruído, divergência entre repetições, plataforma e séries curtas bloqueiam o veredito', () => {
  inconclusive(matrix(latency, { ...base, environment: 'win32-x64' }), 'environment_mismatch')
  inconclusive(matrix(latency, timing(series(900).slice(1))), 'insufficient_samples')
  inconclusive(matrix(latency, timing(series(900, 1081))), 'unstable')
  const repeated = timing(series(900), series(930))
  for (const value of [timing(series(1000), series(1001)), timing(series(700), series(990))])
    inconclusive(matrix(latency, value, repeated, 2), 'unstable')
  inconclusive(matrix(latency, base, repeated, 2), 'insufficient_samples')
  assert.equal(analyze(matrix(latency, repeated, repeated, 2)).status, 'passed')
  assert.throws(() => reportOf(matrix(latency, { ...base, passed: true })))
  assert.throws(() => reportOf(matrix(latency, timing(series(-1)))))
  assert.throws(() => reportOf(matrix(latency, repeated)))
  assert.throws(() =>
    validate({
      ...matrix(latency, base),
      rows: [
        { mask: 0, value: base },
        { mask: 1, value: null, error: ['unstable'] },
      ],
    }),
  )
  const row = matrix(latency, base)
  const unavailable = JSON.stringify({
    version: 2,
    ruleRevision: row.ruleRevision,
    error: 'environment_mismatch',
  })
  assert.throws(() => readMeasurement(unavailable, row), { code: 'environment_mismatch' })
  assert.throws(() => readMeasurement(unavailable, { ...row, contract: { version: 2, type: 'integer' } }), {
    code: 'invalid_output',
  })
  assert.throws(() => validate({ ...matrix(latency, base), repeat: 0 }))
})
test('#42 · deslocamento visual, tolerância, máscaras e cores removidas antes da reexportação', () => {
  const hidden = frame('fdfdfdabcdef000000ff8800')
  const clean = validate(matrix(visual, hidden))
  assert.doesNotMatch(JSON.stringify(clean), /abcdef/)
  assert.equal(analyze(clean).status, 'passed')
  const shifted = frame('000000abcdefffffffff8800')
  const diff = matrix(visual, shifted)
  assert.deepEqual(qualityStats(shifted, diff), { visible: 3, changed: [0, 2], passed: false })
  assert.deepEqual(analyze(diff).minimal, [1])
  assert.equal(analyze(matrix({ ...visual, maxChanged: 2 }, shifted)).status, 'passed')
  assert.throws(() => reportOf(matrix(visual, frame('000000'))))
  const data = Uint8Array.from([255, 255, 255, 255, 1, 2, 3, 255, 0, 0, 0, 255, 255, 136, 0, 255])
  assert.throws(() => sampleFrame(data, 2, 2, visual), { code: 'environment_mismatch' })
  const tiny = { ...visual, environment: { ...visual.environment, width: 2, height: 2 } }
  assert.equal(sampleFrame(data, 2, 2, tiny), visual.pixels)
  for (const change of [
    { platform: 'win32' },
    { browser: 'chromium-132.1' },
    { scale: 2 },
    { fonts: 'b'.repeat(64) },
    { width: 450 },
    { height: 240 },
  ]) {
    inconclusive(
      matrix(visual, { ...hidden, environment: { ...visual.environment, ...change } }),
      'environment_mismatch',
    )
  }
})
test('#42 · valida políticas, máscara total, anexos e limites do protocolo', () => {
  for (const change of [
    { warmup: 0 },
    { samples: 19 },
    { p95Us: 999 },
    { p50Us: -1 },
    { maxSpreadPct: 101 },
    { environment: 'path/data' },
  ])
    assert.throws(() => validateContract(definition(latency).contract, { ...latency, ...change }))
  for (const change of [
    { columns: 100 },
    { pixels: 'f'.repeat(24) },
    { tolerance: 255 },
    { maxChanged: 3 },
    { masks: [{ x: 0, y: 0, width: 2, height: 2 }], pixels: '0'.repeat(24) },
    { masks: [{ x: 1, y: 0, width: 2, height: 1 }] },
    { environment: { ...visual.environment, browser: 'latest' } },
  ])
    assert.throws(() => validateContract(definition(visual).contract, { ...visual, ...change }))
  for (const policy of [latency, visual]) {
    const report = matrix(policy, base)
    assert.throws(() => validateContract({ ...report.contract, paths: [] }, policy))
    const value = policy.pixels ? { ...frame(), url: 'private' } : timing(series(900), series(900))
    assert.throws(() =>
      readMeasurement(JSON.stringify({ version: 2, ruleRevision: report.ruleRevision, value }), report),
    )
  }
  assert.throws(() => reportOf(matrix(visual, { ...frame(), pixels: '<script>'.repeat(3) })))
})
test('#42 · Git repete amostras, compara ambientes e filtra cores antes de detectar instabilidade', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'counter-quality-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  createRepo(repo)
  const measure = (p, a, b) => {
    const d = definition(p),
      ruleRevision = contractOf(d)
    let index = 0
    return {
      ...d,
      rule: d.name,
      ruleRevision,
      measure: () => JSON.stringify({ version: 2, ruleRevision, value: index++ % 2 ? b : a }),
    }
  }
  const [ok, noisy, masked, shifted, other] = scanBatch({
    repo,
    base: 'main',
    branches: ['stream'],
    repeat: 2,
    rules: [
      measure(latency, base, timing(series(930))),
      measure(latency, base, timing(series(1500))),
      measure(visual, frame(), frame('ffffffabcdef000000ff8800')),
      measure(visual, frame(), frame('0'.repeat(24))),
      measure(latency, base, { ...base, environment: 'darwin-arm64' }),
    ],
  })
  assert.equal(analyze(ok).status, 'passed')
  assert.equal(ok.rows[1].value.series.length, 2)
  assert.equal(qualityStats(ok.rows[1].value, ok).count, 40)
  assert.equal(analyze(masked).status, 'passed')
  assert.doesNotMatch(JSON.stringify(masked), /abcdef/)
  assert.equal(noisy.rows[0].error, 'unstable')
  assert.equal(shifted.rows[0].error, 'unstable')
  assert.equal(other.rows[0].error, 'environment_mismatch')
})
test('#42 · fila exige os dois perfis sem gastar tentativas em executores antigos', async (t) => {
  const { owner, action, state } = await site(t)
  for (const p of [latency, visual]) {
    const { id: ruleId } = await action('rule', definition(p))
    await action('decide', { ruleId, status: 'approved' })
  }
  const { key } = await action('key')
  const claim = (profiles) =>
    owner.request('runner/claim', { protocol: 1, contracts: [2], profiles }, 200, {
      authorization: 'Bearer ' + key,
    })
  await action('job', { base: 'a'.repeat(40), heads: [{ sha: 'b'.repeat(40) }] })
  assert.equal((await claim(['events'])).incompatible, true)
  assert.equal((await claim(['visual'])).incompatible, true)
  assert.equal((await state()).jobs[0].attempts, 0)
  assert.equal((await claim(['visual', 'latency'])).rules.length, 2)
})

test('#42 · API preserva a referência, confere a revisão e mostra custo e diferenças no painel', async (t) => {
  const { owner, action, root, p } = await site(t)
  for (const policy of [latency, visual]) {
    const { id: ruleId, ruleRevision } = await action('rule', definition(policy))
    await action('decide', { ruleId, status: 'approved' })
    const report =
      policy === latency
        ? matrix(policy, timing(series(1450), series(1480)), timing(series(900), series(930)), 2)
        : matrix(policy, frame('000000abcdefffffffff8800'))
    assert.equal(report.ruleRevision, ruleRevision)
    const forged = policy === latency ? { ...policy, p95Us: 2000 } : { ...policy, maxChanged: 2 }
    await action('import', { ruleId, report: { ...report, expected: forged } }, 409)
    const result = await action('import', { ruleId, report: { ...report, status: 'passed' } })
    assert.equal(result.summary.status, 'failed')
    const saved = await owner.request('run?p=' + p.id + '&id=' + result.id)
    assert.deepEqual(saved.report.expected, policy)
    assert.doesNotMatch(JSON.stringify(saved), /abcdef/)
    const { q } = await openPanel(t, root, owner, root + '/#execucoes/' + p.id + '/' + result.id)
    await until(() => q('.quality-review'))
    const comparison = q('.quality-review')
    assert.match(comparison.textContent, /Antes/)
    assert.match(comparison.textContent, /Depois/)
    if (policy === latency) {
      assert.match(comparison.textContent, /p95 1480 µs/)
      assert.match(comparison.textContent, /40 amostras/)
      assert.match(comparison.textContent, /incluindo aquecimento/)
      assert.match(comparison.textContent, /\+550 µs/)
    } else {
      assert.equal(comparison.querySelectorAll('svg.quality-frame').length, 2)
      assert.equal(comparison.querySelectorAll('rect[stroke]').length, 2)
      assert.equal(comparison.querySelectorAll('path').length, 2)
      assert.match(comparison.textContent, /\(0, 0\), \(0, 1\)/)
    }
    assert.doesNotMatch(comparison.innerHTML, /abcdef/)
  }
})
test('#42 · editor valida os dois perfis e conserva a política personalizada', async (t) => {
  const { root, owner, state } = await site(t)
  const { w, q } = await openPanel(t, root, owner, root + '/#regras')
  q('[data-act="rule"]').click()
  const form = q('dialog form')
  const set = (name, value) => {
    const f = form.elements.namedItem(name)
    f.value = value
    f.dispatchEvent(new w.Event('input', { bubbles: true }))
  }
  set('name', 'Tempo de leitura')
  set('measurementType', 'visual')
  assert.ok(q('#preview .quality-frame'))
  set('measurementType', 'latency')
  assert.equal(form.elements.unit.value, 'µs')
  set('expected', JSON.stringify({ ...latency, samples: 19 }))
  assert.equal(form.checkValidity(), false)
  set('expected', JSON.stringify(latency))
  assert.ok(form.checkValidity())
  form.requestSubmit()
  await until(() => q('#rule-detail')?.textContent.includes('p95 1100'))
  assert.deepEqual((await state()).rules[0].expected, latency)
})
test('#42 · laboratório sinaliza amostragem incompleta e oculta as células mascaradas', (t) => {
  for (const [report, pattern] of [
    [matrix(visual, frame('000000abcdefffffffff8800')), /2 de 3 células/],
    [matrix(latency, timing(series(900).slice(1))), /Amostras insuficientes/],
    [matrix(latency, timing(series(1600))), /Custo com aquecimento/],
  ]) {
    const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'))
    t.after(() => dom.window.close())
    const doc = dom.window.document
    t.after(mountLab(doc, [], report))
    assert.match(doc.body.textContent, pattern)
    assert.doesNotMatch(doc.body.textContent, /abcdef/)
  }
})

test('#42 · uma prova sem amostras não encerra a regressão e a referência original continua consultável', async (t) => {
  const { action, state, owner, p } = await site(t)
  const { id: ruleId } = await action('rule', definition(latency))
  await action('decide', { ruleId, status: 'approved' })
  const upload = (value) => action('import', { ruleId, report: matrix(latency, value) })
  const bad = await upload(timing(series(1500)))
  const issueId = (await state()).analysis[0].id
  const missing = await upload(timing(series(900).slice(1)))
  assert.equal(missing.summary.status, 'incomplete')
  await action('regression', { action: 'resolve', issueId, runId: missing.id }, 409)
  const good = await upload(base)
  await action('regression', { action: 'resolve', issueId, runId: good.id })
  await action('decide', { ruleId, status: 'archived' })
  const saved = await owner.request('run?p=' + p.id + '&id=' + bad.id)
  assert.deepEqual(saved.report.expected, latency)
  assert.deepEqual(analyze(saved.report).minimal, [1])
})
