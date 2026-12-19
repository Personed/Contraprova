import test from 'node:test'
import assert from 'node:assert/strict'
import { audit, auditBlocks, parseDiff } from '../lib/audit.mjs'
import { site, sample } from './helpers.mjs'

const part = (patch, filename = 'tests/fatura.test.ts') => ({ filename, status: 'modified', patch })
const remove = (filename, patch) => ({ filename, status: 'removed', patch })
const workflow = (line) => part(line, '.github/workflows/build.yml')
const feature = [
  remove('apps/shop/src/tariff/input.ts', '-export const read = 1'),
  remove('apps/shop/src/tariff/output.ts', '-export const write = 2'),
  remove('apps/shop/src/tariff/output.test.ts', '-expect(total).toEqual(42)'),
  remove('apps/shop/public/tariff/package.wasm', null),
]

test('Recurso retirado com seus próprios testes exige uma revisão e mantém a contagem de diffs ausentes', () => {
  const r = audit(feature)
  assert.equal(r.high, 0)
  assert.equal(r.retiredTests, 1)
  assert.equal(r.review, 1)
  assert.equal(r.omitted, 1)
  assert.equal(r.blockingOmitted, 0)
  assert.equal(auditBlocks(r), false)
  assert.equal(r.findings[0].kind, 'retired')
})
test('Retirada parcial, diff ausente ou módulo ainda alterado preservam o bloqueio', () => {
  for (const files of [
    feature.slice(1),
    [...feature, part('+keep()', 'apps/shop/src/tariff/active.ts')],
    [...feature, remove('apps/shop/src/tariff/active.test.ts', null)],
    [...feature, remove('.github/workflows/build.yml', '-run: npm test')],
    [...feature, remove('apps/shop/src/tariffOther.test.ts', '-expect(value).toBe(1)')],
    [...feature, remove('apps/backoffice/src/tariff/output.test.ts', '-expect(value).toBe(1)')],
  ])
    assert.ok(auditBlocks(audit(files)))
  const r = audit([remove('tests/other.rs', '-assert_eq!(1, result);\n-assert!(ok);')])
  assert.deepEqual(
    r.findings.map((f) => f.kind),
    ['deleted'],
  )
})
test('Supressões de CI continuam fortes junto a uma instalação sem scripts', () => {
  for (const cmd of ['npm ci --ignore-scripts', 'pnpm install --ignore-scripts']) {
    assert.equal(audit([workflow('+run: ' + cmd)]).total, 0)
    for (const extra of [
      ' || true',
      ' && npm test --ignore-scripts',
      '\n+continue-on-error: true',
      '\n+run: npm test -- --passWithNoTests',
    ]) {
      assert.ok(auditBlocks(audit([workflow('+run: ' + cmd + extra)])))
    }
  }
})
test('Arquivos omitidos e listagens truncadas mantêm o bloqueio mesmo quando o diff contém uma retirada', () => {
  for (const [file, pending] of [
    [remove('public/other/pic.png'), 1],
    [part(null, 'apps/shop/public/tariff/out.js'), 2],
    [part(null, 'tests/other.js'), 1],
  ]) {
    const r = audit([...feature, file])
    assert.equal(r.omitted, 2)
    // Uma edição no mesmo recurso também invalida a hipótese de retirada.
    assert.equal(r.blockingOmitted, pending)
    assert.ok(auditBlocks(r))
  }
  assert.ok(auditBlocks(audit(feature, { unlisted: 1 })))
  assert.ok(auditBlocks({ omitted: 1, high: 0 }))
})
test('Conversão para tabela exige conferência sem apagar perda de cobertura em outro trecho', () => {
  const table =
    '@@ -2,2 +2,2 @@\n-expect(total(a)).toBe(10)\n-expect(total(b)).toBe(9)\n+for (const row of cases) {\n+ expect(total(row)).toBe(row.value)'
  const r = audit([part(table)])
  assert.equal(r.high, 0)
  assert.equal(r.findings[0].kind, 'parameterized')
  for (const change of [
    table + '\n@@ -20,1 +20,0 @@\n-expect(discount).toBe(7)',
    table.replace('total(row)', 'unrelated(row)'),
    table.replace('total(row)).toBe(row.value)', 'total(b)).toBe(9)'),
    table + '\n+it.only("outro")',
  ])
    assert.ok(auditBlocks(audit([part(change)])))
})
test('Exemplos literais e comentários não mascaram chamadas reais na mesma linha', () => {
  const fixture = '+const example = "it.skip(\\\"a\\\") || true"; // test.only("mais")'
  assert.equal(audit([part(fixture)]).total, 0)
  assert.equal(audit([part('+const row = "test.only()"; it.skip("real")')]).high, 1)
  assert.equal(audit([part('+/* test.skip("comment") */ assert(true)')]).high, 1)
  assert.equal(audit([part('+const example = "expect(x).toEqual(17)"\n-expect(x).toEqual(17)')]).high, 1)
  assert.equal(audit([part('+"test": "vitest || true"', 'package.json')]).high, 1)
})
test('Uma verificação movida não equivale a outra verificação sem relação', () => {
  const change =
    '@@ -2 +2 @@\n-check()\n-expect(value).toEqual(35)\n@@ -30 +29 @@\n+expect(value).toEqual(35)'
  assert.equal(audit([part(change)]).total, 0)
  assert.ok(auditBlocks(audit([part(change.replace('+expect(value)', '+expect(other)'))])))
})
test('Verificações aditivas, limites reduzidos e asserções constantes têm tratamentos diferentes', () => {
  assert.equal(
    audit([
      part(
        '+expect(value).toBeGreaterThanOrEqual(4.5)\n+expect(node).toBeTruthy()\n+data: expect.any(Array)',
      ),
    ]).total,
    0,
  )
  assert.equal(
    audit([part('-expect(rate).toBeGreaterThanOrEqual(55)\n+expect(rate).toBeGreaterThanOrEqual(50)')])
      .findings[0].kind,
    'threshold',
  )
  assert.equal(
    audit([part('-expect(cost).toEqual(35)\n+expect(cost).toBeDefined()')]).findings[0].kind,
    'weaker',
  )
  for (const line of [
    'expect(true).toBe(true)',
    'assert(true)',
    'test.skip("exemplo")',
    'describe.only("este")',
  ]) {
    assert.ok(auditBlocks(audit([...feature, part('+' + line)])))
  }
})
test('Diff manual preserva a linha, distingue binários e ignora metadados em texto adicionado', () => {
  const rows = parseDiff(
    'diff --git a/test/a.js b/test/a.js\r\n--- a/test/a.js\r\n+++ b/test/a.js\r\n@@ -1 +8,2 @@\r\n+// deleted file mode 100644\r\n+test.skip("b")\r\ndiff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n',
  )
  const r = audit(rows)
  assert.equal(r.findings[0].line, 9)
  assert.equal(r.findings[0].kind, 'skip')
  assert.equal(r.blockingOmitted, 1)
  const deleted = parseDiff(
    'diff --git a/test/ok.ts b/test/ok.ts\n--- a/test/ok.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-assert(value)',
  )
  assert.equal(audit(deleted).findings[0].kind, 'deleted')
  assert.ok(auditBlocks(audit(parseDiff('diff --git a/tests/x.ts b/tests/x.ts\n+test.skip("x")'))))
})
test('Um alerta forte tardio continua visível no resumo limitado a 40 linhas', () => {
  const r = audit([part('+vi.mock("local")\n'.repeat(45) + '+test.skip("teste")')])
  assert.equal(r.total, 46)
  assert.equal(r.findings.length, 40)
  assert.equal(r.findings[0].kind, 'skip')
})
test('Base divergente fica no histórico e somente uma falha nova abre regressão, inclusive em uma etapa intermediária', async (t) => {
  const { action, state } = await site(t)
  for (const final of [true, false]) {
    const report = sample(!final)
    report.rows[0].value = 23
    const { summary } = await action('import', { report })
    assert.equal(summary.status, 'failed-base')
    assert.equal(summary.comparison, final ? 'base-failed-final-passed' : 'base-failed')
    assert.equal(summary.finalPassed, final)
  }
  const uncertain = sample()
  uncertain.rows[0] = { mask: 0, value: null, error: 'probe' }
  assert.equal((await action('import', { report: uncertain })).summary.comparison, 'unknown')
  const before = await state()
  assert.equal(before.analysis.length, 0)
  assert.equal(before.runs.length, 3)
  assert.equal(before.metrics[0].failures, 0)
  const partial = sample(false)
  partial.rows[2].value = 40
  const { summary } = await action('import', { report: partial })
  assert.equal(summary.comparison, 'regression')
  assert.equal(summary.finalPassed, true)
  assert.deepEqual(summary.minimal, ['B'])
  assert.equal((await state()).analysis.length, 1)
  await action('import', { report: uncertain })
  assert.equal((await state()).analysis[0].status, 'open')
})
