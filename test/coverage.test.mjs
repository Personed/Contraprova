import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRepo } from '../example/build.mjs'
import { analyze } from '../lib/matrix.mjs'
import { planCoverage, validatePlan, expandCoverage, coverageResult } from '../lib/coverage.mjs'
import { scanBatch, git } from '../lib/runner.mjs'
import { measureJob } from '../worker.mjs'
import { fixture } from './checks-fixture.mjs'
import { rule, site } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'
import { pgOnly, isolatedPostgres } from './postgres.mjs'

const policy = (mode = 'pairs', limit = 32, seed = 17) => ({ mode, limit, seed })
const branches = ['stream', 'router', 'ledger', 'batch', 'model']
const sha = (n) => n.toString(16).padStart(40, '0')
const request = (coverage, n = 5) => ({
  base: sha(0),
  heads: branches.slice(0, n).map((agent, i) => ({ sha: sha(i + 1), agent })),
  ...(coverage && { coverage }),
})
const numeric = (a, b) => a - b
const masks = (n) => Array.from({ length: 2 ** n }, (_, i) => i)
const bits = (m) => m.toString(2).replaceAll('0', '').length
const attempted = (report) =>
  report.rows
    .filter((x) => x.error !== 'not_selected')
    .map((x) => x.mask)
    .sort(numeric)
function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'counter-47-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  createRepo(repo)
  return repo
}
async function setup(t, store) {
  const f = await site(t, store ? { store: { tx: store.tx, close: async () => {} } } : {})
  const { id: ruleId } = await f.action('rule', rule)
  await f.action('decide', { ruleId, status: 'approved' })
  const { key } = await f.action('key')
  const runner = (method, body, code = 200) =>
    f.owner.request('runner/' + method, body, code, { authorization: 'Bearer ' + key })
  const claim = () => runner('claim', { protocol: 1, coverage: 1 })
  return { ...f, ruleId, runner, claim }
}
function proof(job, measured, failures = [], errors = []) {
  return {
    id: job.id,
    lease: job.lease,
    reports: [
      {
        format: 'counter/1',
        adapter: 'c'.repeat(64),
        rule: rule.name,
        unit: rule.unit,
        expected: rule.expected,
        commits: [job.base, ...job.heads.map((h) => h.sha)],
        branches: job.heads.map((_, i) => 'pr' + i),
        rows: masks(job.heads.length).map((mask) =>
          !measured.includes(mask)
            ? { mask, value: null, error: 'not_selected' }
            : errors.includes(mask)
              ? { mask, value: null, error: 'probe' }
              : { mask, value: failures.includes(mask) ? 1300 : 1200 },
        ),
      },
    ],
  }
}

test('#47 · prévia sem cobrança e execução exaustiva para uma a três mudanças e por padrão até cinco', async (t) => {
  const f = await setup(t)
  for (const n of [1, 2, 3, 4, 5]) {
    const body = request(n <= 3 ? policy('pairs', 8) : undefined, n)
    const { coverage } = await f.action('job-preview', body)
    assert.equal(coverage.mode, 'exhaustive')
    assert.deepEqual(coverage.universe, masks(n))
    assert.deepEqual(coverage.initial.toSorted(numeric), masks(n))
    assert.equal(coverage.estimate.maximum, 2 ** n)
  }
  const second = await f.action('rule', { ...rule, name: 'Outra regra' })
  await f.action('decide', { ruleId: second.id, status: 'approved' })
  const body = request(policy('pairs', 20))
  const { coverage } = await f.action('job-preview', body)
  assert.equal(coverage.estimate.initial, 34)
  assert.equal(coverage.estimate.maximum, 40)
  assert.equal(coverage.estimate.exhaustive, 64)
  const before = await f.state()
  assert.equal(before.usage, 0)
  assert.equal(before.queueTotal, 0)
  await f.action('job', body)
  assert.deepEqual((await f.state()).jobs[0].coverage, coverage)
  assert.equal((await f.state()).usage, 1)
})

test('#47 · o oráculo exaustivo encontra o erro exclusivo de A+B+C, a amostra de pares não o libera', (t) => {
  const repo = repository(t)
  const observed = []
  const run = (coverage) => {
    observed.length = 0
    const [report] = scanBatch({
      repo,
      base: 'main',
      branches,
      coverage,
      observeTree: (_, __, mask) => observed.push(mask),
      rules: [
        { rule: 'Exclusivo', unit: 'u', expected: 0, measure: () => (observed.at(-1) === 7 ? '1' : '0') },
      ],
    })
    return report
  }
  const all = run()
  assert.deepEqual(analyze(all).failed, [7])
  assert.equal(analyze(all).finalPassed, true)
  const pairs = run(policy())
  const expected = masks(5).filter((m) => bits(m) <= 2 || m === 31)
  assert.deepEqual(observed.toSorted(numeric), expected)
  assert.equal(analyze(pairs).status, 'incomplete')
  assert.equal(analyze(pairs).allPairsPass, true)
  assert.equal(pairs.coverage.requiresRerun, true)
  assert.equal(pairs.coverage.exhausted, false)
  const triples = run(policy('triples'))
  assert.deepEqual(analyze(triples).minimal, analyze(all).minimal)
  assert.deepEqual(triples.coverage.expanded.toSorted(numeric), [15, 23])
  assert.equal(observed.length, 29)
  assert.equal(new Set(observed).size, observed.length)
  for (const r of [pairs, triples]) {
    const rows = new Map(all.rows.map((row) => [row.mask, row]))
    for (const row of r.rows) {
      if (row.error === 'not_selected') assert.equal(row.value, null)
      else assert.deepEqual(row, rows.get(row.mask))
    }
    assert.equal(r.coverage.measured.length + r.coverage.gaps.length, 32)
  }
})

test('#47 · ampliar só a regra que divergiu, compartilhar árvores e respeitar o último estado do orçamento', (t) => {
  const repo = repository(t)
  const prepared = []
  const calls = [0, 0, 0]
  const reports = scanBatch({
    repo,
    base: 'main',
    branches,
    coverage: policy('pairs', 18),
    repeat: 2,
    observeTree: (_, __, mask) => prepared.push(mask),
    rules: calls.map((_, i) => ({
      rule: 'Regra ' + i,
      unit: 'u',
      expected: 0,
      measure: () => {
        calls[i]++
        if (i === 2) return String(calls[i] % 2)
        return i === 0 && prepared.at(-1) === 3 ? '1' : '0'
      },
    })),
  })
  assert.deepEqual(calls, [36, 34, 34])
  assert.equal(new Set(prepared).size, 18)
  assert.equal(prepared.length, 18)
  assert.ok([7, 11, 19].includes(reports[0].coverage.expanded[0]))
  assert.equal(reports[0].coverage.exhausted, true)
  assert.equal(reports[1].coverage.expanded.length, 0)
  assert.equal(reports[2].coverage.measured.length, 0)
  assert.equal(reports[2].coverage.gaps.length, 32)
  assert.equal(analyze(reports[2]).status, 'unknown-base')
})

test('#47 · mesmo orçamento e semente repetem a escolha, sementes diferentes desempatam os pares', async (t) => {
  const f = await setup(t)
  const preview = async (seed) => (await f.action('job-preview', request(policy('pairs', 9, seed)))).coverage
  const a = await preview(0)
  assert.deepEqual(await preview(0), a)
  assert.equal(a.initial.length, 9)
  for (const m of [0, 1, 2, 4, 8, 16, 31]) assert.ok(a.initial.includes(m))
  const samples = new Set()
  for (let i = 0; i < 12; i++) samples.add((await preview(i)).initial.toSorted(numeric).join(','))
  assert.ok(samples.size > 1)
  assert.equal((await f.state()).usage, 0)
})

test('#47 · modo, teto, semente e campos de plano forjados são recusados antes da cobrança', async (t) => {
  const f = await setup(t)
  for (const input of [
    policy('x'),
    policy('pairs', 7),
    policy('triples', 33),
    policy('pairs', 8.1),
    policy('pairs', 8, -1),
    policy('triples', 8, 2 ** 32),
    { ...policy(), initial: [0, 1] },
    policy('exhaustive', 8),
  ]) {
    await f.action('job', request(input), 400)
    await f.action('settings', { coverage: input }, 400)
  }
  const state = await f.state()
  assert.equal(state.usage, 0)
  assert.equal(state.queueTotal, 0)
})

test('#47 · um executor antigo não consome a reserva amostral e o servidor rejeita cobertura adulterada', async (t) => {
  const f = await setup(t)
  await f.action('job', request(policy('pairs', 18)))
  const legacy = await f.runner('claim', { protocol: 1 })
  assert.equal(legacy.incompatible, true)
  assert.equal((await f.state()).jobs[0].attempts, 0)
  const job = await f.claim()
  const { initial } = job.coverage
  await f.runner('complete', proof(job, masks(5)), 422)
  await f.runner('complete', proof(job, initial.slice(1)), 422)
  await f.runner('complete', proof(job, initial, [3]), 422)
  await f.runner('complete', proof(job, [...initial, 7]), 422)
  const receipt = proof(job, initial, [], [3])
  receipt.reports[0].coverage = { measured: masks(5), gaps: [], requiresRerun: false }
  const result = await f.runner('complete', receipt)
  assert.equal(result.status, 'incomplete')
  assert.ok((await f.runner('complete', receipt)).duplicate)
  const { runs } = await f.state()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].coverage.measured.length, 16)
  assert.ok(runs[0].coverage.gaps.includes(3))
  assert.equal(runs[0].coverage.requiresRerun, true)
})

async function protect(t, store) {
  const f = await setup(t, store)
  await f.action('job', request())
  const job = await f.claim()
  await f.runner('complete', proof(job, masks(5), [7]))
  const id = (await f.state()).analysis[0].id
  await f.action('regression', { issueId: id, action: 'protect' })
  await f.action('job', request(policy('pairs')))
  const sample = await f.claim()
  assert.ok(sample.coverage)
  await f.runner('complete', proof(sample, sample.coverage.initial))
  const state = await f.state()
  const partial = state.runs.find((r) => r.job === sample.id)
  assert.equal(partial.summary.status, 'incomplete')
  assert.deepEqual(partial.coverage.universe, masks(5))
  assert.deepEqual(
    partial.coverage.gaps,
    masks(5).filter((m) => [3, 4].includes(bits(m))),
  )
  assert.equal(state.openTotal, 1)
  assert.deepEqual(await f.owner.request('proofs?p=' + f.p.id + '&issueId=' + id), [])
  await f.action('regression', { action: 'resolve', issueId: id, runId: partial.id }, 409)
  await f.action('job', request())
  const next = await f.claim()
  await f.runner('complete', proof(next, masks(5)))
  const good = (await f.state()).runs.find((r) => r.job === next.id)
  await f.action('regression', { action: 'resolve', issueId: id, runId: good.id })
  assert.equal((await f.state()).openTotal, 0)
}
test('#47 · mesmo a amostra toda verde não é prova para fechar uma regressão', (t) => protect(t))
test('#47 · PostgreSQL preserva lacunas e exige uma nova prova completa', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  await protect(t, await connect())
})

function riskBatch(f) {
  for (let number = 3; number <= 7; number++) {
    const pr = structuredClone(f.prs[0])
    pr.number = number
    pr.head.sha = sha(number)
    f.prs.push(pr)
  }
  f.remote.files = Object.fromEntries(
    f.prs.map(({ number: n }) => [
      n,
      [{ filename: n >= 6 || n === 1 ? 'cart.js' : 'other' + n + '.js', patch: '+let x=1' }],
    ]),
  )
}

test('#47 · o Check individual mostra o custo, prioriza o trio de risco e não aprova uma amostra', async (t) => {
  const f = await fixture(t)
  riskBatch(f)
  await f.action('settings', { coverage: policy('triples', 8), checkScope: 'individual' })
  await f.pull()
  await f.drain()
  assert.match(f.checks[0].output.summary, /8.*32 estados/i)
  const job = await f.runner('claim', { protocol: 1, coverage: 1 })
  assert.deepEqual(
    job.heads.map((h) => h.pr),
    [1, 6, 7, 2, 3],
  )
  assert.equal(job.coverage.initial.length, 8)
  assert.ok(job.coverage.initial.includes(7))
  await f.runner('complete', proof(job, job.coverage.initial))
  await f.drain()
  const check = f.checks.at(-1)
  assert.equal(check.conclusion, 'action_required')
  assert.match(check.output.summary, /cobertura parcial/i)
  assert.match(check.output.summary, /orçamento esgotado/i)
  assert.doesNotMatch(check.output.title, /aprovado/i)
  const state = await f.state()
  assert.equal(state.runs[0].coverage.exhausted, true)
  assert.equal(state.runs[0].coverage.gaps.length, 24)
  await f.action('settings', { coverage: policy('exhaustive') })
  await f.drain()
  const full = await f.claim()
  assert.ok(full.id)
  await f.complete(full)
  await f.drain()
  assert.equal(f.checks.at(-1).conclusion, 'success')
})

test('#47 · um trio sem os pares medidos permanece mínimo pendente e não gera aprovação', async (t) => {
  const f = await fixture(t)
  riskBatch(f)
  await f.action('settings', { coverage: policy('triples', 8) })
  await f.pull()
  await f.drain()
  const job = await f.runner('claim', { protocol: 1, coverage: 1 })
  assert.ok(job.coverage)
  await f.runner('complete', proof(job, job.coverage.initial, [7]))
  await f.drain()
  const state = await f.state()
  assert.equal(f.checks.at(-1).conclusion, 'failure')
  assert.deepEqual(state.analysis[0].minimal, [])
  assert.deepEqual(
    state.analysis[0].pending[0].missing.map((m) => m.mask),
    [3, 5, 6],
  )
  assert.ok(state.analysis[0].pending[0].missing.every((m) => m.error === 'not_selected'))
})

test('#47 · executor mede só os estados do plano em Git e devolve as lacunas ao servidor', async (t) => {
  const repo = repository(t)
  const rev = (name) => git(repo, 'rev-parse', name)
  const f = await setup(t)
  await f.action('job', {
    base: rev('main'),
    heads: branches.map((name) => ({ sha: rev(name) })),
    coverage: policy('pairs', 9),
  })
  const job = await f.claim()
  const reports = measureJob(job, {
    CP_MODE: 'local-trusted',
    CP_ADAPTER: resolve('example/adapter.mjs'),
    CP_REPO: repo,
    CP_REPEAT: '1',
  })
  assert.equal(attempted(reports[0]).length, 9)
  const result = await f.runner('complete', { id: job.id, lease: job.lease, reports })
  assert.equal(result.status, 'incomplete')
  assert.deepEqual((await f.state()).runs[0].coverage.measured, attempted(reports[0]))
})

test('#47 · painel mostra estimativa antes de agendar, lacunas e repetição exaustiva', async (t) => {
  const f = await setup(t)
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  q('[data-act=schedule]').click()
  const form = q('form[data-action=job]')
  assert.ok(form.elements.coverageMode)
  form.elements.base.value = sha(0)
  form.elements.heads.value = request()
    .heads.map((h) => h.sha)
    .join('\n')
  form.elements.coverageMode.value = 'pairs'
  form.elements.coverageMode.dispatchEvent(new w.Event('input', { bubbles: true }))
  form.elements.coverageLimit.value = '18'
  form.elements.coverageSeed.value = '19'
  form.elements.heads.dispatchEvent(new w.Event('input', { bubbles: true }))
  await until(() => form.querySelector('[data-estimate]')?.textContent.includes('17'))
  assert.match(form.querySelector('[data-estimate]').textContent, /17.*18.*32/)
  assert.equal((await f.state()).usage, 0)
  form.requestSubmit()
  await until(() => !form.closest('dialog')?.open || form.querySelector('.form-error').textContent)
  assert.equal(form.querySelector('.form-error').textContent, '')
  const job = await f.claim()
  assert.equal(job.coverage.seed, 19)
  await f.runner('complete', proof(job, job.coverage.initial))
  const { id } = (await f.state()).runs[0]
  const detail = await openPanel(t, f.root, f.owner, f.root + '/#execucoes/' + f.p.id + '/' + id)
  await until(() => detail.q('.review-context'))
  assert.match(detail.q('dialog').textContent, /Cobertura parcial/i)
  assert.match(detail.q('dialog').textContent, /15 lacunas/i)
  assert.match(detail.q('dialog').textContent, /A\+B\+C/)
  detail.q('[data-act=repeatRun]').click()
  await until(() => detail.q('form[data-action=job]'))
  assert.equal(detail.q('form[data-action=job]').elements.coverageMode.value, 'exhaustive')
})

test('#47 · uma nova regra entre prévia e agendamento não aumenta o custo silenciosamente', async (t) => {
  const f = await setup(t)
  const body = request(policy('pairs', 20))
  const preview = await f.action('job-preview', body)
  assert.ok(preview.estimateId)
  const { id } = await f.action('rule', { ...rule, name: 'Regra nova' })
  await f.action('decide', { ruleId: id, status: 'approved' })
  await f.action('job', { ...body, estimateId: preview.estimateId }, 409)
  assert.equal((await f.state()).usage, 0)
  const next = await f.action('job-preview', body)
  assert.equal(next.coverage.estimate.initial, 34)
  await f.action('job', { ...body, estimateId: next.estimateId })
  assert.equal((await f.state()).usage, 1)
})

test('#47 · mesmo sem disputa pelas cinco vagas os arquivos compartilhados priorizam o par do alvo', async (t) => {
  const f = await fixture(t)
  riskBatch(f)
  f.prs.splice(5)
  f.remote.files[5] = [{ filename: 'cart.js', patch: '+let total=1' }]
  await f.action('settings', { coverage: policy('pairs', 8, 1) })
  await f.pull()
  await f.drain()
  const job = await f.runner('claim', { protocol: 1, coverage: 1 })
  const pair = job.coverage.initial.find((m) => bits(m) === 2)
  const members = job.heads.filter((_, i) => pair & (1 << i)).map((h) => h.pr)
  assert.deepEqual(members, [1, 5])
  assert.ok(f.calls.some(([, path]) => path.endsWith('/pulls/5/files')))
})

test('#47 · o servidor reproduz a expansão do par que falhou e registra só os vizinhos medidos', async (t) => {
  const f = await setup(t)
  await f.action('job', request(policy('pairs')))
  const job = await f.claim()
  const neighbors = [7, 11, 19]
  const result = await f.runner('complete', proof(job, [...job.coverage.initial, ...neighbors], [3]))
  assert.equal(result.status, 'failed')
  const { coverage, summary } = (await f.state()).runs[0]
  assert.deepEqual(summary.minimal, ['A+B'])
  assert.deepEqual(coverage.expanded.toSorted(numeric), neighbors)
  assert.equal(coverage.measured.length, 20)
  assert.equal(coverage.gaps.length, 12)
  assert.equal(coverage.requiresRerun, true)
})

test('#47 · o executor rejeita estados inválidos e repetidos antes da primeira medição', async (t) => {
  const repo = repository(t)
  const f = await setup(t)
  const { coverage } = await f.action('job-preview', request(policy('pairs', 8)))
  let calls = 0
  for (const bad of ['7', 32, 1, 15]) {
    const plan = { ...coverage, initial: [...coverage.initial.slice(0, -1), bad] }
    assert.throws(
      () =>
        scanBatch({
          repo,
          base: 'main',
          branches,
          plan,
          rules: [
            {
              rule: 'Custo',
              unit: 'u',
              expected: 0,
              measure: () => {
                calls++
                return '0'
              },
            },
          ],
        }),
      /plano de cobertura/i,
    )
  }
  assert.equal(calls, 0)
})

test('#47 · o laboratório não conta lacunas como testes e a importação ignora totais declarados', async (t) => {
  const f = await setup(t)
  const { coverage } = await f.action('job-preview', request(policy('pairs')))
  const [report] = proof(request(), coverage.initial).reports
  report.coverage = { measured: masks(5), gaps: [], requiresRerun: false }
  const { id } = await f.action('import', { report })
  const imported = (await f.state()).runs[0].coverage
  assert.equal(imported.mode, 'import')
  assert.equal(imported.gaps.length, 15)
  assert.equal(imported.requiresRerun, true)
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#laboratorio/' + f.p.id + '/' + id)
  await until(() => q('#matrix-title')?.textContent.includes('32'))
  assert.match(q('#matrix-title').textContent, /17 de 32 combinações medidas/)
  assert.match(q('#detail').textContent, /Cobertura parcial.*A\+B\+C/)
  q('.cell[data-mask="7"]').click()
  assert.match(q('#note').textContent, /Fora da amostra/)
})

test('#47 · o painel recalcula uma estimativa vencida antes de permitir a segunda tentativa', async (t) => {
  const f = await setup(t)
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#fila')
  q('[data-act=schedule]').click()
  const form = q('form[data-action=job]')
  form.elements.base.value = sha(0)
  form.elements.heads.value = sha(1)
  form.elements.heads.dispatchEvent(new w.Event('input', { bubbles: true }))
  const estimate = form.querySelector('[data-estimate]')
  await until(() => estimate.textContent.includes('2 avaliações iniciais'))
  const { id } = await f.action('rule', { ...rule, name: 'Segunda referência' })
  await f.action('decide', { ruleId: id, status: 'approved' })
  form.requestSubmit()
  await until(() => form.querySelector('.form-error').textContent.includes('estimativa mudou'))
  assert.equal(form.querySelector('[type=submit]').disabled, true)
  await until(() => estimate.textContent.includes('4 avaliações iniciais'))
  assert.equal((await f.state()).usage, 0)
  form.requestSubmit()
  await until(() => !form.closest('dialog')?.open)
  assert.equal((await f.claim()).rules.length, 2)
})

test('#47 · o executor aceita a matriz exaustiva de um grupo pequeno mesmo com teto amostral de 8', async (t) => {
  const repo = repository(t)
  const f = await setup(t)
  await f.action('settings', { coverage: policy('pairs', 8) })
  const rev = (name) => git(repo, 'rev-parse', name)
  await f.action('job', {
    base: rev('main'),
    heads: branches.slice(0, 3).map((name) => ({ sha: rev(name) })),
  })
  const job = await f.claim()
  assert.equal(job.coverage.mode, 'exhaustive')
  const reports = measureJob(job, {
    CP_MODE: 'local-trusted',
    CP_ADAPTER: resolve('example/adapter.mjs'),
    CP_REPO: repo,
    CP_REPEAT: '1',
  })
  assert.deepEqual(attempted(reports[0]), masks(3))
  const result = await f.runner('complete', { id: job.id, lease: job.lease, reports })
  assert.equal(result.status, 'failed')
  const [run] = (await f.state()).runs
  assert.deepEqual(run.summary.minimal, ['A+B+C'])
  assert.equal(run.coverage.requiresRerun, false)
})

test('#47 · comparar todos os tamanhos e tetos ao oráculo, inclusive sementes extremas', async () => {
  for (let n = 1; n <= 5; n++) {
    const all = masks(n)
    const job = request(undefined, n)
    const matrix = (states, failures) => proof(job, states, failures).reports[0]
    // Sem falha e com uma falha exclusiva em cada posição possível, inclusive a base.
    const cases = [[], ...all.map((mask) => [mask])].map((failures) => ({
      failures,
      oracle: analyze(matrix(all, failures)),
    }))
    for (const mode of ['pairs', 'triples']) {
      for (const seed of [0, 17, 0xffffffff]) {
        for (let limit = 8; limit <= 32; limit++) {
          const plan = planCoverage(n, { mode, seed, limit })
          assert.deepEqual(validatePlan(plan, n, 1), plan)
          assert.ok(plan.initial.length <= limit)
          if (n <= 3) assert.deepEqual(plan.initial.toSorted(numeric), all)
          for (const { failures, oracle } of cases) {
            const extra = expandCoverage(plan, matrix(plan.initial, failures))
            const states = [...plan.initial, ...extra]
            assert.ok(states.length <= limit)
            assert.ok(extra.every((mask) => bits(mask ^ failures[0]) === 1))
            const report = matrix(states, failures)
            const summary = analyze(report)
            const coverage = coverageResult(plan, report, summary)
            assert.equal(coverage.requiresRerun, states.length < all.length)
            assert.deepEqual(
              summary.failed,
              oracle.failed.filter((mask) => states.includes(mask)),
            )
            assert.ok(summary.minimal.every((mask) => oracle.minimal.includes(mask)))
            if (coverage.requiresRerun) assert.notEqual(summary.status, 'passed')
            else assert.deepEqual(summary, oracle)
          }
        }
      }
    }
  }
})

test('#47 · o último estado após a falha de A+B deve medir o trio de maior risco', (t) => {
  const plan = planCoverage(5, policy('pairs', 18), 1, [{ files: 1 }, { files: 1 }, {}, {}])
  const observed = []
  const [report] = scanBatch({
    repo: repository(t),
    base: 'main',
    branches,
    plan: structuredClone(plan),
    observeTree: (_, __, mask) => observed.push(mask),
    rules: [
      {
        rule: 'Interação',
        unit: 'u',
        expected: 0,
        measure: () => ([3, 7].includes(observed.at(-1)) ? '1' : '0'),
      },
    ],
  })
  assert.deepEqual(observed, [...plan.initial, 7])
  assert.deepEqual(analyze(report).failed, [3, 7])
  assert.deepEqual(report.coverage.expanded, [7])
  assert.equal(report.coverage.exhausted, true)
  assert.equal(report.coverage.gaps.length, 14)
  assert.equal(report.coverage.requiresRerun, true)
})

test('#47 · a expansão preserva prioridade, vizinhança e teto mesmo com falhas simultâneas', () => {
  const signals = [{ files: 1 }, { decision: 'pinned' }, { contracts: 10 }, { files: 9 }]
  for (const seed of [0, 17, 0xffffffff]) {
    for (const [n, mode, limit, failures, extra] of [
      [4, 'pairs', 13, [3], [7]],
      [5, 'pairs', 19, [3, 17, 31], [21, 7]],
      [5, 'triples', 28, [7], [15]],
    ]) {
      const plan = planCoverage(n, policy(mode, limit, seed), 1, signals.slice(0, n - 1))
      const [report] = proof(request(undefined, n), plan.initial, failures).reports
      assert.deepEqual(expandCoverage(plan, report), extra)
      report.rows.reverse()
      assert.deepEqual(expandCoverage(validatePlan(plan, n, 1), report), extra)
      assert.equal(plan.initial.length + extra.length, plan.estimate.maximum)
    }
  }
})

test('#47 · planos anteriores e manuais conservam o desempate por semente', () => {
  const manual = planCoverage(5, policy('pairs', 18))
  const prior = planCoverage(5, policy('pairs', 18), 1, [{}, { contracts: 1 }, {}, {}])
  delete prior.expansionOrder
  for (const plan of [manual, prior]) {
    const [report] = proof(request(), plan.initial, [3]).reports
    assert.deepEqual(expandCoverage(validatePlan(plan, 5, 1), report), [11])
  }
})

test('#47 · o executor recusa prioridades de expansão incompletas, repetidas ou fora do plano', () => {
  const plan = planCoverage(5, policy('pairs', 18), 1, [{}, { contracts: 1 }, {}, {}])
  const rest = plan.universe.filter((mask) => !plan.initial.includes(mask))
  for (const invalid of [
    null,
    [],
    rest.slice(1),
    [7, ...rest.slice(0, -1)],
    [0, ...rest.slice(1)],
    ['7', ...rest.slice(1)],
    [32, ...rest.slice(1)],
  ]) {
    assert.throws(() => validatePlan({ ...plan, expansionOrder: invalid }, 5, 1), /plano de cobertura/i)
  }
})

async function riskExpansion(t, store) {
  const f = await fixture(t, store)
  riskBatch(f)
  await f.action('settings', { coverage: policy('pairs', 18) })
  await f.pull()
  await f.drain()
  const job = await f.runner('claim', { protocol: 1, coverage: 1, riskExpansion: 1 })
  assert.deepEqual(
    job.heads.map((h) => h.pr),
    [1, 6, 7, 2, 3],
  )
  // O trio A+B+D ganharia só pela semente. B e C compartilham o arquivo do alvo.
  const { initial } = job.coverage
  await f.runner('complete', proof(job, [...initial, 11], [3]), 422)
  assert.equal((await f.state()).historyTotal, 0)
  await f.runner('complete', proof(job, [...initial, 7], [3, 7]))
  await f.drain()
  const state = await f.state()
  assert.equal(state.usage, 1)
  const run = state.runs[0]
  assert.deepEqual(run.coverage.expanded, [7])
  assert.deepEqual(run.coverage.expansionOrder, job.coverage.expansionOrder)
  assert.deepEqual(run.summary.minimal, ['A+B'])
  assert.equal(run.coverage.gaps.length, 14)
  assert.equal(f.checks.at(-1).conclusion, 'failure')
  assert.match(f.checks.at(-1).output.summary, /orçamento esgotado/i)
}

test('#47 · o servidor rejeita o trio de menor risco e persiste a expansão da reserva', (t) =>
  riskExpansion(t))
test('#47 · PostgreSQL reproduz a expansão por risco ao validar o Check', pgOnly, async (t) => {
  const { connect } = await isolatedPostgres(t)
  await riskExpansion(t, await connect())
})

test('#47 · o executor serial antigo não consome uma reserva que exige expansão por risco', async (t) => {
  const f = await fixture(t)
  riskBatch(f)
  await f.action('settings', { coverage: policy('pairs', 18) })
  await f.pull()
  await f.drain()
  const old = await f.runner('claim', { protocol: 1, coverage: 1 })
  assert.equal(old.incompatible, true)
  assert.equal((await f.state()).jobs[0].attempts, 0)
  assert.ok((await f.runner('claim', { protocol: 1, coverage: 1, riskExpansion: 1 })).id)
})

test('#47 · a importação conserva lacunas de medição mesmo quando todos os estados foram tentados', async (t) => {
  const f = await setup(t)
  const [report] = proof(request(undefined, 3), masks(3), [], [7]).reports
  report.coverage = { measured: masks(3), gaps: [], requiresRerun: false }
  const { id } = await f.action('import', { report, ruleId: f.ruleId })
  const run = await f.owner.request('run?p=' + f.p.id + '&id=' + id)
  assert.equal(run.coverage?.mode, 'import')
  assert.deepEqual(run.coverage.attempted, masks(3))
  assert.deepEqual(run.coverage.measured, masks(3).slice(0, 7))
  assert.deepEqual(run.coverage.gaps, [7])
  assert.equal(run.coverage.requiresRerun, true)
  assert.equal(run.coverage.exhausted, false)
})

test('#47 · o painel distingue o plano exaustivo de uma matriz com uma medição inconclusiva', async (t) => {
  const f = await setup(t)
  await f.action('job', request(policy('triples', 8), 3))
  const job = await f.claim()
  assert.equal(job.coverage.mode, 'exhaustive')
  await f.runner('complete', proof(job, masks(3), [], [7]))
  const [run] = (await f.state()).runs
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#execucoes/' + f.p.id + '/' + run.id)
  await until(() => q('.review-context'))
  const review = q('.review-context').textContent
  assert.match(review, /Cobertura parcial.*7\/8.*1 lacuna/)
  assert.match(review, /repita a matriz exaustiva/i)
  assert.match(review, /Ver lacunas.*A\+B\+C/)
  assert.doesNotMatch(review, /orçamento esgotado/)
})

test('#47 · uma linha fora da amostra com valor numérico não pode aprovar a matriz local', () => {
  const [report] = proof(request(undefined, 3), masks(3)).reports
  report.rows[7].error = 'not_selected'
  assert.throws(() => analyze(report), /valor e erro/i)
})
