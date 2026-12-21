import { matches, repetitionKey, validError, validateValue } from './measurement.mjs'
import { usesProfile, profileMetric } from './profiles.mjs'

const alphabet = 'ABCDE'
const orderCheck = (ok, message = 'Evidência de sequência inválida.') => {
  if (!ok) throw new TypeError(message)
}

export function checkOrders(orders, count) {
  orderCheck(Array.isArray(orders) && orders.length > 0, 'Informe as ordens de merge.')
  const letters = alphabet.slice(0, count)
  orderCheck(
    orders.every(
      (order) =>
        typeof order === 'string' && order.length === count && [...order].sort().join('') === letters,
    ),
    'Cada ordem precisa conter exatamente uma vez cada letra de ' + letters + '.',
  )
  orderCheck(new Set(orders).size === orders.length, 'Ordem de merge repetida.')
  return orders
}

function prefixes(order) {
  const masks = [0]
  for (const letter of order) masks.push(masks.at(-1) | (1 << alphabet.indexOf(letter)))
  return masks
}

const sequenceFields = (value, keys) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).every((k) => keys.includes(k))

// Apenas evidência. O veredito, o custo comparado e os sinais são derivados de novo
// ao abrir um relatório. Um upload não atesta que o remetente executou o Git.
export function validateSequences(report) {
  const { sequences, commits, branches, contract, expected, repeat = 1 } = report
  const n = branches.length
  orderCheck(Array.isArray(sequences) && sequences.length <= 120)
  checkOrders(
    sequences.map((s) => s?.order),
    n,
  )
  const oid = (s) =>
    typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s) && s.length === commits[0].length
  orderCheck(Array.isArray(commits) && commits.length === n + 1 && commits.every(oid))
  orderCheck(Number.isInteger(repeat) && repeat >= 1 && repeat <= 5)
  return sequences.map((sequence) => {
    orderCheck(sequenceFields(sequence, ['order', 'steps', 'elapsedMs']))
    const { order, steps, elapsedMs } = sequence
    orderCheck(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0)
    orderCheck(Array.isArray(steps) && steps.length === n + 1)
    let stopped = false
    const clean = prefixes(order).map((mask, index) => {
      const step = steps[index]
      const source = index ? commits[1 + alphabet.indexOf(order[index - 1])] : commits[0]
      orderCheck(
        sequenceFields(step, ['mask', 'source', 'commit', 'tree', 'value', 'error']) &&
          step.mask === mask &&
          step.source === source,
      )
      const { commit, tree, value, error } = step
      if (stopped || error === 'merge' || error === 'conflict') {
        orderCheck(
          index > 0 &&
            value === null &&
            commit === undefined &&
            tree === undefined &&
            (!stopped || error === 'blocked'),
        )
        stopped = true
        return { mask, source, value, error }
      }
      orderCheck(oid(commit) && oid(tree) && (index > 0 || commit === source))
      if (value === null) {
        orderCheck(validError(error, contract))
        return { mask, source, commit, tree, value, error }
      }
      orderCheck(error === undefined && (contract || Number.isSafeInteger(value)))
      return {
        mask,
        source,
        commit,
        tree,
        value: contract ? validateValue(value, contract, expected, repeat) : value,
      }
    })
    return { order, steps: clean, elapsedMs }
  })
}

function stepResult(row, report) {
  if (row.value === null) return { status: 'unknown', reason: row.error }
  if (usesProfile(report.contract)) {
    const metric = profileMetric(row.value, report)
    if (metric.reason) return { status: 'unknown', reason: metric.reason }
    return { status: metric.passed ? 'passed' : 'failed', reading: metric.value }
  }
  return { status: matches(row.value, report) ? 'passed' : 'failed' }
}

// O tempo para capturar uma imagem e as amostras de aquecimento não são a
// medição comparada. Uma diferença observada sozinha não estabelece causalidade.
function comparisonKey(step, report) {
  if (step.status === 'unknown') return undefined
  return step.reading ?? repetitionKey(step.value, report)
}

function describe(order, steps, cost) {
  const failed = steps.filter((s) => s.status === 'failed').length
  const unknown = steps.filter((s) => s.status === 'unknown').length
  const conflict = steps.find((s) => s.reason === 'conflict')?.mask
  const status = failed ? 'failed' : unknown ? 'incomplete' : 'passed'
  for (let i = 1; i < steps.length; i++) {
    if (steps[i - 1].status === 'failed' && steps[i].status === 'passed') steps[i].maskedBy = order[i - 1]
  }
  return { order, status, failed, unknown, conflict, steps, ...cost }
}

const severity = { passed: 0, incomplete: 1, failed: 2 }
function compareRisk(a, b) {
  return (
    severity[a.status] - severity[b.status] ||
    a.failed - b.failed ||
    a.unknown - b.unknown ||
    (a.elapsedMs ?? a.estimate) - (b.elapsedMs ?? b.estimate) ||
    (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)
  )
}

function simulatedOrders(report, rows) {
  const result = []
  const visits = rows.map((row, index) => ({
    ...stepResult(row, report),
    mask: row.mask,
    value: row.value,
    evidence: '#/rows/' + index,
  }))
  const byMask = new Map(visits.map((step) => [step.mask, step]))
  const visit = (order, available) => {
    if (available.length) {
      for (const next of available) visit(order + next, available.replace(next, ''))
      return
    }
    const steps = prefixes(order).map((mask) => ({ ...byMask.get(mask) }))
    result.push(describe(order, steps, { estimate: steps.length * (report.repeat ?? 1) }))
  }
  visit('', alphabet.slice(0, report.branches.length))
  return result.sort(compareRisk)
}

// Comparar o mesmo conjunto em ordens distintas. Commit diferente por si só
// não significa código diferente. O identificador da árvore compara o conteúdo.
export function compareSequences(report) {
  const simulated = simulatedOrders(report, report.rows)
  const reached = new Map()
  const executed = (report.sequences || [])
    .map(({ order, steps, elapsedMs }, i) => {
      const reference = simulated.find((item) => item.order === order)
      const observations = steps.map((row, j) => {
        const step = { ...row, ...stepResult(row, report), evidence: '#/sequences/' + i + '/steps/' + j }
        const predicted = reference.steps[j]
        step.simulated = predicted.status
        step.matrixEvidence = predicted.evidence
        const key = comparisonKey(step, report)
        if (predicted.status !== 'unknown' && step.status !== 'unknown')
          step.different = key !== comparisonKey(predicted, report)
        if (row.tree || row.error === 'conflict') {
          const prefix = order.slice(0, j)
          const others = reached.get(row.mask) || []
          for (const other of others) {
            if (prefix === other.prefix) continue
            const prev = other.step
            const tree = prev.tree && step.tree && prev.tree !== step.tree
            const conflict = Boolean(prev.tree) !== Boolean(step.tree)
            const change = key !== undefined && other.key !== undefined && key !== other.key
            if (tree || conflict || change) {
              const cause = conflict ? 'conflict' : tree ? 'tree' : 'value'
              step.dependency ??= { cause, evidence: prev.evidence }
              prev.dependency ??= { cause, evidence: step.evidence }
            }
          }
          others.push({ prefix, step, key })
          reached.set(row.mask, others)
        }
        return step
      })
      return describe(order, observations, { elapsedMs, simulated: reference.status })
    })
    .sort(compareRisk)
  return { simulated, executed }
}

export function suggestedOrders(report) {
  const ranked = simulatedOrders(report, report.rows)
  const safe = ranked.find((s) => s.status === 'passed')
  const failing =
    ranked.find((s) => s.steps.some((step) => step.maskedBy)) || ranked.find((s) => s.status === 'failed')
  const orders = [safe, failing].filter(Boolean).map((s) => s.order)
  return orders.length ? orders : [ranked[0].order]
}
