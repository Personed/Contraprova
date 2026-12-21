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
import { frame, visualRule } from './profile-fixtures.mjs'
import { openPanel, until } from './panel-helpers.mjs'

const demo = JSON.parse(readFileSync(new URL('../web/demo.json', import.meta.url)))
const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const options = { base: 'main', expected: 1, unit: 'unidade', rule: 'Ordem de processamento' }
function disposable(t) {
  const dir = mkdtempSync(join(tmpdir(), 'counter-orders-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, repo: join(dir, 'repo') }
}
function union(t) {
  const { dir, repo } = disposable(t)
  git(dir, 'init', '-q', '-b', 'main', 'repo')
  const save = (name) => {
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', name)
  }
  writeFileSync(join(repo, '.gitattributes'), 'items.txt merge=union\n')
  writeFileSync(join(repo, 'items.txt'), '')
  save('base')
  for (const name of ['a', 'b']) {
    git(repo, 'switch', '-qc', name, 'main')
    writeFileSync(join(repo, 'items.txt'), name + '\n')
    save(name)
  }
  git(repo, 'switch', '-q', 'main')
  return { dir, repo }
}

test('#49 · 30 de 120 ordens simuladas falham e D mascara a divergência somente na sequência insegura', (t) => {
  const { repo } = disposable(t)
  createRepo(repo)
  const refs = git(repo, 'show-ref')
  const head = git(repo, 'rev-parse', 'HEAD')
  writeFileSync(join(repo, 'pendente.txt'), 'local')
  const report = scan({
    ...options,
    repo,
    branches: ['stream', 'router', 'ledger', 'batch', 'model'],
    expected: 1200,
    unit: 'tokens',
    probe: fileURLToPath(new URL('../example/probe.mjs', import.meta.url)),
    orders: ['auto'],
  })
  assert.equal(analyze(report).rollout.failed, 30)
  const { simulated, executed } = orderAnalysis(report)
  assert.equal(simulated.length, 120)
  assert.equal(simulated.filter((s) => s.status === 'failed').length, 30)
  assert.equal(simulated.filter((s) => s.status === 'passed').length, 90)
  assert.equal(executed.length, 2)
  const [safe, bad] = executed
  assert.equal(safe.order, 'ABDCE')
  assert.equal(safe.status, 'passed')
  assert.deepEqual(
    safe.steps.map((s) => s.value),
    Array(6).fill(1200),
  )
  assert.equal(bad.order, 'ABCDE')
  assert.equal(bad.status, 'failed')
  assert.deepEqual(
    bad.steps.map((s) => s.value),
    [1200, 1200, 1200, 2500, 1200, 1200],
  )
  assert.equal(bad.steps[4].maskedBy, 'D')
  assert.equal(bad.steps[3].evidence, '#/sequences/1/steps/3')
  assert.equal(safe.steps.at(-1).tree, bad.steps.at(-1).tree)
  assert.notEqual(safe.steps.at(-1).commit, bad.steps.at(-1).commit)
  for (const seq of executed)
    for (const step of seq.steps) {
      assert.match(step.tree, /^[a-f0-9]{40}$/)
      assert.match(step.commit, /^[a-f0-9]{40}$/)
      assert.equal(step.dependency, undefined)
    }
  assert.equal(git(repo, 'show-ref'), refs)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head)
  assert.equal(git(repo, 'status', '--porcelain'), '?? pendente.txt')
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1)
})

test('#49 · merges reais em ordens opostas produzem árvores diferentes e vencem a previsão da matriz na CLI', (t) => {
  const { dir, repo } = union(t)
  const probe = join(dir, 'probe.mjs')
  writeFileSync(
    probe,
    "import {readFileSync} from 'node:fs'\nconsole.log(readFileSync('items.txt','utf8')==='b\\na\\n'?0:1)",
  )
  const result = spawnSync(
    process.execPath,
    [cli, '--repo', repo, '--expected', '1', '--probe', probe, '--order', 'BA', '--order', 'AB', 'a', 'b'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(analyze(report).status, 'passed')
  const {
    executed: [ab, ba],
  } = orderAnalysis(report)
  assert.equal(ab.order, 'AB')
  assert.equal(ab.status, 'passed')
  assert.equal(ba.simulated, 'passed')
  assert.equal(ba.status, 'failed')
  assert.equal(ba.steps[2].different, true)
  assert.equal(ba.steps[2].dependency.cause, 'tree')
  assert.equal(ba.steps[2].dependency.evidence, ab.steps[2].evidence)
  assert.notEqual(ab.steps[2].tree, ba.steps[2].tree)
  assert.match(result.stderr, /sensível à ordem/)
})

test('#49 · conflito bloqueia apenas os prefixos posteriores daquela ordem e a origem permanece limpa', (t) => {
  const { repo } = disposable(t)
  createRepo(repo)
  const calls = []
  const report = scan({
    ...options,
    repo,
    branches: ['trace', 'batch', 'model'],
    orders: ['ABC', 'ACB'],
    measure: (cwd) => {
      calls.push(cwd)
      return '1'
    },
  })
  const [first, last] = report.sequences
  assert.deepEqual(
    first.steps.map((s) => s.error),
    [undefined, undefined, 'conflict', 'blocked'],
  )
  assert.equal(first.steps[3].commit, undefined)
  assert.equal(last.steps[2].value, 1)
  assert.equal(last.steps[3].error, 'conflict')
  for (const s of orderAnalysis(report).executed) assert.equal(s.status, 'incomplete')
  assert.ok(calls.every((cwd) => !existsSync(cwd)))
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal(git(repo, 'ls-files', '--unmerged'), '')
  assert.doesNotMatch(JSON.stringify(report), /CONFLICT|counter-orders-|<<<<<<<|trace\.mjs/)
})

test('#49 · etapas usam cópias limpas, repetição instável não vira aprovação e a próxima etapa ainda é medida', (t) => {
  const { repo } = union(t)
  const counted = new Map()
  const scanned = scan({
    ...options,
    repo,
    branches: ['a', 'b'],
    orders: ['AB'],
    repeat: 2,
    measure: (cwd) => {
      const count = counted.get(cwd) || 0
      counted.set(cwd, count + 1)
      if (!count && existsSync(join(cwd, 'temp.txt'))) throw Error('contaminação')
      writeFileSync(join(cwd, 'temp.txt'), 'local')
      const input = readFileSync(join(cwd, 'items.txt'), 'utf8')
      return input === 'a\n' ? String(count) : '1'
    },
  })
  const seq = orderAnalysis(scanned).executed[0]
  assert.equal(counted.size, 7)
  assert.equal(seq.status, 'incomplete')
  assert.equal(seq.steps[1].reason, 'unstable')
  assert.equal(seq.steps[2].value, 1)
  assert.equal(existsSync(join(repo, 'temp.txt')), false)
  assert.deepEqual(
    scanned.commits,
    ['main', 'a', 'b'].map((branch) => git(repo, 'rev-parse', branch)),
  )
})

test('#49 · permutações inválidas ou repetidas são rejeitadas antes de executar o teste', (t) => {
  const { repo } = union(t)
  let calls = 0
  for (const orders of [
    [],
    [''],
    ['AA'],
    ['AB', 'AB'],
    ['A'],
    ['CBA'],
    ['auto', 'BA'],
    ['A;B'],
    ['--help'],
  ]) {
    assert.throws(() =>
      scan({
        ...options,
        repo,
        branches: ['a', 'b'],
        orders,
        measure: () => {
          calls++
          return '1'
        },
      }),
    )
  }
  assert.throws(
    () =>
      scanBatch({
        ...options,
        repo,
        branches: ['a', 'b'],
        stateMask: 0,
        orders: ['AB'],
        rules: [
          {
            ...options,
            measure: () => {
              calls++
              return '1'
            },
          },
        ],
      }),
    /trabalho inteiro/,
  )
  assert.equal(calls, 0)
})

test('#49 · relatório rejeita origem, ordem, lacuna ou aprovação forjada e recalcula o custo e o risco', () => {
  const r = demo[2]
  assert.equal(r.sequences.length, 2)
  for (const mutate of [
    (s) => (s[1].order = s[0].order),
    (s) => (s[1].order = 'ABCDEZ'),
    (s) => (s[1].status = 'passed'),
    (s) => s[1].steps.pop(),
    (s) => (s[1].steps[1].source = 'f'.repeat(40)),
    (s) => (s[1].steps[2].mask = 7),
    (s) => (s[1].steps[0].commit = 'f'.repeat(40)),
    (s) => (s[1].steps[1].tree = 'main'),
    (s) => (s[1].steps[1].error = 'merge'),
    (s) => (s[0].steps[1].value = null),
    (s) => (s[1].elapsedMs = -1),
    (s) => (s[1].steps[2].payload = 'conteúdo'),
    (s) => (s[1].steps[2] = { mask: 3, source: r.commits[2], error: 'conflict', value: null }),
  ]) {
    const copy = structuredClone(r)
    mutate(copy.sequences)
    assert.throws(() => validate(copy))
    assert.throws(() => reportOf(copy))
  }
  const reversed = structuredClone(demo[3])
  reversed.sequences[0].elapsedMs = 500
  reversed.sequences[1].elapsedMs = 10
  assert.equal(orderAnalysis(reversed).executed[0].order, reversed.sequences[1].order)
  const old = structuredClone(r)
  delete old.sequences
  assert.deepEqual(analyze(old), analyze(r))
  assert.deepEqual(orderAnalysis(old).executed, [])
  assert.equal(validate(old).sequences, undefined)
})
test('#49 · a sequência usa os commits iniciais mesmo quando uma referência muda durante a matriz', (t) => {
  const { repo } = union(t)
  const pinned = git(repo, 'rev-parse', 'b')
  let changed = false
  const report = scan({
    ...options,
    repo,
    branches: ['a', 'b'],
    orders: ['BA'],
    measure: (cwd) => {
      if (!changed) {
        git(repo, 'branch', '-f', 'b', 'main')
        changed = true
      }
      return String(readFileSync(join(cwd, 'items.txt'), 'utf8').startsWith('b') ? 2 : 1)
    },
  })
  assert.notEqual(git(repo, 'rev-parse', 'b'), pinned)
  assert.equal(report.sequences[0].steps[1].source, pinned)
  assert.equal(report.sequences[0].steps[1].value, 2)
})

test('#49 · a execução separada de uma ordem não preenche as lacunas de cobertura da matriz', () => {
  const report = structuredClone(demo[2])
  Object.assign(
    report.rows.find((r) => r.mask === 7),
    { value: null, error: 'not_selected' },
  )
  const { simulated, executed } = orderAnalysis(report)
  const predicted = simulated.find((s) => s.order === 'ABCDE')
  assert.equal(predicted.status, 'incomplete')
  assert.equal(predicted.estimate, 6 * report.repeat)
  assert.equal(predicted.steps[3].reason, 'not_selected')
  assert.equal(executed.find((s) => s.order === 'ABCDE').status, 'failed')
  const s = analyze(report)
  assert.deepEqual(s.skipped, [7])
  for (const [status, count] of [
    ['passed', s.rollout.passed],
    ['failed', s.rollout.failed],
    ['incomplete', s.rollout.unknown],
  ])
    assert.equal(simulated.filter((s) => s.status === status).length, count)
})

test('#49 · a importação e o painel mantêm a evidência separada e ligam cada prefixo à matriz', async (t) => {
  const f = await site(t)
  const report = structuredClone(demo[2])
  const { id } = await f.action('import', { report })
  report.sequences[0].steps[0].source = '0'.repeat(40)
  await f.action('import', { report }, 422)
  const { q } = await openPanel(t, f.root, f.owner, f.root + '/#execucoes/' + f.p.id + '/' + id)
  await until(() => q('.merge-results'))
  assert.match(q('.merge-results').textContent, /D mascarou/)
  q('.merge-results a').click()
  await until(() => q('.merge-step.failed'))
  assert.equal(q('#order-list').options.length, 121)
  q('.merge-step.failed').click()
  assert.match(q('#merge-proof').textContent, /2\.500 tokens/)
  assert.match(q('#merge-proof').textContent, /#\/sequences\/1\/steps\/3/)
  q('#merge-proof button').click()
  assert.equal(q('.cell[aria-pressed="true"]').dataset.mask, '7')
  q('.merge-step.failed + .merge-step').click()
  assert.match(q('#merge-proof .merge-alert').textContent, /D mascarou/)
})

test('#49 · o custo da captura visual não altera a comparação e um ambiente diferente é inconclusivo', () => {
  const { name, contract, expected, unit } = visualRule
  const commits = ['a'.repeat(40), 'b'.repeat(40)]
  const rows = commits.map((_, mask) => ({ mask, value: frame(expected.reference) }))
  const steps = commits.map((source, mask) => ({
    mask,
    source,
    commit: source,
    tree: 'c'.repeat(40),
    value: frame(expected.reference, [7, 8]),
  }))
  const report = {
    format: 'counter/2',
    rule: name,
    contract,
    expected,
    unit,
    ruleRevision: 'a'.repeat(64),
    repeat: 2,
    branches: ['a'],
    commits,
    rows,
    sequences: [{ order: 'A', elapsedMs: 40, steps }],
  }
  steps[1].value.environment = { ...expected.environment, scale: 2 }
  const [sequence] = orderAnalysis(report).executed
  assert.equal(sequence.steps[0].different, false)
  assert.equal(sequence.steps[0].reading, 0)
  assert.equal(sequence.steps[1].reason, 'environment_mismatch')
  assert.equal(sequence.status, 'incomplete')
})

test('#49 · o laboratório compara evidências entre ordens e limpa a seleção ao abrir a simulação', (t) => {
  const report = structuredClone(demo[3])
  report.sequences[0].steps.at(-1).value = 2500
  const dom = new JSDOM(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'))
  const doc = dom.window.document
  const q = (s) => doc.querySelector(s)
  const cleanup = mountLab(doc, demo, report)
  t.after(() => {
    cleanup()
    dom.window.close()
  })
  q('.merge-step.failed').click()
  assert.match(q('.merge-compare').textContent, /Medições diferentes/)
  q('.merge-compare').click()
  assert.match(q('#merge-proof').textContent, /1\.200 tokens/)
  assert.equal(q('.merge-step[aria-current="step"]').dataset.evidence, '#/sequences/1/steps/5')
  q('#order-list').value = 'EDCBA'
  q('#order-list').dispatchEvent(new dom.window.Event('change'))
  assert.equal(q('#preview-route .phase').dataset.mask, '16')
  q('#reset').click()
  assert.equal(q('#order-list').value, '')
  assert.equal(q('#preview-route .phase'), null)
  q('#alt').click()
  assert.equal(q('#merge-proof').hidden, true)
  assert.equal(q('.merge-step'), null)
})
