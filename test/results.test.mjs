import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measurement, difference, trend } from '../client/results.mjs'
import { sample } from './helpers.mjs'

test('Uma base incerta ou divergente não é classificada como combinação mínima', () => {
  for (const value of [null, 0]) {
    const report = sample()
    report.rows[0] = { mask: 0, value, ...(value === null ? { error: 'probe' } : {}) }
    const result = measurement(report)
    assert.equal(result.row.mask, 0)
    assert.deepEqual(result.summary.minimal, [])
    assert.equal(result.summary.status, value === null ? 'unknown-base' : 'failed-base')
    const chart = trend(result, report.expected)
    assert.doesNotMatch(chart, /NaN|Infinity|undefined/)
    if (value === null) assert.match(chart, /Base sem medição/)
  }
})
test('A simulação passa pelo primeiro mínimo mesmo com múltiplos mínimos e valores negativos', () => {
  const report = sample(false)
  report.rows[4].value = -200
  report.rows[3].value = 350
  const result = measurement(report)
  assert.deepEqual(result.summary.minimal, [4, 3])
  assert.equal(result.row.value, -200)
  assert.deepEqual(result.labels, ['Base', 'C', 'A', 'B'])
  assert.deepEqual(
    result.path.map((x) => x.mask),
    [0, 4, 5, 7],
  )
  assert.equal(difference(result.row.value, 1200), '-1.400')
  assert.equal(difference(Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER), '+18.014.398.509.481.982')
})
test('Uma série constante continua legível e uma medição ausente não vira zero', () => {
  const report = sample(false)
  assert.doesNotMatch(trend(measurement(report), report.expected), /NaN|Infinity/)
  report.rows[2] = { mask: 2, value: null, error: 'unstable' }
  assert.equal(measurement(report).mask, 2)
  assert.equal(difference(null, 1200), '—')
})
