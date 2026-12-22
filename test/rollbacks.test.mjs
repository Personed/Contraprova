import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { JSDOM } from 'jsdom'
import { createRepo } from '../example/build.mjs'
import { git, scan, scanBatch } from '../lib/runner.mjs'
import { analyze, orderAnalysis, validate } from '../lib/matrix.mjs'
import { reportOf } from '../platform/projects.mjs'
import { mountLab } from '../web/app.mjs'
import { site } from './helpers.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const demo = JSON.parse(readFileSync(new URL('../web/demo.json', import.meta.url)))
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const probe = fileURLToPath(new URL('../example/probe.mjs', import.meta.url))
const options = {
  base: 'main',
  branches: ['stream', 'router'],
  orders: ['AB'],
  expected: 1,
  unit: 'unidade',
  rule: 'Prova de retirada',
  measure: () => '1',
}
function fixture(t, init = createRepo) {
  const dir = mkdtempSync(join(tmpdir(), 'counter-rollback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repo = join(dir, 'repo')
  init(repo)
  writeFileSync(join(repo, 'pendente.txt'), 'local')
  const snapshot = () => [
    git(repo, 'show-ref'),
    git(repo, 'worktree', 'list', '--porcelain'),
    git(repo, 'status', '--porcelain'),
    readFileSync(join(repo, 'pendente.txt'), 'utf8'),
  ]
  const before = snapshot()
  return { repo, dir, unchanged: () => assert.deepEqual(snapshot(), before) }
}
function run(repo, measurement, expected, args, status) {
  const r = spawnSync(
    process.execPath,
    [cli, '--repo', repo, '--probe', measurement, '--expected', String(expected), ...args],
    { encoding: 'utf8' },
  )
  assert.equal(r.status, status, r.stderr)
  return { report: JSON.parse(r.stdout), stderr: r.stderr }
}
function selectPlan(plans, rollback, order = 'ABDCE') {
  const plan = plans.find((p) => p.rollback === rollback && p.order === order)
  assert.ok(plan)
  return plan
}

test('#50 · retirar D expõe a falha, retirar C primeiro evita o pico e a correção aprova os três planos', (t) => {
  const { repo, unchanged } = fixture(t)
  for (const fixed of [false, true]) {
    const { report, stderr } = run(
      repo,
      probe,
      1200,
      [
        '--unit',
        'tokens',
        '--order',
        'ABDCE',
        '--rollback',
        'D',
        '--rollback',
        'DC',
        '--rollback',
        'CD',
        'stream',
        'router',
        fixed ? 'ledger-fix' : 'ledger',
        'batch',
        'model',
      ],
      fixed ? 0 : 1,
    )
    const {
      executed: [delivery],
      plans,
    } = orderAnalysis(reportOf(report))
    assert.equal(delivery.status, 'passed')
    assert.equal(delivery.steps.at(-1).value, 1200)
    assert.equal(plans.length, 3)
    const d = selectPlan(plans, 'D')
    const dc = selectPlan(plans, 'DC')
    const cd = selectPlan(plans, 'CD')
    assert.equal(d.steps[0].target, delivery.steps[3].commit)
    assert.notEqual(d.steps[0].target, report.commits[4])
    assert.equal(d.steps[0].evidence, '#/sequences/0/rollbacks/0/steps/0')
    assert.equal(d.steps[0].mask, 23)
    assert.equal(d.steps[0].value, fixed ? 1200 : 2500)
    assert.equal(d.steps[0].reopened, !fixed)
    assert.equal(d.status, fixed ? 'passed' : 'failed')
    assert.equal(d.recommendation?.rollback, fixed ? 'D' : undefined)
    assert.equal(dc.status, d.status)
    assert.deepEqual(
      dc.steps.map((s) => s.value),
      [fixed ? 1200 : 2500, 1200],
    )
    assert.equal(dc.steps[0].tree, d.steps[0].tree)
    assert.deepEqual(
      cd.steps.map((s) => s.mask),
      [27, 19],
    )
    assert.deepEqual(
      cd.steps.map((s) => s.value),
      [1200, 1200],
    )
    assert.equal(cd.status, 'passed')
    assert.equal(dc.steps[1].tree, cd.steps[1].tree)
    assert.equal(plans.filter((p) => p.status === 'passed').length, fixed ? 3 : 1)
    if (!fixed) {
      assert.equal(dc.recommendation.rollback, 'CD')
      assert.match(stderr, /Sem plano aprovado/)
      assert.match(stderr, /Alternativa medida · ABDCE → retirar CD/)
    }
    for (const p of plans)
      for (const step of p.steps) {
        assert.match(step.commit, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
        assert.match(step.tree, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
        assert.equal(step.different, false)
      }
    unchanged()
  }
})

function dependent(repo) {
  git(tmpdir(), 'init', '-q', '-b', 'main', repo)
  for (const [branch, value] of [
    ['main', 'base'],
    ['a', 'primeiro'],
    ['b', 'segundo'],
  ]) {
    if (branch !== 'main') git(repo, 'switch', '-qc', branch)
    writeFileSync(join(repo, 'valor.txt'), value + '\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', branch)
  }
  git(repo, 'switch', '-q', 'main')
}

test('#50 · um conflito de revert bloqueia só aquele caminho e cada novo commit parte da ponta anterior', (t) => {
  const { repo, unchanged } = fixture(t, dependent)
  const parents = new Map()
  const paths = []
  const report = scan({
    ...options,
    repo,
    branches: ['a', 'b'],
    orders: ['AB', 'BA'],
    rollbacks: ['AB', 'BA'],
    measure: (cwd) => {
      paths.push(cwd)
      parents.set(git(cwd, 'rev-parse', 'HEAD'), git(cwd, 'log', '-1', '--format=%P').split(' '))
      return '1'
    },
  })
  const { plans } = orderAnalysis(report)
  const conflict = selectPlan(plans, 'AB', 'AB')
  assert.deepEqual(
    conflict.steps.map((s) => s.reason),
    ['conflict', 'blocked'],
  )
  assert.equal(conflict.status, 'incomplete')
  assert.equal(conflict.steps[0].commit, undefined)
  assert.equal(conflict.steps[1].tree, undefined)
  const safe = selectPlan(plans, 'BA', 'AB')
  assert.equal(conflict.recommendation.evidence, safe.evidence)
  assert.equal(safe.status, 'passed')
  assert.deepEqual(parents.get(safe.steps[0].commit), [safe.delivery.steps[2].commit])
  assert.deepEqual(parents.get(safe.steps[1].commit), [safe.steps[0].commit])
  assert.equal(safe.steps[0].tree, safe.delivery.steps[1].tree)
  assert.equal(safe.steps[1].tree, safe.delivery.steps[0].tree)
  const duplicate = selectPlan(plans, 'AB', 'BA')
  assert.equal(duplicate.steps[0].target, null)
  assert.deepEqual(
    duplicate.steps.map((s) => s.reason),
    ['not_merged', 'blocked'],
  )
  assert.ok(paths.every((path) => !existsSync(path)))
  assert.doesNotMatch(JSON.stringify(report), /counter-rollback-|CONFLICT|valor\.txt|<<<<<<<|primeiro/)
  unchanged()
})

test('#50 · restrições irreversíveis interrompem o plano antes de executar o revert e têm código 2', (t) => {
  const { repo, unchanged } = fixture(t)
  const { report, stderr } = run(
    repo,
    probe,
    1200,
    ['--order', 'AB', '--rollback', 'AB', '--rollback', 'BA', '--irreversible', 'A', 'stream', 'router'],
    2,
  )
  const { plans } = orderAnalysis(reportOf(report))
  assert.deepEqual(
    selectPlan(plans, 'AB', 'AB').steps.map((s) => s.reason),
    ['irreversible', 'blocked'],
  )
  assert.deepEqual(
    selectPlan(plans, 'BA', 'AB').steps.map((s) => s.reason),
    [undefined, 'irreversible'],
  )
  assert.ok(plans.every((p) => p.status === 'incomplete' && !p.recommendation))
  assert.equal(plans.flatMap((p) => p.steps).filter((s) => s.commit).length, 1)
  assert.match(stderr, /irreversible/)
  unchanged()
})

test('#50 · a CLI detecta uma falha exclusiva do revert mesmo com matriz e entrega aprovadas', (t) => {
  const { dir, repo, unchanged } = fixture(t)
  const file = join(dir, 'history.mjs')
  writeFileSync(
    file,
    "import {execFileSync} from 'node:child_process'\nconst n=Number(execFileSync('git',['rev-list','--first-parent','--count','HEAD']))\nconsole.log(n>2?0:1)",
  )
  const { report } = run(repo, file, 1, ['--rollback', 'A', 'stream'], 1)
  assert.equal(analyze(report).status, 'passed')
  const { executed, plans } = orderAnalysis(report)
  assert.equal(executed[0].status, 'passed')
  assert.equal(plans[0].steps[0].tree, executed[0].steps[0].tree)
  assert.equal(plans[0].steps[0].different, true)
  assert.equal(plans[0].status, 'failed')
  unchanged()
})

test('#50 · entrega interrompida não cria reversões e instabilidade impede a recomendação', (t) => {
  const { repo, unchanged } = fixture(t)
  const aborted = scan({ ...options, repo, branches: ['trace', 'batch'], rollbacks: ['AB'] })
  const [plan] = orderAnalysis(aborted).plans
  assert.deepEqual(
    plan.steps.map((s) => s.reason),
    ['blocked', 'blocked'],
  )
  assert.ok(plan.steps.every((step) => step.commit === undefined && step.value === null))
  const counts = new Map()
  const report = scan({
    ...options,
    repo,
    repeat: 2,
    rollbacks: ['AB'],
    measure: (cwd) => {
      const n = counts.get(cwd) || 0
      counts.set(cwd, n + 1)
      const length = git(cwd, 'rev-list', '--first-parent', '--count', 'HEAD')
      return length === '4' ? String(n) : '1'
    },
  })
  const [unstable] = orderAnalysis(report).plans
  assert.equal(unstable.steps[0].reason, 'unstable')
  assert.equal(unstable.steps[1].value, 1)
  assert.equal(unstable.status, 'incomplete')
  assert.equal(unstable.recommendation, null)
  unchanged()
})

test('#50 · pedidos inválidos são recusados antes da primeira medição', (t) => {
  const { repo, unchanged } = fixture(t)
  let calls = 0
  const measure = () => {
    calls++
    return '1'
  }
  for (const rollbacks of [
    [],
    [''],
    ['a'],
    ['A', 'A'],
    ['A', 'ABC'],
    ['BB'],
    ['auto'],
    ['A-B'],
    [';'],
    'AB',
    [null],
  ]) {
    assert.throws(() => scan({ ...options, repo, rollbacks, measure }))
  }
  for (const irreversible of ['', 'AA', 'C', 'A B', true, null]) {
    assert.throws(() => scan({ ...options, repo, rollbacks: ['A'], irreversible, measure }))
  }
  assert.throws(() => scan({ ...options, repo, irreversible: 'A', measure }))
  assert.throws(
    () => scanBatch({ ...options, repo, rules: [{ ...options, measure }], stateMask: 0, rollbacks: ['A'] }),
    /trabalho inteiro/,
  )
  assert.equal(calls, 0)
  unchanged()
})
test('#50 · a importação rejeita um alvo trocado, lacunas, custos inválidos e aprovações declaradas', () => {
  for (const mutate of [
    (p, s) => (s.rollbacks = []),
    (p, s) => (s.irreversible = 'D'),
    (p, s) => (p.order = s.rollbacks[0].order),
    (p) => (p.order = 'DD'),
    (p) => (p.elapsedMs = -1),
    (p) => (p.status = 'passed'),
    (p) => (p.recommendation = { order: 'CD' }),
    (p) => p.steps.pop(),
    (p) => (p.steps[0].mask = 7),
    (p) => (p.steps[0].target = 'f'.repeat(40)),
    (p) => (p.steps[1].commit = p.steps[0].commit),
    (p) => (p.steps[0].commit = p.steps[0].target),
    (p) => (p.steps[0].tree = 'main'),
    (p) => (p.steps[1].payload = 'privado'),
    (p) => (p.steps[1].error = 'irreversible'),
    (p) => (p.steps[0] = { mask: 23, target: p.steps[0].target, error: 'conflict', value: null }),
    (p) => (p.steps[1] = { mask: 19, target: p.steps[1].target, error: 'blocked', value: null }),
  ]) {
    const copy = structuredClone(demo[2])
    const seq = copy.sequences[0]
    mutate(seq.rollbacks[1], seq)
    assert.throws(() => validate(copy))
    assert.throws(() => reportOf(copy))
  }
  const original = reportOf(demo[2])
  assert.deepEqual(reportOf(original), original)
  const legacy = structuredClone(original)
  for (const seq of legacy.sequences) delete seq.rollbacks
  assert.deepEqual(analyze(legacy), analyze(original))
  assert.deepEqual(orderAnalysis(legacy).plans, [])
})

test('#50 · a entrega divergente continua reprovada mesmo quando todas as retiradas passam', () => {
  const { plans } = orderAnalysis(demo[2])
  const unsafe = selectPlan(plans, 'CD', 'ABCDE')
  assert.equal(unsafe.status, 'failed')
  assert.equal(unsafe.withdrawal, 'passed')
  assert.equal(unsafe.delivery.steps.at(-1).status, 'passed')
  assert.equal(unsafe.recommendation.order, 'ABDCE')
  assert.equal(unsafe.recommendation.rollback, 'CD')
  const synthetic = structuredClone(demo[3])
  for (const seq of synthetic.sequences) {
    seq.elapsedMs = 1
    for (const rollback of seq.rollbacks) rollback.elapsedMs = 50
  }
  synthetic.sequences[1].rollbacks[1].elapsedMs = 2
  const [best] = orderAnalysis(synthetic).plans
  assert.equal(best.elapsedMs, 3)
  assert.equal(best.recommendation.evidence, best.evidence)
})

test('#50 · painel e laboratório navegam da retirada ao merge e à matriz, sem confundir objetivos', async (t) => {
  const f = await site(t)
  const report = structuredClone(demo[2])
  const { id } = await f.action('import', { report })
  report.sequences[0].rollbacks[0].steps[0].target = '0'.repeat(40)
  await f.action('import', { report }, 422)
  const { q, w } = await openPanel(t, f.root, f.owner, f.root + '/#execucoes/' + f.p.id + '/' + id)
  await until(() => q('.rollback-results'))
  assert.match(q('.rollback-results').textContent, /Falha ao retirar D/)
  assert.match(q('.rollback-results').textContent, /Alternativa · ABDCE e retirar C → D/)
  q('.merge-results a').click()
  await until(() => q('.rollback-step.failed'))
  assert.match(q('#rollback-summary').textContent, /Sem plano aprovado/)
  assert.equal(q('#rollback-goal').value, '23')
  q('.rollback-step.failed').click()
  assert.match(q('#rollback-proof').textContent, /2\.500 tokens/)
  assert.ok(q('#rollback-proof').textContent.includes(demo[2].sequences[0].steps[3].commit))
  q('#rollback-proof button').click()
  assert.equal(q('.cell[aria-pressed="true"]').dataset.mask, '23')
  q('#rollback-goal').value = '19'
  q('#rollback-goal').dispatchEvent(new w.Event('change'))
  assert.match(q('#rollback-summary').textContent, /retirar C → D/)
  assert.equal(q('.rollback-step').textContent, '−C1.200')
  q('.delivery-step').click()
  assert.equal(w.document.activeElement.id, 'merge-proof')
  q('#reset').click()
  q('#after').click()
  assert.equal(q('#rollback-list .rollback-step.failed'), null)
  q('#alt').click()
  assert.equal(q('#rollback-section').hidden, true)
  assert.equal(q('.rollback-step'), null)
})

test('#50 · uma retirada proibida aparece sem SHA de reversão ou medição fictícia', (t) => {
  const { repo } = fixture(t)
  const report = scan({ ...options, repo, rollbacks: ['BA'], irreversible: 'B' })
  const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'))
  const doc = dom.window.document
  const close = mountLab(doc, demo, report)
  t.after(() => {
    close()
    dom.window.close()
  })
  assert.match(doc.querySelector('#rollback-policy').textContent, /Irreversíveis por declaração · B/)
  assert.match(doc.querySelector('#rollback-proof').textContent, /Irreversível/)
  assert.doesNotMatch(doc.querySelector('#rollback-proof').textContent, /Reversão|Conjunto medido/)
  assert.equal(doc.querySelectorAll('.rollback-step.unknown').length, 2)
})
